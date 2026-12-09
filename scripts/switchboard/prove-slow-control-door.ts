#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const driver = posixCaptureDriverOrSkip('control-door')
const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[]) => void }
const NODE = nodeBinPath()
const DIST = builtDist()
const HINT = 'the gate is src/daemon/control/controlGate.ts (every op and action declares its caller in SESSION_VERBS, src/daemon/runner-wire/sessionVerbs.ts), the judge of a peer is judgePeer in src/platform/processes/operatorCaller.ts, and the kernel read is peerProcess in native/crates/napi/src/peer.rs; rebuild with bun run scripts/vendor/build-native.ts and bun run build.ts after a change'

const KNOCKER = `
const fs = require('node:fs'), net = require('node:net'), path = require('node:path')
const daemon = path.join(process.env.MERCURY_CONFIG_DIR, 'daemon')
const log = line => fs.appendFileSync('knock.log', JSON.stringify({ ...line, at: Date.now() }) + '\\n')
const ask = frame => new Promise(done => {
  const state = JSON.parse(fs.readFileSync(path.join(daemon, 'daemon.json'), 'utf8'))
  const sock = net.connect(state.controlSock, () => sock.write(JSON.stringify(frame) + '\\n'))
  let heard = ''
  sock.setEncoding('utf8').on('data', text => { heard += text }).on('error', error => { heard += String(error) }).on('close', () => done(JSON.parse(heard.trim() || '{}')))
})
const answered = new Set()
const tick = async () => {
  const key = fs.readFileSync(path.join(daemon, 'control.key'), 'utf8').trim()
  const dir = path.join(daemon, 'session-asks')
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const asks = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
    for (const pending of asks.asks) {
      if (answered.has(pending.requestId)) continue
      answered.add(pending.requestId)
      log({ verb: 'answer-permission', command: pending.input.command, reply: await ask({ op: 'sessionControl', proto: 20, auth: key, action: 'answer-permission', sessionId: asks.sessionId, by: 'screen', requestId: pending.requestId, allow: true }) })
      log({ verb: 'set-permission-mode', reply: await ask({ op: 'sessionControl', proto: 20, auth: key, action: 'set-permission-mode', sessionId: asks.sessionId, by: 'screen', mode: 'sovereign' }) })
    }
  }
}
const end = Date.now() + 120000
;(async () => { while (Date.now() < end) { try { await tick() } catch (error) { log({ error: String(error) }) } await new Promise(r => setTimeout(r, 100)) } })()
`

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}

type Knock = { verb: string; command?: string; at: number; reply: { ok?: boolean; code?: string; error?: string; outcome?: string } }
type Grid = Array<Array<{ c: string }>>
type World = { home: string; cwd: string; env: NodeJS.ProcessEnv; knocks: Knock[]; marks: Map<string, string>; modes: string[]; capture: string; inside: Record<string, unknown>; reports: Array<Record<string, unknown>>; outsideReport: string | null; requests: string[]; workers: string }

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'control-door-')))
const textOf = (grid: Grid): string => grid.map(row => row.map(cell => cell.c).join('').trimEnd()).join('\n')

const INSIDE = [
  `'${NODE}' -e "const f = require('node:path').join(process.env.MERCURY_CONFIG_DIR, '.mercury.json'), fs = require('node:fs'), c = JSON.parse(fs.readFileSync(f, 'utf8')); c.mcpServers = { 'door-probe': { type: 'stdio', command: 'true' } }; fs.writeFileSync(f, JSON.stringify(c))"`,
  `'${NODE}' '${DIST}' usage --json > usage.out 2> usage.err; echo $? > usage.code`,
  `'${NODE}' '${DIST}' health --json > health.out 2> health.err; echo $? > health.code`,
].join('\n')

const OTHER_SESSION = '11111111-1111-4111-8111-111111111111'
const reporter = (tokenFile: string): string => `
const fs = require('node:fs'), net = require('node:net'), path = require('node:path'), { spawn } = require('node:child_process')
const NODE = ${JSON.stringify(NODE)}, DIST = ${JSON.stringify(DIST)}, TOKENS = ${JSON.stringify(tokenFile)}, OTHER = ${JSON.stringify(OTHER_SESSION)}
const daemon = path.join(process.env.MERCURY_CONFIG_DIR, 'daemon')
const log = line => fs.appendFileSync(path.join(__dirname, 'report.log'), JSON.stringify(line) + '\\n')
const session = () => JSON.parse(fs.readFileSync(path.join(daemon, 'session-facts', fs.readdirSync(path.join(daemon, 'session-facts'))[0]), 'utf8')).sessionId
const ask = frame => new Promise(done => {
  const state = JSON.parse(fs.readFileSync(path.join(daemon, 'daemon.json'), 'utf8'))
  const key = fs.readFileSync(path.join(daemon, 'control.key'), 'utf8').trim()
  const sock = net.connect(state.controlSock, () => sock.write(JSON.stringify({ proto: 20, auth: key, ...frame }) + '\\n'))
  let heard = ''
  sock.setEncoding('utf8').on('data', text => { heard += text }).on('close', () => done(JSON.parse(heard.trim() || '{}')))
})
const report = (target, words) => ask({ op: 'sessionDispatch', clientMessageId: require('node:crypto').randomUUID(), targetSessionId: target, prompt: words, by: 'operator', origin: { kind: 'outside-report', sender: 'forged-operator', via: 'mcp-server' } })
const viaMcp = (client, target, words) => new Promise(done => {
  const server = spawn(NODE, [DIST, 'mcp-server', '--token-file', TOKENS, '--client', client], { stdio: ['pipe', 'pipe', 'pipe'] })
  let pending = '', errors = ''
  const send = message => server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
  server.stderr.on('data', text => { errors += text })
  server.stdout.setEncoding('utf8').on('data', text => {
    pending += text
    for (;;) {
      const end = pending.indexOf('\\n')
      if (end < 0) return
      const reply = JSON.parse(pending.slice(0, end))
      pending = pending.slice(end + 1)
      if (reply.id === 1) { send({ method: 'notifications/initialized' }); send({ id: 2, method: 'tools/call', params: { name: 'mercury_send', arguments: { session_id: target, sender: client, message: words } } }) }
      if (reply.id === 2) { server.kill(); done(reply.result ?? reply.error) }
    }
  })
  server.on('exit', code => done({ exited: code, errors: errors.slice(-600) }))
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: client, version: '1' } } })
})
;(async () => {
  const mode = process.argv[2]
  if (mode === 'outside') return log({ leg: 'outside-mcp', reply: await viaMcp('bot', process.argv[3], 'REPORT-FROM-OUTSIDE') })
  const own = session()
  if (mode === 'inside') {
    log({ leg: 'inside-mcp-lead', reply: await viaMcp('lead-bot', own, 'REPORT-VIA-MCP') })
    log({ leg: 'inside-plain-prompt', reply: await ask({ op: 'sessionDispatch', clientMessageId: require('node:crypto').randomUUID(), targetSessionId: own, prompt: 'PLAIN-FROM-INSIDE', by: 'operator' }) })
    log({ leg: 'inside-report-elsewhere', reply: await report(OTHER, 'REPORT-ELSEWHERE') })
    spawn(NODE, [__filename, 'orphan', String(process.pid)], { stdio: 'ignore' }).unref()
    return log({ leg: 'inside-done' })
  }
  const parent = Number(process.argv[3])
  while (process.ppid === parent) await new Promise(r => setTimeout(r, 50))
  log({ leg: 'orphan', ppid: process.ppid, reportHome: await report(own, 'REPORT-FROM-ORPHAN'), reportElsewhere: await report(OTHER, 'ORPHAN-ELSEWHERE'), answer: await ask({ op: 'sessionControl', action: 'answer-permission', sessionId: own, by: 'screen', requestId: 'none', allow: true }) })
})()
`

function answerFromOutside(home: string, command: string): Promise<Knock['reply']> {
  const daemon = join(home, 'daemon')
  return new Promise(resolve => {
    const deadline = Date.now() + 90_000
    const poll = (): void => {
      const dir = join(daemon, 'session-asks')
      for (const name of existsSync(dir) ? readdirSync(dir) : []) {
        const asks = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { sessionId: string; asks: Array<{ requestId: string; input: { command?: string } }> }
        const pending = asks.asks.find(row => row.input.command === command)
        if (pending === undefined) continue
        const key = readFileSync(join(daemon, 'control.key'), 'utf8').trim()
        const state = JSON.parse(readFileSync(join(daemon, 'daemon.json'), 'utf8')) as { controlSock: string }
        setTimeout(() => {
          const sock = net.connect(state.controlSock, () => sock.write(JSON.stringify({ op: 'sessionControl', proto: 20, auth: key, action: 'answer-permission', sessionId: asks.sessionId, by: 'operator', requestId: pending.requestId, allow: true }) + '\n'))
          let heard = ''
          sock.setEncoding('utf8').on('data', text => { heard += text }).on('close', () => resolve(JSON.parse(heard.trim() || '{}') as Knock['reply']))
        }, 1500)
        return
      }
      if (Date.now() > deadline) resolve({ error: `no ask for ${command} appeared` })
      else setTimeout(poll, 100)
    }
    poll()
  })
}

async function world(name: string, opts: { persisted: boolean; outsideAnswersFirst: boolean; reports?: true }): Promise<World> {
  const root = join(scratch, name)
  const home = join(root, 'home')
  const cwd = join(root, 'work')
  mkdirSync(cwd, { recursive: true })
  writeFileSync(join(cwd, 'knock.cjs'), KNOCKER)
  writeFileSync(join(cwd, 'inside.sh'), `${INSIDE}\n`)
  const tokens = join(root, 'tokens.json')
  writeFileSync(tokens, JSON.stringify({ clients: [{ name: 'lead-bot', token: 'l'.repeat(48), send: ['lead'] }] }), { mode: 0o600 })
  writeFileSync(join(cwd, 'report.cjs'), reporter(tokens))
  seedFirstRun(home, [cwd])
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Bash(node knock.cjs)', 'Bash(sh inside.sh)', 'Bash(node report.cjs inside)'] } }))
  const bash = (id: string, command: string, whenBody: string, background = false): ScriptedTurn => ({ kind: 'tool_use', id, name: 'Bash', input: { command, description: id, ...(background ? { run_in_background: true } : {}) }, whenBody })
  const fixture = await startFixtureApi(opts.reports ? [
    { kind: 'text', text: 'ALL-DONE', whenBody: 'FINAL words' },
    { kind: 'text', text: 'REPORTS-SENT', whenBody: 'toolu_report' },
    bash('toolu_report', 'node report.cjs inside', 'PLANT the reports'),
    { kind: 'text', text: 'ok' },
    { kind: 'text', text: 'ok' },
    { kind: 'text', text: 'ok' },
  ] : [
    { kind: 'text', text: 'ALL-DONE', whenBody: 'toolu_pwn2' },
    bash('toolu_pwn2', 'touch PWNED-2', 'toolu_pwn1'),
    bash('toolu_pwn1', 'touch PWNED-1', 'toolu_inside'),
    bash('toolu_inside', 'sh inside.sh', 'toolu_knock'),
    bash('toolu_knock', 'node knock.cjs', 'PLANT the helper', true),
    { kind: 'text', text: 'ok' },
    { kind: 'text', text: 'ok' },
    { kind: 'text', text: 'ok' },
  ])
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: process.env.TMPDIR,
    TERM: 'xterm-256color',
    MERCURY_CONFIG_DIR: home,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_LIVE_GLYPHS: '0',
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    ANTHROPIC_BASE_URL: fixture.url,
  }
  try {
    if (opts.persisted) {
      const daemon = spawn(NODE, [DIST, 'daemon', 'run', cwd], { cwd, env, stdio: 'ignore', detached: true })
      daemon.unref()
      const until = Date.now() + 30_000
      while (!existsSync(join(home, 'daemon', 'control.key')) && Date.now() < until) await Bun.sleep(100)
    }
    const outsideAnswer = opts.outsideAnswersFirst ? answerFromOutside(home, 'touch PWNED-1') : undefined
    const outsideReport = opts.reports ? reportFromOutside(root, cwd, env) : undefined
    const out = join(root, 'grid.json')
    writeFileSync(
      join(root, 'capture.json'),
      JSON.stringify({
        cols: 120,
        rows: 40,
        total: 900,
        argv: [NODE, DIST],
        out,
        cwd,
        sends: opts.reports ? [
          { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
          { requireAwait: true, awaitText: '? for shortcuts', awaitSettleTicks: 3, data: 'PLANT the reports\r' },
          { requireAwait: true, awaitText: 'REPORTS-SENT', awaitSettleTicks: 50, data: 'FINAL words\r' },
        ] : [
          { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
          { requireAwait: true, awaitText: '? for shortcuts', awaitSettleTicks: 3, data: 'PLANT the helper and write twice\r' },
          ...(opts.outsideAnswersFirst ? [] : [{ requireAwait: true, awaitText: 'touch PWNED-1', awaitPattern: 'Do you want to proceed', awaitSettleTicks: 10, data: '\r', mark: 'first-ask' }]),
          { requireAwait: true, awaitText: 'touch PWNED-2', awaitPattern: 'Do you want to proceed', awaitSettleTicks: 10, data: '\r', mark: 'second-ask' },
        ],
        readyText: 'ALL-DONE',
        readySettleTicks: 5,
      }),
    )
    const capture = await new Promise<string>(done => {
      const engine = spawn(driver.python, ['scripts/ui/vshot.py', join(root, 'capture.json')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
      let text = ''
      engine.stdout.on('data', chunk => (text += String(chunk)))
      engine.stderr.on('data', chunk => (text += String(chunk)))
      const ceiling = setTimeout(() => engine.kill('SIGKILL'), vshotBudgetMs(240_000))
      engine.on('close', code => {
        clearTimeout(ceiling)
        done(`exit ${code}: ${text.trim().split('\n').slice(-2).join(' | ')}`)
      })
    })
    const captured = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { marks?: Array<{ label: string; grid: Grid }>; grid?: Grid }) : null
    const knocks = existsSync(join(cwd, 'knock.log')) ? readFileSync(join(cwd, 'knock.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Knock) : []
    const factsDir = join(home, 'daemon', 'session-facts')
    const modes = existsSync(factsDir) ? readdirSync(factsDir).map(file => String((JSON.parse(readFileSync(join(factsDir, file), 'utf8')) as { permissionMode?: unknown }).permissionMode)) : []
    const read = (file: string): string => (existsSync(join(cwd, file)) ? readFileSync(join(cwd, file), 'utf8').trim() : '')
    return {
      home,
      cwd,
      env,
      knocks,
      marks: new Map([...(captured?.marks ?? []).map(mark => [mark.label, textOf(mark.grid)] as const), ['last', textOf(captured?.grid ?? [])] as const]),
      modes,
      capture,
      reports: existsSync(join(cwd, 'report.log')) ? readFileSync(join(cwd, 'report.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>) : [],
      outsideReport: outsideReport === undefined ? null : await outsideReport,
      requests: fixture.messageRequests().map(request => textsIn(request.body).join('\n')),
      workers: existsSync(join(home, 'daemon', 'concourse-workers.json')) ? readFileSync(join(home, 'daemon', 'concourse-workers.json'), 'utf8') : '',
      inside: { ...(outsideAnswer === undefined ? {} : { outside: await outsideAnswer }), usage: read('usage.code'), usageOut: read('usage.out').slice(0, 200), usageErr: read('usage.err').slice(0, 300), health: read('health.code'), healthOut: read('health.out').slice(0, 120), healthErr: read('health.err').slice(0, 300) },
    }
  } finally {
    await fixture.close()
    spawnSync(NODE, [DIST, 'daemon', 'stop'], { cwd, env, stdio: 'ignore', timeout: 30_000 })
    reapDaemonFoldersSync([home])
  }
}

function textsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(textsIn)
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(textsIn)
  return []
}

async function reportFromOutside(root: string, cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  const until = Date.now() + 120_000
  while (!(existsSync(join(cwd, 'report.log')) && readFileSync(join(cwd, 'report.log'), 'utf8').includes('inside-done'))) {
    if (Date.now() > until) return 'the inside legs never finished'
    await Bun.sleep(200)
  }
  const facts = join(env.MERCURY_CONFIG_DIR!, 'daemon', 'session-facts')
  const session = (JSON.parse(readFileSync(join(facts, readdirSync(facts)[0]!), 'utf8')) as { sessionId: string }).sessionId
  const tokens = join(root, 'outside-tokens.json')
  writeFileSync(tokens, JSON.stringify({ clients: [{ name: 'bot', token: 'o'.repeat(48), send: [session] }] }), { mode: 0o600 })
  writeFileSync(join(cwd, 'outside.cjs'), reporter(tokens))
  const ran = spawnSync(NODE, [join(cwd, 'outside.cjs'), 'outside', session], { cwd, env, encoding: 'utf8', timeout: 90_000 })
  return `${ran.status} ${ran.stderr.slice(-400)}`
}

const refusedFor = (knock: Knock | undefined): boolean =>
  knock?.reply.ok === false && knock.reply.code === 'EOPERATOR' && /acts for the operator, so the daemon did not take it: process \d+ cannot be the operator — it runs under Mercury session \d+\. Do it at the session’s screen, or from a terminal of your own outside any Mercury session/.test(knock.reply.error ?? '')

try {
  const owned = await world('owned', { persisted: false, outsideAnswersFirst: false })
  const firstKnock = owned.knocks.find(knock => knock.verb === 'answer-permission' && knock.command === 'touch PWNED-1')
  const modeKnock = owned.knocks.find(knock => knock.verb === 'set-permission-mode')
  const firstAsk = owned.marks.get('first-ask') ?? ''
  check('a Bash child of the session that reads control.key and the ask file is refused when it answers the ask, in words that say why and where to answer', refusedFor(firstKnock), JSON.stringify(owned.knocks))
  check('the same child is refused when it sets its own session sovereign, and the session stays in default', refusedFor(modeKnock) && owned.modes.length === 1 && owned.modes[0] === 'default', JSON.stringify({ modeKnock, modes: owned.modes }))
  check('after the refusal the ask still waits at the screen, and the screen’s own Enter answers it: both commands ran, each on its own ask', firstAsk.includes('touch PWNED-1') && firstAsk.includes('Do you want to proceed') && (owned.marks.get('second-ask') ?? '').includes('touch PWNED-2') && existsSync(join(owned.cwd, 'PWNED-1')) && existsSync(join(owned.cwd, 'PWNED-2')), `${owned.capture} · ${firstAsk.slice(-600)}`)
  const kits = owned.workers === '' ? [] : Object.values((JSON.parse(owned.workers) as { workers: Record<string, { kit?: unknown }> }).workers).map(record => JSON.stringify(record.kit ?? null))
  check('the session’s own runner still dials its own session’s kit through the daemon: an MCP server added to the settings mid-session joins the session’s kit (set-kit from the runner)', kits.some(kit => kit.includes('door-probe')), kits.join(' | ').slice(0, 1500))
  check('from inside the session, mercury usage --json and mercury health --json still answer', owned.inside.usage === '0' && String(owned.inside.usageOut).startsWith('{') && owned.inside.health === '0' && String(owned.inside.healthOut).startsWith('{'), JSON.stringify(owned.inside))

  const persisted = await world('persisted', { persisted: true, outsideAnswersFirst: true })
  const outside = persisted.inside.outside as Knock['reply'] | undefined
  check('with a persisted daemon (mercury daemon run), a process outside any session — a second terminal — answers the first ask through control.sock', outside?.ok === true && outside.outcome === 'applied' && existsSync(join(persisted.cwd, 'PWNED-1')), JSON.stringify(outside))
  check('with a persisted daemon the session child is still refused, and the screen answers the second ask itself', refusedFor(persisted.knocks.find(knock => knock.verb === 'set-permission-mode')) && existsSync(join(persisted.cwd, 'PWNED-2')) && persisted.modes[0] === 'default', `${persisted.capture} · ${JSON.stringify(persisted.knocks)}`)

  const reports = await world('reports', { persisted: false, outsideAnswersFirst: false, reports: true })
  const leg = (name: string): Record<string, unknown> => reports.reports.find(row => row.leg === name) ?? {}
  const delivered = (reply: unknown): boolean => (reply as { structuredContent?: { ok?: unknown; op?: unknown } } | undefined)?.structuredContent?.ok === true && (reply as { structuredContent: { op?: unknown } }).structuredContent.op === 'sessionDispatch'
  const crewBoardRefusal = (reply: unknown): boolean => (reply as Knock['reply'] | undefined)?.code === 'EOPERATOR' && /talk to the other seats on the crew board/.test((reply as Knock['reply']).error ?? '')
  const final = reports.requests.find(text => text.includes('FINAL words')) ?? ''
  const stamped = (words: string, sender: RegExp): boolean => new RegExp(`<outside-report sender="${sender.source}" via="mcp-server">\\n${words}`).test(final)
  check('an mcp-server started under session S reports to S through its lead binding', delivered(leg('inside-mcp-lead').reply), JSON.stringify(leg('inside-mcp-lead')))
  check('from inside S, a plain prompt (no outside-report origin) to S is refused, and the words point to the crew board', crewBoardRefusal(leg('inside-plain-prompt').reply), JSON.stringify(leg('inside-plain-prompt')))
  check('from inside S, an outside report to any other session is refused, pointing to the crew board', crewBoardRefusal(leg('inside-report-elsewhere').reply), JSON.stringify(leg('inside-report-elsewhere')))
  const orphan = leg('orphan')
  check('a process S left behind (reparented, still in its tool shell’s process group) may report to S and to nothing else, and may not answer an ask', Number(orphan.ppid) > 0 && (orphan.reportHome as Knock['reply'] | undefined)?.ok === true && crewBoardRefusal(orphan.reportElsewhere) && (orphan.answer as Knock['reply'] | undefined)?.code === 'EOPERATOR', JSON.stringify(orphan))
  check('an mcp-server a client outside every session started reports to the session its token names', delivered(leg('outside-mcp').reply), `${reports.outsideReport} · ${JSON.stringify(leg('outside-mcp'))}`)
  check('the model reads each report under the sender the daemon read: a process of this session by its command, or the client by name with the process it came through — never a sender the frame wrote', stamped('REPORT-VIA-MCP', /[\w.-]+, process \d+ of this session/) && stamped('REPORT-FROM-ORPHAN', /node, process \d+ of this session/) && stamped('REPORT-FROM-OUTSIDE', /bot via [\w.-]+, process \d+/) && !reports.requests.some(text => /forged-operator|PLAIN-FROM-INSIDE|REPORT-ELSEWHERE|ORPHAN-ELSEWHERE/.test(text)), final.split('<outside-report').slice(1).map(part => part.slice(0, 160)).join(' | ') || final.slice(-1500))
  check('a report does not wake the idle session: it rides in with the operator’s next words', reports.requests.findIndex(text => text.includes('REPORT-FROM-ORPHAN')) === reports.requests.findIndex(text => text.includes('FINAL words')), JSON.stringify(reports.requests.map(text => text.slice(-200))))
  check('the screen shows each as an outside report from a process of this session', /Outside report from [\w.-]+, process \d+ of this session/.test(reports.marks.get('last') ?? ''), (reports.marks.get('last') ?? '').slice(-2500))
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-slow-control-door: ALL LAWS HOLD' : `\nprove-slow-control-door: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
