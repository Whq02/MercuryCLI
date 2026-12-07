import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import type { McpServer } from '@agentclientprotocol/sdk'
import { acpSeatTransport, streamOfNdjsonChild } from '../../src/crew/crewmates/adapters/acpProfile.ts'
import { withDeadline } from '../../src/platform/async/deadline.ts'
import { awaitLine, realNdjsonChild } from '../../src/crew/crewmates/adapters/ndjsonChild.ts'
import { agyCandidates, agyInstallCommand, agyLookupCandidates, findAgy } from '../../src/integrations/antigravity/agyBinary.ts'
import { isProofShapeRun } from '../../src/models/roads/privacyLevel.ts'
import type { AgyStartOptions } from '../../src/integrations/antigravity/agyClient.ts'
import { AgyFailureError } from '../../src/integrations/antigravity/agyFailures.ts'
import { subprocessEnv } from '../../src/platform/processes/subprocessEnv.ts'
import { startOnStandIn } from './agyHarness.ts'
import { AGY_DEFAULT_PLACE, agyDefaultDir, agyIn, installFailingAgy, installStandIn, metaOf, readStandInLog, sentBy, type Road } from './standIn.ts'

const json = (value: unknown): string => JSON.stringify(value)
const WINDOWS_STDIN_CLOSER = "Add-Type -Namespace W -Name K -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern bool CloseHandle(IntPtr h); [DllImport(\"kernel32.dll\")] public static extern IntPtr GetStdHandle(int n);'; [void][W.K]::CloseHandle([W.K]::GetStdHandle(-10)); [Console]::Out.WriteLine($PID); [Console]::Out.Flush(); while ($true) { Start-Sleep -Seconds 60 }"

export async function processRows(road: Road): Promise<void> {
  const { t, binDir, workspace, home, node, nextLog } = road
  const VERSION = road.version
  const wire = { trips: road.trips }
  const SHELL_ADDED = new Set(['PWD', 'OLDPWD', 'SHLVL', '_'])

  const start = (label: string, scenario: string, extra: Partial<AgyStartOptions> = {}) => startOnStandIn(road, label, scenario, extra)

  const mcpSeen: Array<{ method: string; headers: Record<string, string | string[] | undefined> }> = []
  const fixture = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = ''
    req.on('data', chunk => (body += chunk))
    req.on('end', () => {
      let msg: { id?: number; method?: string } = {}
      try {
        msg = JSON.parse(body) as typeof msg
      } catch {
        msg = {}
      }
      mcpSeen.push({ method: msg.method ?? '', headers: req.headers })
      if (msg.id === undefined) {
        res.writeHead(202).end()
        return
      }
      const result =
        msg.method === 'initialize'
          ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
          : msg.method === 'tools/list'
            ? {
                tools: [
                  { name: 'fixture_echo', description: 'Echo the text back', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
                  { name: 'fixture_huge', description: 'x'.repeat(17_000), inputSchema: { type: 'object' } },
                ],
              }
            : { content: [{ type: 'text', text: 'echoed' }] }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }))
    })
  })
  await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve))
  const fixturePort = (fixture.address() as { port: number }).port
  const bridgeEntry: McpServer = {
    type: 'http',
    name: 'mercury',
    url: `http://127.0.0.1:${fixturePort}/mcp`,
    headers: [{ name: 'Authorization', value: 'Bearer proof-token' }],
  }

  try {
    t.section('A child that exits before reading cannot crash the ACP host')
    {
      const child = realNdjsonChild(node, ['-e', 'process.exit(7)'], { cwd: workspace })
      await new Promise<void>(resolve => child.onExit(() => resolve()))
      const writer = streamOfNdjsonChild(child).writable.getWriter()
      const failedWrite = await writer.write({ jsonrpc: '2.0', id: 1, method: 'initialize' }).then(() => null, String)
      writer.releaseLock()
      t.check('writing after child exit never throws from the SDK output stream', failedWrite === null, String(failedWrite))

      const missing = join(workspace, 'absent-acp-peer')
      const seat = acpSeatTransport('goose', 'goose', { command: [missing, 'acp'], cwd: workspace })
      const seatFailure = await seat.handshake().then(() => '', String)
      const sessionFailure = await start('missing-peer', 'turn', { path: missing }).then(() => '', String)
      const spawnWords = /ENOENT|Executable not found/i
      t.check('both the crew seat and the agy session report the failed spawn to the caller', spawnWords.test(seatFailure) && spawnWords.test(sessionFailure), json({ seatFailure, sessionFailure }))
    }

    {
      const [peer, peerArgs, announceMs]: [string, string[], number] =
        process.platform === 'win32'
          ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_STDIN_CLOSER], 15000]
          : [node, ['-e', "require('node:fs').closeSync(0); process.on('SIGTERM', () => {}); console.log(process.pid); setInterval(() => {}, 60000)"], 5000]
      const child = realNdjsonChild(peer, peerArgs, { cwd: workspace })
      const ready = await awaitLine(child, pid => typeof pid === 'number', announceMs)
      if (!ready.ok || typeof ready.parsed !== 'number') throw new Error('the closed-stdin fixture did not announce its PID')
      const pid = ready.parsed
      const alive = (): boolean => {
        try { process.kill(pid, 0); return true } catch { return false }
      }
      try {
        const goneAtExit = new Promise<boolean>(resolve => child.onExit(() => resolve(!alive())))
        child.write('write after stdin closed')
        child.write('x'.repeat(512 * 1024))
        const reallyExited = await withDeadline(goneAtExit, 5000, () => false)
        await child.killAndWait!(100)
        t.check('a broken stdin is not an OS exit: the still-running peer is reaped before onExit and killAndWait complete', reallyExited && !alive(), json({ pid, reallyExited, alive: alive() }))
      } finally {
        if (alive()) process.kill(pid, 'SIGKILL')
      }
    }

    t.section('Found: the user’s own agy, read by its version; without it, Google’s command and nothing fetched')
    {
      const shim = agyIn(binDir)
      const missing = await findAgy()
      t.check('with the named agy absent, findAgy() is null', process.env.MERCURY_AGY_PATH === shim && missing === null, json(missing))
      t.check(
        "Google's install command is the text Google publishes for each platform",
        agyInstallCommand('darwin') === 'curl -fsSL https://antigravity.google/cli/install.sh | bash' &&
          agyInstallCommand('linux') === 'curl -fsSL https://antigravity.google/cli/install.sh | bash' &&
          agyInstallCommand('win32') === 'irm https://antigravity.google/cli/install.ps1 | iex',
        `${agyInstallCommand('darwin')} · ${agyInstallCommand('win32')} — the texts live in agyInstallCommand in src/platform/host-os/vendors.ts`,
      )
      t.check('looking for agy fetched nothing', wire.trips.length === 0, json(wire.trips))

      const world = { platform: process.platform, path: process.env.PATH ?? '', home }
      const homeBin = agyDefaultDir(home)
      installStandIn(homeBin, '1.5.24', node)
      process.env.STANDIN_AGY_LOG = nextLog('found-home')
      const atHome = await findAgy(agyLookupCandidates(world))
      t.check(`the ordinary lookup finds agy only in ${AGY_DEFAULT_PLACE} (Google’s default place), with its version`, atHome?.path === agyIn(homeBin) && atHome.version === '1.5.24', json(atHome))

      installFailingAgy(binDir)
      const pastBroken = await findAgy(agyLookupCandidates(world))
      t.check(`an agy on PATH whose --version fails is passed over for the one in ${AGY_DEFAULT_PLACE}`, pastBroken?.path === agyIn(homeBin), json(pastBroken))

      installStandIn(binDir, '1.5.25', node)
      const onPathLog = nextLog('found-path')
      process.env.STANDIN_AGY_LOG = onPathLog
      const onPath = await findAgy(agyLookupCandidates(world))
      const runs = metaOf(readStandInLog(onPathLog), 'started')
      t.check(
        `agy first on PATH is found before ${AGY_DEFAULT_PLACE}, and its version is read from \`agy --version\` alone`,
        onPath?.path === shim && onPath.version === '1.5.25' && runs.length === 1 && json(runs[0]?.argv) === json(['--version']),
        json({ onPath, argv: runs.map(r => r.argv) }),
      )

      const winBin = join(road.scratch, 'win-bin')
      const localAppData = join(road.scratch, 'LocalAppData')
      mkdirSync(winBin, { recursive: true })
      writeFileSync(join(winBin, 'agy.exe'), '')
      t.check(
        'on Windows the ordinary lookup is agy.exe on PATH, then %LOCALAPPDATA%\\agy\\bin\\agy.exe (computed, nothing run)',
        json(agyLookupCandidates({ platform: 'win32', path: winBin, home, localAppData })) === json([join(winBin, 'agy.exe'), join(localAppData, 'agy', 'bin', 'agy.exe')]) &&
          json(agyLookupCandidates({ platform: 'win32', path: '', home })) === json([join(home, 'AppData', 'Local', 'agy', 'bin', 'agy.exe')]),
        json(agyLookupCandidates({ platform: 'win32', path: winBin, home, localAppData })),
      )
    }

    t.section('No proof can reach an agy it did not put down: under the proof shape only the named seam is looked at')
    {
      const shim = agyIn(binDir)
      const ruleLog = nextLog('rule')
      process.env.STANDIN_AGY_LOG = ruleLog
      process.env.MERCURY_AGY_PATH = 'none'
      const underDefault = { candidates: agyCandidates(), found: await findAgy() }
      delete process.env.MERCURY_AGY_PATH
      const unset = { proofShape: isProofShapeRun(), candidates: agyCandidates(), found: await findAgy() }
      t.check(
        'a real-looking agy first on PATH and in the home’s .local/bin: with the preload’s default (none) nothing is found and nothing is run',
        underDefault.candidates.length === 0 && underDefault.found === null && readStandInLog(ruleLog).length === 0,
        json({ underDefault, runs: readStandInLog(ruleLog).length }),
      )
      t.check(
        'the same with no seam at all: the proof shape alone means nothing is looked for and nothing is run',
        unset.proofShape && unset.candidates.length === 0 && unset.found === null && readStandInLog(ruleLog).length === 0,
        json({ unset, runs: readStandInLog(ruleLog).length }),
      )
      process.env.MERCURY_AGY_PATH = agyIn(agyDefaultDir(home))
      const named = await findAgy()
      const runs = metaOf(readStandInLog(ruleLog), 'started')
      t.check(
        'a seam that names a path makes it the only candidate: that one is run and nothing else',
        json(agyCandidates()) === json([agyIn(agyDefaultDir(home))]) && named?.version === '1.5.24' && runs.length === 1,
        json({ named, runs: runs.length }),
      )
      process.env.MERCURY_AGY_PATH = shim
    }

    t.section('A turn: agy acp with Mercury’s honest name, the user’s words alone, agy’s own events')
    {
      const words = 'Make hello.txt say hello agy'
      const run = await start('turn', 'turn')
      const opened = await run.client.newSession()
      const end = await run.client.prompt(opened.sessionId, [{ type: 'text', text: words }])
      const entries = run.entries()
      const started = metaOf(entries, 'started')[0]
      const init = sentBy(entries, 'initialize')[0]?.msg?.params
      t.check('the command is the user’s agy with the single argument acp, in the session’s folder', json(started?.argv) === json(['acp']) && started?.cwd === workspace, json({ argv: started?.argv, cwd: started?.cwd }))
      t.check(
        'initialize names Mercury honestly with its real version and lends agy no file system or terminal',
        json(init?.clientInfo) === json({ name: 'mercury', title: 'Mercury', version: VERSION }) &&
          json(init?.clientCapabilities) === json({ fs: { readTextFile: false, writeTextFile: false }, terminal: false }) &&
          init?.protocolVersion === 1,
        json(init),
      )
      const ordinary = new Set(Object.keys(subprocessEnv()))
      const added = (started?.env ?? []).filter(key => !ordinary.has(key) && !SHELL_ADDED.has(key))
      const googleKeys = (started?.env ?? []).filter(key => /^(AGY_|GEMINI_|GOOGLE_)/.test(key) || key === 'SSH_TTY')
      t.check('agy runs in Mercury’s ordinary child environment: no key added, no Google or agy value set', added.length === 0 && googleKeys.length === 0, json({ added, googleKeys }))
      t.check(
        'session/new carries the session’s folder and no MCP server when none is lent',
        json(sentBy(entries, 'session/new')[0]?.msg?.params) === json({ cwd: workspace, mcpServers: [] }),
        json(sentBy(entries, 'session/new')[0]?.msg?.params),
      )
      t.check(
        'the session’s options are read from agy: its models and thinking levels',
        json(opened.config.models.map(m => m.value)) === json(['gemini-standin-pro', 'gemini-standin-flash']) &&
          opened.config.model === 'gemini-standin-pro' &&
          json(opened.config.thoughtLevels.map(l => l.value)) === json(['low', 'medium', 'high', 'extra', 'max']) &&
          opened.config.thoughtLevel === 'medium',
        json(opened.config),
      )
      const kinds = run.updates.map(u => u.update.sessionUpdate)
      const toolCall = run.updates.find(u => u.update.sessionUpdate === 'tool_call')?.update as { content?: Array<{ type: string; path?: string; oldText?: string; newText?: string }> } | undefined
      const diff = toolCall?.content?.find(c => c.type === 'diff')
      t.check(
        'the turn streams agy’s thinking, its own tool call with a diff, its text and its usage, and ends end_turn',
        json(kinds) === json(['agent_thought_chunk', 'tool_call', 'tool_call_update', 'agent_message_chunk', 'usage_update']) &&
          diff?.path === join(workspace, 'hello.txt') &&
          diff.oldText === 'hello\n' &&
          diff.newText === 'hello agy\n' &&
          end.stopReason === 'end_turn' &&
          end.failure === null,
        json({ kinds, diff, end }),
      )
      const prompts = sentBy(entries, 'session/prompt')
      t.check(
        'session/prompt holds the user’s words alone',
        prompts.length === 1 && json(prompts[0]?.msg?.params) === json({ sessionId: opened.sessionId, prompt: [{ type: 'text', text: words }] }),
        json(prompts.map(p => p.msg?.params)),
      )
      const sent = sentBy(entries).map(e => json(e.msg))
      t.check(
        'nothing Mercury sends carries a system prompt, a _meta block or an identity sentence',
        sent.every(line => !line.includes('_meta') && !line.includes('systemPrompt') && !/you are/i.test(line)),
        sent.filter(line => line.includes('_meta') || line.includes('systemPrompt') || /you are/i.test(line)).join(' | '),
      )
      t.check(
        'Mercury sends initialize, session/new and session/prompt, and never authenticate on its own',
        json(sentBy(entries).map(e => e.msg?.method)) === json(['initialize', 'session/new', 'session/prompt']),
        json(sentBy(entries).map(e => e.msg?.method)),
      )
      const pid = started?.pid
      await run.client.close()
      let alive = true
      try {
        process.kill(pid ?? 0, 0)
      } catch {
        alive = false
      }
      t.check('close() stops the agy process', !alive, `pid ${String(pid)}`)
    }

    t.section('The bridge entry: agy acp --process-per-session, the entry passed as is, the stand-in reaching it as an MCP client')
    {
      const run = await start('turn-bridge', 'turn', { mcpServers: [bridgeEntry] })
      await run.client.newSession()
      const entries = run.entries()
      const started = metaOf(entries, 'started')[0]
      const tools = metaOf(entries, 'mcp-tools')[0]
      const init = mcpSeen.find(s => s.method === 'initialize')
      t.check('with an http MCP entry the command is agy acp --process-per-session', json(started?.argv) === json(['acp', '--process-per-session']), json(started?.argv))
      t.check('session/new carries that entry and nothing else', json(sentBy(entries, 'session/new')[0]?.msg?.params?.mcpServers) === json([bridgeEntry]), json(sentBy(entries, 'session/new')[0]?.msg?.params))
      t.check(
        'the stand-in posts to the entry as an MCP client: its bearer header, the URL’s Host, JSON and event-stream accepted',
        init?.headers.authorization === 'Bearer proof-token' &&
          init.headers.host === `127.0.0.1:${fixturePort}` &&
          init.headers['content-type'] === 'application/json' &&
          init.headers.accept === 'application/json, text/event-stream',
        json(init?.headers),
      )
      t.check(
        'the stand-in keeps lent tools within a 16 KB budget and drops the largest that do not fit',
        json(tools?.kept) === json(['fixture_echo']) && json(tools?.dropped) === json(['fixture_huge']),
        json(tools),
      )
      await run.client.close()

      const unflagged = await start('bridge-unflagged', 'turn', {
        mcpServers: [bridgeEntry],
        spawnImpl: (cmd, _args, o) => realNdjsonChild(cmd, ['acp'], o),
      })
      let refusal: unknown = null
      try {
        await unflagged.client.newSession()
      } catch (error) {
        refusal = error
      }
      t.check(
        'the stand-in refuses an http MCP entry without --process-per-session, as Google’s flag table says the real one needs it',
        refusal instanceof AgyFailureError && refusal.failure.kind === 'agy-error' && refusal.failure.text.includes('--process-per-session'),
        String(refusal),
      )
      await unflagged.client.close()
    }

  } finally {
    fixture.close()
  }
}
