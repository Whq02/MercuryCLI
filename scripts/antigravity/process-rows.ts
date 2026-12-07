import { chmodSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import type { McpServer, RequestPermissionRequest, RequestPermissionResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import { realNdjsonChild } from '../../src/crew/crewmates/adapters/ndjsonChild.ts'
import { agyInstallCommand, findAgy } from '../../src/integrations/antigravity/agyBinary.ts'
import { startAgy, type AgyStartOptions } from '../../src/integrations/antigravity/agyClient.ts'
import { AgyFailureError } from '../../src/integrations/antigravity/agyFailures.ts'
import { subprocessEnv } from '../../src/platform/processes/subprocessEnv.ts'
import { installStandIn, metaOf, readStandInLog, sentBy, type Road, type StandInEntry } from './standIn.ts'

const json = (value: unknown): string => JSON.stringify(value)

export async function processRows(road: Road): Promise<void> {
  const { t, binDir, workspace, home, node, nextLog } = road
  const VERSION = road.version
  const wire = { trips: road.trips }
  const SHELL_ADDED = new Set(['PWD', 'OLDPWD', 'SHLVL', '_'])

  interface Started {
    client: Awaited<ReturnType<typeof startAgy>>
    log: string
    updates: Array<{ sessionId: string; update: SessionUpdate }>
    asks: RequestPermissionRequest[]
    entries: () => StandInEntry[]
  }

  async function start(
    label: string,
    scenario: string,
    extra: Partial<AgyStartOptions> = {},
    answer: (req: RequestPermissionRequest, signal: AbortSignal) => Promise<RequestPermissionResponse> = async () => ({ outcome: { outcome: 'cancelled' } }),
  ): Promise<Started> {
    const log = nextLog(label)
    process.env.STANDIN_AGY_LOG = log
    process.env.STANDIN_AGY_SCENARIO = scenario
    const updates: Started['updates'] = []
    const asks: RequestPermissionRequest[] = []
    const client = await startAgy({
      path: join(binDir, 'agy'),
      cwd: workspace,
      mcpServers: [],
      onUpdate: (sessionId, update) => updates.push({ sessionId, update }),
      onPermission: (req, signal) => {
        asks.push(req)
        return answer(req, signal)
      },
      ...extra,
    })
    return { client, log, updates, asks, entries: () => readStandInLog(log) }
  }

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
    t.section('Found: the user’s own agy, read by its version; without it, Google’s command and nothing fetched')
    {
      const missing = await findAgy()
      t.check('with no agy on PATH or in ~/.local/bin, findAgy() is null', missing === null, json(missing))
      t.check(
        "Google's install command is the text Google publishes for each platform",
        agyInstallCommand('darwin') === 'curl -fsSL https://antigravity.google/cli/install.sh | bash' &&
          agyInstallCommand('linux') === 'curl -fsSL https://antigravity.google/cli/install.sh | bash' &&
          agyInstallCommand('win32') === 'irm https://antigravity.google/cli/install.ps1 | iex',
        `${agyInstallCommand('darwin')} · ${agyInstallCommand('win32')} — the texts live in agyInstallCommand in src/integrations/antigravity/agyBinary.ts`,
      )
      t.check('looking for agy fetched nothing', wire.trips.length === 0, json(wire.trips))

      const homeBin = join(home, '.local', 'bin')
      installStandIn(homeBin, '1.5.24', node)
      const versionLog = nextLog('found-home')
      process.env.STANDIN_AGY_LOG = versionLog
      const atHome = await findAgy()
      t.check('agy only in ~/.local/bin (Google’s default place) is found there with its version', atHome?.path === join(homeBin, 'agy') && atHome.version === '1.5.24', json(atHome))

      writeFileSync(join(binDir, 'agy'), '#!/bin/sh\nexit 1\n')
      chmodSync(join(binDir, 'agy'), 0o755)
      const pastBroken = await findAgy()
      t.check('an agy on PATH whose --version fails is passed over for the one in ~/.local/bin', pastBroken?.path === join(homeBin, 'agy'), json(pastBroken))

      installStandIn(binDir, '1.5.25', node)
      const onPathLog = nextLog('found-path')
      process.env.STANDIN_AGY_LOG = onPathLog
      const onPath = await findAgy()
      const runs = metaOf(readStandInLog(onPathLog), 'started')
      t.check(
        'agy first on PATH is found before ~/.local/bin, and its version is read from `agy --version` alone',
        onPath?.path === join(binDir, 'agy') && onPath.version === '1.5.25' && runs.length === 1 && json(runs[0]?.argv) === json(['--version']),
        json({ onPath, argv: runs.map(r => r.argv) }),
      )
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
