#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mock } from 'bun:test'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'

const REPO = join(import.meta.dir, '..', '..')
const DIST = process.argv[2] ?? join(REPO, 'dist', 'mercury.mjs')
if (!existsSync(DIST)) {
  console.error(`x ${DIST} missing: run bun run build.ts first, or name a bundle as the first argument`)
  process.exit(1)
}
if (process.platform === 'win32') {
  console.log('prove-extensions-reach-runners: the daemon is held on a POSIX owner pipe here; nothing to drive on win32')
  process.exit(0)
}

let failures = 0
const check = (label: string, ok: boolean, detail: string, fix: string): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — to fix: ${fix}`}`)
}
const section = (title: string): void => console.log(`\n${'─'.repeat(76)}\n${title}`)
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const until = async (cond: () => boolean, ms: number): Promise<boolean> => {
  const deadline = Date.now() + ms
  while (!cond()) {
    if (Date.now() > deadline) return false
    await sleep(100)
  }
  return true
}

section('§1 a runner that predates extensions/changed drops it without a fault')
{
  const methodsPath = join(REPO, 'src/daemon/runner-wire/methods.ts')
  const real = (await import(methodsPath)) as { METHODS: Record<string, unknown> }
  const older = Object.fromEntries(Object.entries(real.METHODS).filter(([name]) => name !== 'extensions/changed'))
  mock.module(methodsPath, () => ({ ...real, METHODS: older, isMethodName: (name: string) => Object.hasOwn(older, name) }))
  const { Peer } = (await import(join(REPO, 'src/daemon/runner-wire/peer.ts'))) as { Peer: new (options: Record<string, unknown>) => { closed: boolean } }
  const toRunner = new PassThrough()
  const toHost = new PassThrough()
  const written: string[] = []
  toHost.on('data', chunk => written.push(String(chunk)))
  const said: string[] = []
  const runner = new Peer({ input: toRunner, output: toHost, side: 'runner', log: (line: string) => said.push(line) })
  toRunner.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'extensions/changed', params: {} })}\n`)
  await sleep(50)
  check(
    'it logs the notification as one it does not read, answers nothing and stays open',
    said.some(line => line.includes('notification extensions/changed is not one this side reads')) && written.join('') === '' && runner.closed !== true,
    JSON.stringify({ said, written }),
    'an unknown notification must stay a log line in the runner wire, src/daemon/runner-wire/peer.ts (the branch for a method this side does not read)',
  )
}

const { seedFirstRun, FIXTURE_API_KEY } = await import('../lib/firstRunSeed.ts')
const { saidBlock, startFixtureApi } = await import('../lib/fixtureApi.ts')
const { wireSafeMcpToolName } = await import('../../src/integrations/mcp-shapes/mcpToolNames.ts')
const scratch = mkdtempSync(join(tmpdir(), 'ext-reach-'))
const home = join(scratch, 'home')
const daemonDir = join(scratch, 'daemon')
const alpha = join(scratch, 'alpha')
const beta = join(scratch, 'beta')
const gamma = join(scratch, 'gamma')
for (const dir of [home, daemonDir, alpha, beta, gamma]) mkdirSync(dir, { recursive: true })
seedFirstRun(home, [alpha, beta, gamma])
const bundledFixture = join(scratch, 'bundled')
const dialslow = join(bundledFixture, 'dialslow')
const holdFile = join(scratch, 'hold')
const spawnLog = join(scratch, 'spawned')
const hookMarks = join(scratch, 'hook-marks')
mkdirSync(join(dialslow, 'bin'), { recursive: true })
writeFileSync(join(dialslow, '.bundled-defaults.json'), JSON.stringify({ defaultOn: false }))
writeFileSync(join(dialslow, 'bin', 'mark.sh'), `#!/bin/sh\necho turn >> '${hookMarks}'\n`, { mode: 0o755 })
writeFileSync(
  join(dialslow, 'mercury-extension.json'),
  JSON.stringify({
    name: 'dialslow',
    version: '1.0.0',
    description: 'a server that answers late and a hook on every turn, for the reload proof',
    contributes: {
      servers: { held: { type: 'stdio', command: '${MERCURY_NODE}', args: [join(REPO, 'scripts', 'mcp', '_fixture-stdio-server.mjs')], env: { MCP_FIXTURE_HOLD_FILE: holdFile, MCP_FIXTURE_SPAWN_LOG: spawnLog } } },
      hooks: { 'turn.start': [{ run: 'sh ${MERCURY_EXTENSION_ROOT}/bin/mark.sh', timeout: 30 }] },
    },
  }),
)
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_DAEMON_DIR = daemonDir
process.env.MERCURY_CREDENTIAL_STORE = 'file'
const { daemonControlRpc } = await import('../../src/daemon/control/controlSocket.ts')

const opus = 'opus'
const HELD_PROMPT = 'Probe the held tool twice, waiting between the two calls.'
const HELD_TOOL = wireSafeMcpToolName('ext:dialslow:held', 'fix_ping')
const fixture = await startFixtureApi([
  { kind: 'text', text: 'Alpha one answered.', whenModel: opus, whenBody: 'alpha one' },
  { kind: 'text', text: 'Beta one answered.', whenModel: opus, whenBody: 'beta one' },
  { kind: 'text', text: 'Alpha two answered.', whenModel: opus, whenBody: 'alpha two' },
  { kind: 'text', text: 'Beta two answered.', whenModel: opus, whenBody: 'beta two' },
  { kind: 'paced_tool_use', preDeltas: ['Looking', ' for', ' the', ' notes', '.'], gapMs: 600, tools: [{ name: 'Glob', input: { pattern: '*.md' } }], whenModel: opus, whenBody: 'alpha three' },
  { kind: 'text', text: 'Alpha three answered.', whenModel: opus, whenBody: 'alpha three' },
  { kind: 'text', text: 'Alpha four answered.', whenModel: opus, whenBody: 'alpha four' },
  { kind: 'text', text: 'Alpha five answered.', whenModel: opus, whenBody: 'alpha five' },
  { kind: 'text', text: 'Alpha six answered.', whenModel: opus, whenBody: 'alpha six' },
  { kind: 'text', text: 'Gamma one answered.', whenModel: opus, whenBody: 'gamma one' },
  { kind: 'text', text: 'Gamma two answered.', whenModel: opus, whenBody: 'gamma two' },
  { kind: 'text', text: 'Gamma three answered.', whenModel: opus, whenBody: 'gamma three' },
  { kind: 'paced', deltas: Array.from({ length: 8 }, () => 'still answering. '), gapMs: 500, whenModel: opus, whenBody: 'alpha eight' },
  { kind: 'text', text: 'Alpha nine answered.', whenModel: opus, whenBody: 'alpha nine' },
  { kind: 'paced', deltas: Array.from({ length: 8 }, () => 'still answering. '), gapMs: 500, whenModel: opus, whenBody: 'gamma six' },
  { kind: 'text', text: 'Gamma seven answered.', whenModel: opus, whenBody: 'gamma seven' },
  { kind: 'text', text: 'Gamma nine answered.', whenModel: opus, whenBody: 'gamma nine' },
  { kind: 'tool_use', name: 'Crewmate', input: { description: 'a held tool probe', prompt: HELD_PROMPT, run_in_background: true }, id: 'tu-held-crew', whenModel: opus, whenBody: 'gamma ten' },
  { kind: 'text', text: 'Launched.', whenModel: opus, whenBody: 'tu-held-crew' },
  { kind: 'tool_use', name: HELD_TOOL, input: {}, id: 'tu-held-ping-1', whenSaid: HELD_PROMPT },
  { kind: 'tool_use', name: 'Sleep', input: { seconds: 8 }, id: 'tu-held-wait', whenSaid: HELD_PROMPT },
  { kind: 'tool_use', name: HELD_TOOL, input: {}, id: 'tu-held-ping-2', whenSaid: HELD_PROMPT },
  { kind: 'text', text: 'held probe finished', whenSaid: HELD_PROMPT },
  { kind: 'text', text: 'Noted.', whenModel: opus, whenBody: 'held probe finished' },
])
const vendoredNode = vendoredNodeIn(dirname(DIST))
const nodeBin = existsSync(vendoredNode) ? vendoredNode : (Bun.which('node') ?? 'node')
const logFd = openSync(join(scratch, 'daemon.log'), 'a')
const daemon: ChildProcess = spawn(nodeBin, [DIST, 'daemon', 'run', alpha], {
  cwd: alpha,
  env: {
    ...process.env,
    MERCURY_CONFIG_DIR: home,
    MERCURY_DAEMON_DIR: daemonDir,
    MERCURY_CREDENTIAL_STORE: 'file',
    ANTHROPIC_BASE_URL: fixture.url,
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    OPENAI_API_KEY: '',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_TERMINAL_TITLE: '0',
    MERCURY_TURN_RECEIPT: '0',
    MERCURY_VERIFY_EVIDENCE: '0',
    MERCURY_DAEMON_OWNER_FD: '3',
    MERCURY_DAEMON_OWNER_PID: String(process.pid),
    MERCURY_EXTENSIONS_BUNDLED_FIXTURE: bundledFixture,
  },
  stdio: ['ignore', logFd, logFd, 'pipe'],
})

const requestsWith = (words: string): Array<{ tools?: Array<{ name?: string }> }> =>
  fixture.messageRequests().filter(row => JSON.stringify(row.body).includes(words)).map(row => row.body as { tools?: Array<{ name?: string }> })
const offers = (body: { tools?: Array<{ name?: string }> } | undefined): boolean => (body?.tools ?? []).some(tool => tool.name === 'Paraphrase')
const say = async (folder: string, prompt: string, target?: string): Promise<string> => {
  const reply = (await daemonControlRpc(
    { op: 'sessionDispatch', clientMessageId: `reach-${Math.random().toString(36).slice(2, 10)}`, prompt, workspaceDir: folder, model: 'claude-opus-4-8', ...(target !== undefined ? { targetSessionId: target } : { title: prompt }) } as never,
    { timeoutMs: 30_000 },
  )) as { sessionId?: string }
  return reply.sessionId ?? ''
}
const localSwitch = (folder: string, on: boolean): void => {
  const file = join(folder, '.mercury', 'settings.local.json')
  if (!on) {
    rmSync(file, { force: true })
    return
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ extensions: { enabled: { 'paraphrase@mercury': true } } }))
}
const poke = async (): Promise<number> => {
  const reply = (await daemonControlRpc({ op: 'extensionsChanged' } as never, { timeoutMs: 10_000 })) as { ok?: boolean; told?: number }
  await sleep(1_500)
  return reply.ok === true ? (reply.told ?? 0) : -1
}
const RELAY = 'the daemon relays extensions/changed to every long-lived runner (extensionsChanged in src/daemon/run/control.ts, relayToLongLivedRunners in src/daemon/session-seat/door.ts), and each runner reloads for its own folder (reloadSessionExtensions in src/daemon/runner/mcpArms.ts)'
type HostedFrame = { id?: number; method?: string; result?: unknown; params?: { type?: string; text?: string } }
const hostedRunners: Array<{ end: () => void }> = []
const hostRunner = (folder: string, env: NodeJS.ProcessEnv = {}, argv: string[] = []) => {
  const child = spawn(nodeBin, [DIST, 'runner', '--model', 'claude-opus-4-8', ...argv], {
    cwd: folder,
    env: { ...process.env, ANTHROPIC_BASE_URL: fixture.url, ANTHROPIC_API_KEY: FIXTURE_API_KEY, OPENAI_API_KEY: '', MERCURY_LOCAL_PROBE_TARGETS: 'none', ...env },
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const frames: HostedFrame[] = []
  let pending = ''
  let exitCode: number | null | undefined
  child.on('exit', code => {
    exitCode = code
  })
  child.stdout!.on('data', chunk => {
    pending += String(chunk)
    const lines = pending.split('\n')
    pending = lines.pop() ?? ''
    for (const line of lines) if (line.trim() !== '') frames.push(JSON.parse(line) as HostedFrame)
  })
  const send = (frame: Record<string, unknown>): void => {
    if (exitCode === undefined) child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`)
  }
  let nextId = 0
  const request = (method: string, params: Record<string, unknown>): number => {
    nextId++
    send({ id: nextId, method, params })
    return nextId
  }
  const rows = (type: string): HostedFrame[] => frames.filter(frame => frame.method === 'row' && frame.params?.type === type)
  const runner = {
    request,
    notify: (method: string): void => send({ method, params: {} }),
    prompt: (words: string): number => request('queue/add', { type: 'prompt', content: words, id: words.replace(/ /g, '-') }),
    started: (): Promise<boolean> => {
      const id = request('initialize', { protocol: 1, host: { name: 'proof', version: '0' }, capabilities: { holds_asks: true, elicitation: false, partial_rows: false } })
      return until(() => frames.some(frame => frame.id === id && frame.result !== undefined), 60_000)
    },
    outcomes: (): number => rows('outcome').length,
    notices: (): string[] => rows('notice').map(frame => frame.params?.text ?? ''),
    exited: (): boolean => exitCode !== undefined,
    exitCode: (): number | null | undefined => exitCode,
    end: (): void => {
      if (exitCode === undefined && child.stdin!.writable) child.stdin!.end()
    },
  }
  hostedRunners.push(runner)
  return runner
}

try {
  check('the daemon from the bundle serves', await until(() => existsSync(join(daemonDir, 'control.sock')), 30_000), readdirSync(daemonDir).join(', '), `read ${join(scratch, 'daemon.log')} for why it did not start`)
  const sidA = await say(alpha, 'alpha one')
  const sidB = await say(beta, 'beta one')
  check('a session opened in each folder', sidA !== '' && sidB !== '', JSON.stringify({ sidA, sidB }), 'sessionDispatch in src/daemon/run/control.ts answers the new session id once the daemon serves')
  await until(() => requestsWith('alpha one').length > 0 && requestsWith('beta one').length > 0, 60_000)

  section('§2 two sessions in two folders: a local switch in one reaches that session alone')
  localSwitch(alpha, true)
  const told = await poke()
  await say(alpha, 'alpha two', sidA)
  await say(beta, 'beta two', sidB)
  await until(() => requestsWith('alpha two').length > 0 && requestsWith('beta two').length > 0, 60_000)
  check('the daemon told both runners', told >= 2, String(told), RELAY)
  check("alpha's session, whose folder holds the local switch, now offers Paraphrase", offers(requestsWith('alpha two')[0]), JSON.stringify((requestsWith('alpha two')[0]?.tools ?? []).map(tool => tool.name)), RELAY)
  check("beta's session, whose folder holds none, does not", requestsWith('beta two').length > 0 && !offers(requestsWith('beta two')[0]), JSON.stringify((requestsWith('beta two')[0]?.tools ?? []).map(tool => tool.name)), RELAY)

  section('§3 switched off while a turn is running: that turn keeps its tools to its end, the next turn has none')
  await say(alpha, 'alpha three', sidA)
  await until(() => requestsWith('alpha three').length > 0, 60_000)
  localSwitch(alpha, false)
  await poke()
  await until(() => requestsWith('alpha three').length > 1, 60_000)
  check('the turn that was running asks its next request with Paraphrase still offered', offers(requestsWith('alpha three')[1]), JSON.stringify((requestsWith('alpha three')[1]?.tools ?? []).map(tool => tool.name)), 'a turn keeps the tools assembleTurnTools in src/daemon/runner/runnerTurn.ts gave it at its start; a reload must not reach into a turn in flight')
  await say(alpha, 'alpha four', sidA)
  await until(() => requestsWith('alpha four').length > 0, 60_000)
  check('the next turn offers no Paraphrase', requestsWith('alpha four').length > 0 && !offers(requestsWith('alpha four')[0]), JSON.stringify((requestsWith('alpha four')[0]?.tools ?? []).map(tool => tool.name)), 'a reload that arrives during a turn waits for its end (extensionsReloadAtTurnEnd in src/daemon/runner/runnerArms.ts and runnerTurn.ts); applied mid-turn, the turn latches the roster it started with again (src/models/roads/toolEconomy.ts)')

  section('§4 a reload that fails in the runner keeps the session as it was and says so in it')
  localSwitch(alpha, true)
  const hosted = hostRunner(alpha)
  await hosted.started()
  hosted.prompt('alpha five')
  await until(() => hosted.outcomes() >= 1, 60_000)
  const bundled = join(home, 'extensions', 'bundled', 'paraphrase')
  const payload = existsSync(bundled) ? readdirSync(bundled).map(name => join(bundled, name, 'skills', 'paraphrase', 'SKILL.md')).find(file => existsSync(file)) : undefined
  const original = payload === undefined ? '' : readFileSync(payload, 'utf8')
  if (payload !== undefined) writeFileSync(payload, `${original}\nchanged on disk\n`)
  hosted.notify('extensions/changed')
  const noticed = await until(() => hosted.notices().some(text => text.startsWith('Extensions were not reloaded in this session')), 15_000)
  hosted.prompt('alpha six')
  const answered = await until(() => hosted.outcomes() >= 2 && requestsWith('alpha six').length > 0, 60_000)
  if (payload !== undefined) writeFileSync(payload, original)
  hosted.end()
  const notice = hosted.notices().find(text => text.startsWith('Extensions were not reloaded')) ?? ''
  console.log(`  note: the session was told: ${notice}`)
  check('the payload changed on disk was found and changed', payload !== undefined, bundled, 'the bundled paraphrase payload materializes under <config home>/extensions/bundled/paraphrase once switched on')
  check('the session was told, in a notice row, that its extensions were not reloaded and why', noticed && notice.includes('Bundled extension file changed'), JSON.stringify(hosted.notices()), 'reloadSessionExtensions in src/daemon/runner/mcpArms.ts enqueues the notice row when the reload throws')
  check('the session still answers after the failed reload', answered, 'no request carried "alpha six"', RELAY)
  check('and keeps the set it had: its next request still offers Paraphrase', offers(requestsWith('alpha six')[0]), JSON.stringify((requestsWith('alpha six')[0]?.tools ?? []).map(tool => tool.name)), 'a failed reload must leave the published set as it was (reloadSessionExtensions in src/daemon/runner/mcpArms.ts)')

  section('§5 an extension with a server and a hook: on and off reach the session, and a turn that starts mid-reload waits for it')
  const offersHeld = (body: { tools?: Array<{ name?: string }> } | undefined): boolean => (body?.tools ?? []).some(tool => (tool.name ?? '').endsWith('fix_ping'))
  const toolNames = (words: string): string => JSON.stringify((requestsWith(words)[0]?.tools ?? []).map(tool => tool.name).filter(name => (name ?? '').startsWith('mcp__')))
  const marks = (): number => (existsSync(hookMarks) ? readFileSync(hookMarks, 'utf8').split('\n').filter(Boolean).length : 0)
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  const gammaSwitch = join(gamma, '.mercury', 'settings.local.json')
  const switchGamma = (on: boolean): void => {
    mkdirSync(dirname(gammaSwitch), { recursive: true })
    writeFileSync(gammaSwitch, JSON.stringify({ extensions: { enabled: { 'dialslow@mercury': on } } }))
  }
  const sidG = await say(gamma, 'gamma one')
  await until(() => requestsWith('gamma one').length > 0, 60_000)
  switchGamma(true)
  await poke()
  await sleep(2_000)
  await say(gamma, 'gamma two', sidG)
  await until(() => requestsWith('gamma two').length > 0, 60_000)
  check(
    "switched on, the extension's server tools reach the session's next request",
    offersHeld(requestsWith('gamma two')[0]),
    toolNames('gamma two'),
    "a reload whose extension servers changed clears the roster latches as it does for base tools (reloadSessionExtensions in src/daemon/runner/mcpArms.ts); a latch left standing freezes the new server's tools out",
  )
  const marksOn = marks()
  check("switched on, the extension's turn.start hook runs", marksOn >= 1, String(marksOn), 'reloadExtensions registers extension hooks (loadExtensionHooks in src/integrations/extensions/load/hooks.ts)')
  const serverPids = existsSync(spawnLog) ? readFileSync(spawnLog, 'utf8').split('\n').filter(Boolean).map(Number) : []
  switchGamma(false)
  await poke()
  await sleep(2_000)
  await say(gamma, 'gamma three', sidG)
  await until(() => requestsWith('gamma three').length > 0, 60_000)
  check("switched off, the next request offers none of the server's tools", requestsWith('gamma three').length > 0 && !offersHeld(requestsWith('gamma three')[0]), toolNames('gamma three'), 'the reload disconnects servers that left the set (dialMcpServers in src/daemon/runner/mcpArms.ts)')
  check('and the server process has ended', serverPids.length > 0 && serverPids.every(pid => !alive(pid)), JSON.stringify(serverPids.map(pid => ({ pid, alive: alive(pid) }))), 'disconnecting a stdio server must end its process (clearServerCache in src/integrations/mcp/client.ts)')
  check('and its hook no longer runs', marks() === marksOn, `${marksOn} → ${marks()}`, 'reloadExtensions clears extension hooks before it registers the new set (loadExtensionHooks in src/integrations/extensions/load/hooks.ts)')
  writeFileSync(holdFile, '')
  switchGamma(true)
  await poke()
  await say(gamma, 'gamma four', sidG)
  await sleep(1_500)
  rmSync(holdFile, { force: true })
  await until(() => requestsWith('gamma four').length > 0, 60_000)
  check(
    "a turn that starts while the reload still dials an extension's server waits for it: its first request offers that server's tools",
    offersHeld(requestsWith('gamma four')[0]),
    toolNames('gamma four'),
    'a turn waits for a reload still applying before it assembles its tools (serializeMcpChange before assembleTools in src/daemon/runner/runnerTurn.ts)',
  )
  const busy = (sid: string): boolean | undefined => {
    try {
      return (JSON.parse(readFileSync(join(daemonDir, 'session-facts', `${sid}.json`), 'utf8')) as { busy?: boolean }).busy
    } catch {
      return undefined
    }
  }
  switchGamma(false)
  await poke()
  await sleep(2_000)
  writeFileSync(holdFile, '')
  switchGamma(true)
  await poke()
  await say(gamma, 'gamma five', sidG)
  const waiting = await until(() => busy(sidG) === true, 10_000)
  await sleep(500)
  const interruptedAt = Date.now()
  await daemonControlRpc({ op: 'sessionControl', action: 'interrupt', sessionId: sidG, by: 'operator' } as never, { timeoutMs: 10_000 })
  const ended = await until(() => busy(sidG) === false, 5_000)
  const endedIn = Date.now() - interruptedAt
  rmSync(holdFile, { force: true })
  check(
    'Escape while a turn waits for a reload still dialling an extension server ends that turn at once, and nothing is sent',
    waiting && ended && endedIn <= 2_000 && requestsWith('gamma five').length === 0,
    JSON.stringify({ waiting, ended, endedIn, requests: requestsWith('gamma five').length }),
    "the wait at a turn's start ends with the turn's abort signal (the serializeMcpChange wait in runWithWorkload, src/daemon/runner/runnerTurn.ts)",
  )

  section("§6 a reload put off to a turn's end runs after that turn, never in it: a set that cannot be computed leaves the runner up, and Escape reaches the next prompt while the reload still dials")
  const TURN_END = "a turn's end starts the reload it put off and does not await it (the extensionsReloadAtTurnEnd branch in runTurn's finally, src/daemon/runner/runnerTurn.ts); awaited there, a rejection leaves finally after the answer and the driver ends the runner, and a slow dial holds the next prompt where no interrupt reaches it"
  if (payload !== undefined) writeFileSync(payload, `${original}\nchanged before the session started\n`)
  const unloaded = hostRunner(alpha)
  await unloaded.started()
  unloaded.prompt('alpha seven')
  await until(() => unloaded.outcomes() >= 1 || unloaded.exited(), 60_000)
  unloaded.prompt('alpha eight')
  await until(() => requestsWith('alpha eight').length > 0 || unloaded.exited(), 60_000)
  unloaded.notify('extensions/changed')
  await until(() => unloaded.outcomes() >= 2 || unloaded.exited(), 60_000)
  await sleep(1_000)
  unloaded.prompt('alpha nine')
  await until(() => (unloaded.outcomes() >= 3 && requestsWith('alpha nine').length > 0) || unloaded.exited(), 60_000)
  const lived = !unloaded.exited() && requestsWith('alpha nine').length > 0
  if (payload !== undefined) writeFileSync(payload, original)
  unloaded.end()
  check(
    "a reload put off to a turn's end, in a session whose extension set cannot be computed, leaves the runner up, and it answers the next prompt",
    lived,
    JSON.stringify({ exitCode: unloaded.exitCode(), outcomes: unloaded.outcomes(), nineAsked: requestsWith('alpha nine').length }),
    TURN_END,
  )
  check(
    'and that session is told its extensions were not reloaded and why',
    unloaded.notices().some(text => text.startsWith('Extensions were not reloaded in this session') && text.includes('Bundled extension file changed')),
    JSON.stringify(unloaded.notices()),
    'reloadSessionExtensions in src/daemon/runner/mcpArms.ts reads the servers and tools it had inside the try that tells the kept sentence, so a set that cannot be computed is told on every arm',
  )
  switchGamma(false)
  rmSync(holdFile, { force: true })
  const dialling = hostRunner(gamma, { MERCURY_EXTENSIONS_BUNDLED_FIXTURE: bundledFixture })
  await dialling.started()
  dialling.prompt('gamma six')
  await until(() => requestsWith('gamma six').length > 0, 60_000)
  writeFileSync(holdFile, '')
  switchGamma(true)
  dialling.notify('extensions/changed')
  await until(() => dialling.outcomes() >= 1, 60_000)
  await sleep(500)
  dialling.prompt('gamma seven')
  await sleep(700)
  const escapedAt = Date.now()
  dialling.request('turn/interrupt', {})
  const escaped = await until(() => dialling.outcomes() >= 2, 5_000)
  const escapedIn = Date.now() - escapedAt
  rmSync(holdFile, { force: true })
  await sleep(1_500)
  dialling.end()
  check(
    "Escape on the prompt that follows a turn whose end took a reload still dialling an extension's server ends that prompt at once, and nothing is sent",
    escaped && escapedIn <= 2_000 && requestsWith('gamma seven').length === 0,
    JSON.stringify({ escaped, escapedIn, sevenAsked: requestsWith('gamma seven').length }),
    TURN_END,
  )

  section('§7 a session whose extension set failed at its boot takes the extension servers at the first reload that computes the set')
  rmSync(holdFile, { force: true })
  writeFileSync(gammaSwitch, JSON.stringify({ extensions: { enabled: { 'dialslow@mercury': true, 'paraphrase@mercury': true } } }))
  if (payload !== undefined) writeFileSync(payload, `${original}\nchanged before the session started\n`)
  const recovered = hostRunner(gamma, { MERCURY_EXTENSIONS_BUNDLED_FIXTURE: bundledFixture })
  await recovered.started()
  recovered.prompt('gamma eight')
  await until(() => recovered.outcomes() >= 1 || recovered.exited(), 60_000)
  if (payload !== undefined) writeFileSync(payload, original)
  recovered.notify('extensions/changed')
  await sleep(3_000)
  recovered.prompt('gamma nine')
  await until(() => requestsWith('gamma nine').length > 0 || recovered.exited(), 60_000)
  recovered.end()
  switchGamma(false)
  check(
    "put right, the set computes at the next reload, which dials the extension's server: the next request offers its tools",
    payload !== undefined && offersHeld(requestsWith('gamma nine')[0]),
    toolNames('gamma nine'),
    'with no set published, reloadSessionExtensions in src/daemon/runner/mcpArms.ts takes the servers it had as none, as reloadExtensions does for language servers; reading them computes and publishes the new set, and the dial then finds nothing new',
  )

  section("§8 off means off: a crewmate that holds an extension server's tool from before the switch-off is refused at its next call, and nothing is started")
  const OFF_MEANS_OFF = "a call to a tool of an extension server that left the active set is refused at the tool's input check, and nothing connects to that server again (validateInput of buildMcpTool, and ensureConnectedClient, in src/integrations/mcp/client.ts)"
  const crewRequests = (): number => fixture.messageRequests().filter(row => JSON.stringify(row.body).includes(saidBlock(HELD_PROMPT))).length
  const spawned = (): number => (existsSync(spawnLog) ? readFileSync(spawnLog, 'utf8').split('\n').filter(Boolean).length : 0)
  const resultOf = (id: string): { is_error?: boolean; content?: unknown } | undefined => {
    for (const row of fixture.messageRequests()) {
      for (const message of (row.body as { messages?: Array<{ content?: unknown }> }).messages ?? []) {
        if (!Array.isArray(message.content)) continue
        const block = (message.content as Array<{ type?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }>).find(part => part.type === 'tool_result' && part.tool_use_id === id)
        if (block !== undefined) return block
      }
    }
    return undefined
  }
  rmSync(holdFile, { force: true })
  switchGamma(true)
  const holding = hostRunner(gamma, { MERCURY_EXTENSIONS_BUNDLED_FIXTURE: bundledFixture }, ['--mode', 'sovereign'])
  await holding.started()
  holding.prompt('gamma ten')
  const sleeping = await until(() => crewRequests() >= 2, 90_000)
  const spawnedBefore = spawned()
  switchGamma(false)
  holding.notify('extensions/changed')
  await until(() => crewRequests() >= 4, 60_000)
  const secondCall = resultOf('tu-held-ping-2')
  const spawnedAfter = spawned()
  holding.end()
  const refusal = JSON.stringify(secondCall?.content ?? '')
  check(
    "a crewmate's call to a server tool it holds from before the extension was switched off is refused, in words that name the extension and /extensions",
    sleeping && resultOf('tu-held-ping-1') !== undefined && secondCall?.is_error === true && refusal.includes('dialslow') && refusal.includes('/extensions'),
    JSON.stringify({ sleeping, crewRequests: crewRequests(), firstCall: resultOf('tu-held-ping-1'), secondCall }),
    OFF_MEANS_OFF,
  )
  check('…and no server is started for it', sleeping && spawnedAfter === spawnedBefore, JSON.stringify({ spawnedBefore, spawnedAfter }), OFF_MEANS_OFF)
} finally {
  for (const runner of hostedRunners) runner.end()
  await daemonControlRpc({ op: 'shutdown', reapWorkers: true } as never, { timeoutMs: 8_000 }).catch(() => undefined)
  await sleep(500)
  daemon.kill('SIGTERM')
  await fixture.close()
}

const inProcessPorts = (told: string[]) => ({
  enqueueRow: (row: { text?: string }) => told.push(row.text ?? ''),
  liveScope: () => ({ session_id: 'in-process' }),
  live: { activeCommands: [] },
  serializeMcpChange: (change: () => Promise<unknown>) => change(),
  setAppState: () => undefined,
  getAppState: () => ({ mcp: { clients: [] } }),
  elicitationRegistered: new Set<string>(),
  permittedMcpConfig: async () => undefined,
  applyReconnectedClient: async () => undefined,
  registerPerTurnHandlers: () => undefined,
  resolveServerConfigFromAllSources: () => undefined,
})

section('§9 a reload that changed nothing but the order of the extensions clears no roster latch and restarts no language server (in process)')
{
  const reorder = join(scratch, 'reorder')
  for (const name of ['zebra', 'aardvark']) {
    mkdirSync(join(reorder, name), { recursive: true })
    writeFileSync(join(reorder, name, '.bundled-defaults.json'), JSON.stringify({ defaultOn: false }))
    writeFileSync(
      join(reorder, name, 'mercury-extension.json'),
      JSON.stringify({
        name,
        version: '1.0.0',
        description: `${name}: a server and a language server, for the reorder rows`,
        contributes: {
          servers: { s: { type: 'stdio', command: process.execPath, args: ['--version'] } },
          language: { l: { command: process.execPath, args: ['--version'], extensionToLanguage: { [`.${name}`]: name } } },
        },
      }),
    )
  }
  process.env.MERCURY_EXTENSIONS_BUNDLED_FIXTURE = reorder
  const { enableConfigs } = await import(join(REPO, 'src/platform/config/globalConfig.ts'))
  enableConfigs()
  const { setSwitch } = await import(join(REPO, 'src/integrations/extensions/install.ts'))
  const { reloadSessionExtensions } = (await import(join(REPO, 'src/daemon/runner/mcpArms.ts'))) as { reloadSessionExtensions: (ports: never) => Promise<void> }
  const { planToolPayload, toolRosterLatchFor } = await import(join(REPO, 'src/models/roads/toolEconomy.ts'))
  const { processMainOwner } = await import(join(REPO, 'src/engine/run-owner/resolveOwner.ts'))
  const { getEmptyToolPermissionContext } = await import(join(REPO, 'src/tools/kit/tool.ts'))
  const languageServers = await import(join(REPO, 'src/integrations/lsp/serverManagerLifecycle.ts'))
  const told: string[] = []
  const ports = inProcessPorts(told)
  const owner = String(processMainOwner())
  const model = 'claude-opus-4-8'
  const latched = (): boolean => toolRosterLatchFor(owner, [], model) !== undefined
  setSwitch('zebra@mercury', true)
  await reloadSessionExtensions(ports as never)
  setSwitch('aardvark@mercury', true)
  await reloadSessionExtensions(ports as never)
  await planToolPayload({ model, tools: [], messages: [], getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], source: 'prove', latchKey: owner })
  languageServers.initializeLspServerManager()
  await languageServers.waitForInitialization()
  const manager = languageServers.getLspServerManager()
  const latchedBefore = latched()
  await reloadSessionExtensions(ports as never)
  check(
    'after aardvark is switched on, sorting it after zebra in that set and before it from then on, the next reload leaves the roster latch standing',
    latchedBefore && latched(),
    JSON.stringify({ latchedBefore, latchedAfter: latched(), told }),
    'reloadSessionExtensions in src/daemon/runner/mcpArms.ts compares the base tools and the extension servers before and after as sets (sameMembers in src/platform/primitives/array.ts)',
  )
  check(
    'and leaves the language servers running',
    manager !== undefined && languageServers.getLspServerManager() === manager,
    manager === undefined ? 'the language server manager did not start' : 'the manager was started again',
    'reloadExtensions in src/integrations/extensions/reload.ts compares the extension language servers before and after as sets (languageServerEntries and sameMembers)',
  )
  setSwitch('aardvark@mercury', false)
  await reloadSessionExtensions(ports as never)
  check(
    'a reload that switches one of them off still clears the latch and restarts the language servers',
    !latched() && languageServers.getLspServerManager() !== manager,
    JSON.stringify({ latched: latched(), sameManager: languageServers.getLspServerManager() === manager }),
    'a reload whose servers or language servers changed must still clear the latches (declareRosterChange in reloadSessionExtensions, src/daemon/runner/mcpArms.ts) and restart them (reinitializeLspServerManager in reloadExtensions, src/integrations/extensions/reload.ts)',
  )
  await languageServers.shutdownLspServerManager()
  delete process.env.MERCURY_EXTENSIONS_BUNDLED_FIXTURE
}

section('§10 a reload that fails after the set is published says what is true of it (in process, a loader made to throw once)')
{
  const hooksPath = join(REPO, 'src/integrations/extensions/load/hooks.ts')
  const realHooks = (await import(hooksPath)) as { loadExtensionHooks: () => unknown }
  const realLoad = realHooks.loadExtensionHooks
  let throwOnce = false
  let loaderCalls = 0
  mock.module(hooksPath, () => ({
    ...realHooks,
    loadExtensionHooks: () => {
      loaderCalls++
      if (!throwOnce) return realLoad()
      throwOnce = false
      throw new Error('a hook loader failed')
    },
  }))
  const { reloadSessionExtensions } = (await import(join(REPO, 'src/daemon/runner/mcpArms.ts'))) as { reloadSessionExtensions: (ports: never) => Promise<void> }
  const told: string[] = []
  const ports = inProcessPorts(told)
  throwOnce = true
  await reloadSessionExtensions(ports as never)
  check(
    'the session is told the set changed and what stopped, not that it kept the extensions it had',
    told.some(text => text.startsWith('Extensions were reloaded in this session, but')) && !told.some(text => text.includes('It keeps the extensions it had')),
    JSON.stringify(told),
    'only the computing of the set sits inside the catch that says the session kept what it had (reloadSessionExtensions in src/daemon/runner/mcpArms.ts)',
  )
  const FREED = 'reloadExtensions in src/integrations/extensions/reload.ts frees its in-flight promise with .finally on that promise, after it is stored; a reset inside the body runs before the store when the body throws before its first await, and the rejection then answers every later reload'
  const callsAfterThrow = loaderCalls
  await reloadSessionExtensions(ports as never)
  const partWay = told.filter(text => text.includes('loading stopped part way')).length
  check(
    'the next reload runs its loaders again and applies, and the session is not told a second time that loading stopped part way',
    loaderCalls > callsAfterThrow && partWay === 1,
    JSON.stringify({ loaderCalls, callsAfterThrow, told }),
    FREED,
  )
  const { reloadExtensions } = (await import(join(REPO, 'src/integrations/extensions/reload.ts'))) as { reloadExtensions: (options: { cwd?: string }) => Promise<unknown> }
  const { setSwitch } = await import(join(REPO, 'src/integrations/extensions/install.ts'))
  const { getActiveSet } = (await import(join(REPO, 'src/integrations/extensions/active.ts'))) as { getActiveSet: () => { active: Array<{ entry: { id: string }; root: string }> } }
  const outcome = (run: Promise<unknown>): Promise<string> => run.then(() => 'applied', (error: unknown) => (error instanceof Error ? error.message : String(error)))
  setSwitch('paraphrase@mercury', true)
  const switchedOn = await outcome(reloadExtensions({ cwd: process.cwd() }))
  const root = getActiveSet().active.find(ext => ext.entry.id === 'paraphrase@mercury')?.root
  const skill = root === undefined ? undefined : join(root, 'skills', 'paraphrase', 'SKILL.md')
  const body = skill === undefined ? '' : readFileSync(skill, 'utf8')
  if (skill !== undefined) writeFileSync(skill, `${body}\nchanged on disk\n`)
  const refused = await outcome(reloadExtensions({ cwd: process.cwd() }))
  if (skill !== undefined) writeFileSync(skill, body)
  const restored = await outcome(reloadExtensions({ cwd: process.cwd() }))
  check(
    "on the screen's road, a reload refused because a bundled file changed on disk applies again once the file is put back",
    switchedOn === 'applied' && refused.startsWith('Bundled extension file changed') && restored === 'applied',
    JSON.stringify({ switchedOn, skill, refused, restored }),
    FREED,
  )
}
console.log(`\n${failures === 0 ? 'OK' : 'FAIL'} prove-extensions-reach-runners: ${failures} failure(s)`)
if (failures === 0) rmSync(scratch, { recursive: true, force: true })
else console.log(`world kept for reading: ${scratch}`)
process.exit(failures === 0 ? 0 : 1)
