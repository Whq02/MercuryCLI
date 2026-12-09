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
const HINT = 'the gate is src/daemon/control/controlGate.ts (every op and action declares its caller in SESSION_VERBS, src/daemon/runner-wire/sessionVerbs.ts), the judge of a peer is peerInsideMercury in src/platform/processes/operatorCaller.ts, and the kernel read is peerProcess in native/crates/napi/src/peer.rs; rebuild with bun run scripts/vendor/build-native.ts and bun run build.ts after a change'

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
type World = { home: string; cwd: string; env: NodeJS.ProcessEnv; knocks: Knock[]; marks: Map<string, string>; modes: string[]; capture: string; inside: Record<string, unknown> }

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'control-door-')))
const textOf = (grid: Grid): string => grid.map(row => row.map(cell => cell.c).join('').trimEnd()).join('\n')

const INSIDE = [
  `'${NODE}' '${DIST}' usage --json > usage.out 2> usage.err; echo $? > usage.code`,
  `'${NODE}' '${DIST}' health --json > health.out 2> health.err; echo $? > health.code`,
].join('\n')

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

async function world(name: string, opts: { persisted: boolean; outsideAnswersFirst: boolean }): Promise<World> {
  const root = join(scratch, name)
  const home = join(root, 'home')
  const cwd = join(root, 'work')
  mkdirSync(cwd, { recursive: true })
  writeFileSync(join(cwd, 'knock.cjs'), KNOCKER)
  writeFileSync(join(cwd, 'inside.sh'), `${INSIDE}\n`)
  seedFirstRun(home, [cwd])
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Bash(node knock.cjs)', 'Bash(sh inside.sh)'] } }))
  const bash = (id: string, command: string, whenBody: string, background = false): ScriptedTurn => ({ kind: 'tool_use', id, name: 'Bash', input: { command, description: id, ...(background ? { run_in_background: true } : {}) }, whenBody })
  const fixture = await startFixtureApi([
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
        sends: [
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
    const captured = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { marks?: Array<{ label: string; grid: Grid }> }) : null
    const knocks = existsSync(join(cwd, 'knock.log')) ? readFileSync(join(cwd, 'knock.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Knock) : []
    const factsDir = join(home, 'daemon', 'session-facts')
    const modes = existsSync(factsDir) ? readdirSync(factsDir).map(file => String((JSON.parse(readFileSync(join(factsDir, file), 'utf8')) as { permissionMode?: unknown }).permissionMode)) : []
    const read = (file: string): string => (existsSync(join(cwd, file)) ? readFileSync(join(cwd, file), 'utf8').trim() : '')
    return {
      home,
      cwd,
      env,
      knocks,
      marks: new Map((captured?.marks ?? []).map(mark => [mark.label, textOf(mark.grid)])),
      modes,
      capture,
      inside: { ...(outsideAnswer === undefined ? {} : { outside: await outsideAnswer }), usage: read('usage.code'), usageOut: read('usage.out').slice(0, 200), usageErr: read('usage.err').slice(0, 300), health: read('health.code'), healthOut: read('health.out').slice(0, 120), healthErr: read('health.err').slice(0, 300) },
    }
  } finally {
    await fixture.close()
    spawnSync(NODE, [DIST, 'daemon', 'stop'], { cwd, env, stdio: 'ignore', timeout: 30_000 })
    reapDaemonFoldersSync([home])
  }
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
  check('from inside the session, mercury usage --json and mercury health --json still answer', owned.inside.usage === '0' && String(owned.inside.usageOut).startsWith('{') && owned.inside.health === '0' && String(owned.inside.healthOut).startsWith('{'), JSON.stringify(owned.inside))

  const persisted = await world('persisted', { persisted: true, outsideAnswersFirst: true })
  const outside = persisted.inside.outside as Knock['reply'] | undefined
  check('with a persisted daemon (mercury daemon run), a process outside any session — a second terminal — answers the first ask through control.sock', outside?.ok === true && outside.outcome === 'applied' && existsSync(join(persisted.cwd, 'PWNED-1')), JSON.stringify(outside))
  check('with a persisted daemon the session child is still refused, and the screen answers the second ask itself', refusedFor(persisted.knocks.find(knock => knock.verb === 'set-permission-mode')) && existsSync(join(persisted.cwd, 'PWNED-2')) && persisted.modes[0] === 'default', `${persisted.capture} · ${JSON.stringify(persisted.knocks)}`)
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-slow-control-door: ALL LAWS HOLD' : `\nprove-slow-control-door: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
