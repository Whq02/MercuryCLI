#!/usr/bin/env bun
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { handoffTurn, startFixtureApi, TITLE_ASK_MARK } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { recordPty, type PtyRecord } from '../lib/ptyRecorder.ts'
import { posixCaptureDriverOrSkip } from '../lib/captureDriver.ts'
import { gridToPng } from '../ui/gridToPng.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const driver = posixCaptureDriverOrSkip('clear-model-notice')
const repo = resolve(import.meta.dir, '../..')
const option = (flag: string): string | undefined => { const at = process.argv.indexOf(flag); return at < 0 ? undefined : process.argv[at + 1] }
const bundle = resolve(option('--bundle') ?? join(repo, 'dist/mercury.mjs'))
const parent = process.env.MERCURY_CONFIG_DIR
assert(parent, 'set MERCURY_CONFIG_DIR to a scratch directory')
assert(!process.env.MERCURY_HOME || process.env.MERCURY_HOME !== join(homedir(), '.mercury'), 'MERCURY_HOME must not be the real home')
assert(existsSync(bundle), `build first: ${bundle}`)
const root = mkdtempSync(join(parent, 'clear-model-'))
const frames = option('--frames') ?? join(root, 'frames')
mkdirSync(frames, { recursive: true })
const gone = 'compat/nothing/none'
const CODE_MODE_ON = 'Code mode is on for this session.'
const CODE_MODE_OFF = 'Code mode is off for this session.'
const carryWhere = 'admit in src/daemon/concourse-workers/admit.ts gives the fresh chat the flag the vacated one stands on: its last code-mode row, and with no row the flag it was itself started with, read by codeModeChoiceOf in src/daemon/concourse-workers/admitModel.ts'
const CODE_MODE_FLAG_NEEDS = '--code-mode needs --mode flow or --sovereign: code mode runs in Flow or Sovereign mode, and this window starts in Default'
const CODE_MODE_NEEDS = 'Code mode runs in Flow or Sovereign mode, and this session is in Default. Change the mode (shift+tab), then type /codemode again.'
const note = `the model this chat ran on (${gone}) is no longer reachable — this fresh chat starts on the default model instead; /model picks another`
const normal = (text: string): string => text.split('\n').map(line => {
  const first = line.indexOf('│'), last = line.lastIndexOf('│')
  return first >= 0 && last > first ? line.slice(first + 1, last) : line
}).join(' ').replace(/\s+/g, ' ').trim()
const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
async function until(read: () => boolean, ms = 45_000): Promise<boolean> {
  const deadline = Date.now() + ms
  do { if (read()) return true; await wait(200) } while (Date.now() < deadline)
  return false
}
let failures = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ' — ' + detail : ''}`)
}
const json = (path: string): any => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null } }
const text = (path: string): string => { try { return readFileSync(path, 'utf8') } catch { return '' } }

async function road(name: 'keyless' | 'refused' | 'unchanged' | 'flagged' | 'handoff', fixtureUrl?: string): Promise<void> {
  const world = join(root, name), home = join(world, 'home'), work = join(world, 'work'), daemonDir = join(world, 'daemon')
  for (const path of [home, work, daemonDir]) mkdirSync(path, { recursive: true })
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (/^MERCURY_|_API_KEY$|TOKEN|^ANTHROPIC_|^CI$|^NODE_ENV$/.test(key)) delete env[key]
  Object.assign(env, {
    MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: '../daemon', MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_FULLSCREEN: '1', MERCURY_PARTY: '0', MERCURY_CACHE_CLOCK: '0',
    MERCURY_TERMINAL_TITLE: '0', MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', MERCURY_NPM_REGISTRY_BASE: 'http://127.0.0.1:9', BROWSER: '/usr/bin/true',
  })
  if (fixtureUrl) Object.assign(env, { ANTHROPIC_API_KEY: 'fixture-key-000', ANTHROPIC_BASE_URL: fixtureUrl, MERCURY_BOOT_PREFLIGHT: '0', MERCURY_AGY_PATH: 'none' })
  if (name === 'refused') Object.assign(env, { ANTHROPIC_API_KEY: 'fixture-key-000', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' })
  seedFirstRun(home, [work])
  const settings = join(home, 'settings.json')
  const provider = { nothing: { baseUrl: 'http://127.0.0.1:9' } }
  if (name !== 'handoff') writeFileSync(settings, JSON.stringify({ engine: { model: gone }, compatProvider: provider }))
  if (name === 'unchanged') {
    const flagged = recordPty({ argv: ['node', bundle, '--code-mode'], cwd: work, env, cols: 120, rows: 40, path: join(world, 'flag-pty.bin') })
    const code = await Promise.race([flagged.exited, wait(30_000).then(() => null)])
    const said = Buffer.concat(flagged.records.filter(r => r.direction === 'output').map(r => r.bytes)).toString()
    await flagged.close()
    check('unchanged: mercury --code-mode started in Default opens no window: it exits 2 and says in one line where code mode runs', code === 2 && said.includes(CODE_MODE_FLAG_NEEDS), `exit ${String(code)} · ${JSON.stringify(said.slice(0, 300))} — refuseCodeModeOutsideItsModes in src/boot/main/bootFlags.ts`)
  }
  const pty = recordPty({ argv: name === 'flagged' ? ['node', bundle, '--mode', 'flow', '--code-mode'] : ['node', bundle], cwd: work, env, cols: 120, rows: 40, path: join(world, 'pty.bin') })
  const workers = (): any[] => Object.values(json(join(daemonDir, 'concourse-workers.json'))?.workers ?? {})
  const facts = (sid: string): any => json(join(daemonDir, 'session-facts', `${sid}.json`))
  const raw = (): string => Buffer.concat(pty.records.filter(r => r.direction === 'output').map(r => r.bytes)).toString()
  function frame(label: string): string {
    const tee = join(frames, `${name}-${label}.tee`), grid = join(frames, `${name}-${label}.json`)
    const chunks = pty.records.filter(r => r.direction === 'output').map((r: PtyRecord, i: number) => {
      const h = Buffer.alloc(8); h.writeUInt32BE(i); h.writeUInt32BE(r.bytes.length, 4)
      return Buffer.concat([h, r.bytes])
    })
    writeFileSync(tee, Buffer.concat(chunks))
    const read = spawnSync(driver.kind === 'posix-pty' ? driver.python : 'python3', [join(repo, 'scripts/ui/replay-tee-grid.py'), tee, '120', '40', grid], { encoding: 'utf8' })
    assert.equal(read.status, 0, read.stderr)
    writeFileSync(join(frames, `${name}-${label}.txt`), read.stdout)
    return read.stdout
  }
  const transcriptOf = (sid: string): string => [...new Bun.Glob(`**/${sid}.jsonl`).scanSync({ cwd: join(home, 'projects'), absolute: true })].map(text).join('\n')
  const codeModeRows = (sid: string): unknown[] => transcriptOf(sid).split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.payload?.kind === 'session-meta' && row.payload?.metaKind === 'code-mode').map(row => row.payload?.fields?.on)
  const flagged = (record: any): boolean => record.runnerArgv?.includes('--code-mode') === true
  const seen = new Set<string>()
  async function cleared(label: string): Promise<any> {
    pty.send('/clear'); await wait(400); pty.send('\r')
    assert(await until(() => workers().some(r => !seen.has(r.sessionId) && r.bornBlankAt)), `no fresh chat after ${label}`)
    const fresh = workers().find(r => !seen.has(r.sessionId) && r.bornBlankAt)
    seen.add(fresh.sessionId)
    assert(await until(() => !!facts(fresh.sessionId)?.model), `${label}: the fresh runner's facts never appeared`)
    await wait(1500)
    return fresh
  }
  async function shell(sid: string, marker: string): Promise<void> {
    pty.send(`!printf ${marker}`); await wait(400); pty.send('\r')
    assert(await until(() => transcriptOf(sid).includes(marker), 30_000), `shell turn never persisted: ${frame('shell-failed')}`)
    await wait(1000)
  }
  let old: any
  try {
    assert(await until(() => normal(frame('boot-probe')).toLowerCase().includes('new session')), `boot menu missing: ${frame('boot-failed')}`)
    pty.send('\r')
    assert(await until(() => workers().length > 0), 'the old chat was never admitted')
    old = workers().find(r => r.endedAt === undefined)
    seen.add(old.sessionId)
    assert(await until(() => !!facts(old.sessionId)?.model), 'old runner facts never appeared')
    if (name === 'handoff') {
      await wait(550)
      pty.send('test starting'); await wait(245); pty.send('\r')
      assert(await until(() => normal(frame('original')).includes('ORIGINAL-READY')), 'the original session did not answer')
      await wait(550)
      pty.send('/handoff'); await wait(245); pty.send('\r')
      const successor = await until(() => workers().some(r => !seen.has(r.sessionId) && r.bornBlankAt), 20_000)
      const previous = (): any => workers().find(r => r.sessionId === old.sessionId && r.endedAt === undefined)
      check('the first note in a new folder starts the successor', successor, normal(frame('no-successor')).slice(-300))
      if (!successor) return
      check('the predecessor parks with the window still open', await until(() => previous()?.parkedAt !== undefined, 10_000))
      check('the new session received the saved note', await until(() => normal(frame('successor')).includes('Started from the note'), 12_000))
      pty.send('test successor'); await wait(245); pty.send('\r')
      check('the new chat answers with the original still parked', await until(() => normal(frame('answered')).includes('TARGET-READY')) && previous()?.parkedAt !== undefined)
      return
    }
    check(`${name}: old runner is on ${gone}`, facts(old.sessionId)?.model.effective === gone, `effective ${String(facts(old.sessionId)?.model.effective)}; the seeded engine.model in settings.json must reach the runner (session-facts in the daemon dir)`)
    await wait(500)
    const before = frame('before')
    if (name === 'flagged') {
      pty.send('/codemode'); await wait(400); pty.send('\r')
      const flippedOff = await until(() => normal(frame('codemode-flip-probe')).includes(CODE_MODE_OFF), 20_000)
      await until(() => codeModeRows(old.sessionId).at(-1) === false, 20_000)
      check('flagged: the chat mercury --mode flow --code-mode opens is started with the flag, in Flow and in code mode: the bare /codemode flips it off', flagged(old) && normal(before).includes('flow on') && flippedOff && !normal(frame('codemode-flip')).includes(CODE_MODE_ON) && codeModeRows(old.sessionId).at(-1) === false, `started with ${JSON.stringify(old.runnerArgv ?? [])} · rows ${JSON.stringify(codeModeRows(old.sessionId))} · ${frame('codemode-flip')} — settleBriefs in src/daemon/runner/boot/settleBriefs.ts takes the flag, runCodeModeCommand in src/commands/codemode/codemode.ts the command`)
      const second = await cleared('the first /clear')
      check('flagged: the chat /clear starts from it is in Flow and not in code mode, though the window was started with the flag', !flagged(second) && second.permissionMode === 'flow', `born in ${String(second.permissionMode)} with ${JSON.stringify(second.runnerArgv ?? [])} — ${carryWhere}`)
      await shell(second.sessionId, 'FLAGGED-SECOND-FIXTURE')
      const third = await cleared('the second /clear')
      await shell(third.sessionId, 'FLAGGED-THIRD-FIXTURE')
      check('flagged: the chat a second /clear starts is not in code mode either: a choice that was turned off stays off', !flagged(third) && !codeModeRows(second.sessionId).includes(true) && !codeModeRows(third.sessionId).includes(true), `born with ${JSON.stringify(third.runnerArgv ?? [])} · rows of the second ${JSON.stringify(codeModeRows(second.sessionId))} · of the third ${JSON.stringify(codeModeRows(third.sessionId))} — ${carryWhere}`)
      writeFileSync(join(frames, `${name}-raw.ansi`), raw())
      return
    }
    if (name === 'unchanged') {
      pty.send('/codemode'); await wait(400); pty.send('\r')
      const told = await until(() => normal(frame('codemode-default-probe')).includes(CODE_MODE_NEEDS), 20_000)
      check('unchanged: /codemode typed in Default says where code mode runs and how to get there', told && !normal(frame('codemode-default')).includes(CODE_MODE_ON), `${frame('codemode-default')} — runCodeModeCommand in src/commands/codemode/codemode.ts`)
      for (let press = 0; press < 3; press++) { pty.send('\x1b[Z'); await wait(600) }
      pty.send('/codemode'); await wait(400); pty.send('\r')
      const chosen = await until(() => normal(frame('codemode-probe')).includes(CODE_MODE_ON), 20_000)
      check('unchanged: with the mode changed to Flow by shift+tab, /codemode says code mode is on', chosen, `${frame('codemode')} — runCodeModeCommand in src/commands/codemode/codemode.ts`)
    }
    if (name !== 'unchanged') writeFileSync(settings, JSON.stringify(name === 'refused' ? { engine: { model: 'opus55' }, compatProvider: {} } : { compatProvider: {} }))
    await wait(2000)
    const logBefore = text(join(daemonDir, 'daemon.log')).length
    pty.send('/clear'); await wait(400); pty.send('\r')
    assert(await until(() => workers().some(r => r.sessionId !== old.sessionId && r.bornBlankAt)), 'no fresh chat after /clear')
    const born = workers().find(r => r.sessionId !== old.sessionId && r.bornBlankAt)
    seen.add(born.sessionId)
    assert(await until(() => !!facts(born.sessionId)?.model), 'born runner facts never appeared')
    const effective = facts(born.sessionId).model.effective
    check(`${name}: fresh runner model ${effective}`, name === 'unchanged' ? effective === gone : effective !== gone, `the fresh chat after /clear must start on ${name === 'unchanged' ? gone : 'the default model, not ' + gone}; see settleClearModel and the clear-origin receipt in src/daemon/switchboard/sessionReceipts.ts`)
    const log = text(join(daemonDir, 'daemon.log')).slice(logBefore)
    check(`${name}: admission road is ${name === 'refused' ? 'refused then default' : 'admitted without a refusal'}`, name === 'refused' ? log.includes('admission refused: model refused (') : !log.includes('admission refused:'), `read daemon.log under ${daemonDir}; ${name === 'refused' ? 'the admission of the fresh chat must log admission refused: model refused (' : 'the admission of the fresh chat must not log admission refused:'}`)
    writeFileSync(join(frames, `${name}-facts.json`), JSON.stringify({ oldSessionId: old.sessionId, bornSessionId: born.sessionId, admission: born, runner: facts(born.sessionId) }, null, 2))
    writeFileSync(join(frames, `${name}-daemon.log`), log)
    if (name === 'unchanged') await wait(1500)
    else await until(() => normal(frame('notice-probe')).includes(normal(note)), 20_000)
    const beforePrompt = frame('notice')
    check(`${name}: exactly ${name === 'unchanged' ? 'zero' : 'one'} existing notice before a prompt`, normal(beforePrompt).split(normal(note)).length - 1 === (name === 'unchanged' ? 0 : 1), `${beforePrompt} — settleClearModel in src/daemon/switchboard/sessionReceipts.ts must emit the notice once when the previous model differs from the effective one and never when it is the same`)
    await gridToPng(join(frames, `${name}-notice.json`), join(frames, `${name}-notice.png`))
    pty.send('!printf CLEAR-NOTICE-FIXTURE'); await wait(400); pty.send('\r')
    const projects = join(home, 'projects')
    const transcript = (): string => {
      const glob = new Bun.Glob(`**/${born.sessionId}.jsonl`)
      return [...glob.scanSync({ cwd: projects, absolute: true })].map(text).join('\n')
    }
    assert(await until(() => transcript().includes('CLEAR-NOTICE-FIXTURE'), 30_000), `shell turn never persisted: ${frame('shell-failed')}`)
    await wait(1000)
    const stored = transcript().split('\n').filter(Boolean).map(line => JSON.parse(line))
    const receiptRows = stored.filter(row => (row.payload?.kind === 'notice' && row.payload?.noticeKind === 'seat_receipt' && row.payload?.content === note) || (row.type === 'system' && row.subtype === 'seat_receipt' && row.content === note))
    check(`${name}: transcript carries exactly ${name === 'unchanged' ? 'zero' : 'one'} notice`, receiptRows.length === (name === 'unchanged' ? 0 : 1), `${JSON.stringify(receiptRows)} — the clear-model receipt from settleClearModel in src/daemon/switchboard/sessionReceipts.ts must be persisted once in the transcript`)
    if (name === 'unchanged') {
      const carried = stored.filter(row => row.payload?.kind === 'session-meta' && row.payload?.metaKind === 'code-mode').at(-1)
      check('unchanged: the chat /clear starts is in the mode the cleared one was in, Flow, and its footer says so', born.permissionMode === 'flow' && normal(beforePrompt).includes('flow on'), `born in ${String(born.permissionMode)} · ${beforePrompt} — clearFocusedSession in src/daemon/switchboard/hopIntoSession.ts hands the birth the focused session's mode`)
      check('unchanged: the chat /clear starts is in code mode, as the one it replaced was', carried?.payload?.fields?.on === true && born.runnerArgv?.includes('--code-mode') === true, `row ${JSON.stringify(carried?.payload ?? null)} · born with ${JSON.stringify(born.runnerArgv ?? [])} — admit in src/daemon/concourse-workers/admit.ts carries the vacated session's choice, read by codeModeChoiceOf in src/daemon/concourse-workers/admitModel.ts`)
    }
    writeFileSync(join(frames, `${name}-transcript.jsonl`), transcript())
    const after = frame('after-turn')
    check(`${name}: no double notice after transcript adoption`, normal(after).split(normal(note)).length - 1 === (name === 'unchanged' ? 0 : 1), `${after} — the notice must not render twice once the transcript is adopted; see settleClearModel in src/daemon/switchboard/sessionReceipts.ts`)
    check(`${name}: never the retired endpoint-variable advice`, !raw().includes('MERCURY_COMPAT_BASE_URL') && !transcript().includes('MERCURY_COMPAT_BASE_URL'), 'the retired variable name MERCURY_COMPAT_BASE_URL appears in the screen output or transcript; remove it from the notice text that produced it')
    await gridToPng(join(frames, `${name}-after-turn.json`), join(frames, `${name}-after-turn.png`))
    if (name === 'unchanged') {
      const unused = await cleared('the second /clear')
      const last = await cleared('the third /clear')
      await shell(last.sessionId, 'CARRIED-LAST-FIXTURE')
      check('unchanged: code mode is carried through a chat that was cleared before it was used: both later chats are started with the flag, and the last one records it', flagged(unused) && flagged(last) && codeModeRows(last.sessionId).at(-1) === true, `unused born with ${JSON.stringify(unused.runnerArgv ?? [])} · last born with ${JSON.stringify(last.runnerArgv ?? [])} · rows ${JSON.stringify(codeModeRows(last.sessionId))} — ${carryWhere}`)
    }
    writeFileSync(join(frames, `${name}-raw.ansi`), raw())
  } catch (error) {
    frame('failed')
    writeFileSync(join(frames, `${name}-raw.ansi`), raw())
    writeFileSync(join(frames, `${name}-daemon.log`), text(join(daemonDir, 'daemon.log')))
    throw error
  } finally {
    await pty.close()
    const child = spawn('node', [bundle, 'daemon', 'stop'], { cwd: work, env, stdio: 'ignore' })
    await new Promise<void>(r => child.once('exit', () => r()))
  }
}
try {
  const api = await startFixtureApi([
    { kind: 'text', text: 'ORIGINAL-READY', whenSaid: 'test starting' },
    handoffTurn('Continue the work in the new session. The previous session is still available.'),
    { kind: 'text', text: 'TARGET-READY', whenSaid: 'test successor' },
    { kind: 'text', text: 'Example title', whenBody: TITLE_ASK_MARK },
  ])
  try {
    await road('handoff', api.url)
  } finally {
    await api.close()
  }
  for (const name of ['keyless', 'refused', 'unchanged', 'flagged'] as const) {
    try { await road(name) } catch (error) { check(`${name}: drive completed`, false, String(error)) }
  }
} finally {
  console.log(`frames: ${frames}`)
  if (option('--frames') !== undefined) removeScratch(root)
}
console.log(`clear-model-notice: ${failures} failure(s)`)
process.exit(failures === 0 ? 0 : 1)
