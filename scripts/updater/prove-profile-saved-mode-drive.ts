#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import stripAnsi from 'strip-ansi'
import { FIXTURE_API_KEY } from '../lib/firstRunSeed.ts'
import { handoffTurn, startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { recordPty, type PtyRecord } from '../lib/ptyRecorder.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { stageInstall } from '../lib/stagedInstall.ts'

const ROW = 'MERCURY_SKIP_PERMISSIONS'
const at = process.argv.indexOf('--scene')
const framesAt = process.argv.indexOf('--frames')
const FRAMES = framesAt >= 0 ? process.argv[framesAt + 1] : undefined

if (at < 0) {
  if (process.platform === 'win32') {
    console.log('prove-profile-saved-mode-drive: [SKIP] the scene stages the POSIX source deploy and drives it in a POSIX pty')
    process.exit(0)
  }
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'profile-doors-')))
  const home = join(scratch, 'user')
  mkdirSync(home)
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, MERCURY_CREDENTIAL_STORE: 'file' }
  for (const name of ['MERCURY_HOME', 'MERCURY_DAEMON_DIR', 'MERCURY_BOOT_ENV_APPLIED', 'MERCURY_DEMO', ROW]) delete env[name]
  try {
    const child = spawnSync(process.execPath, [import.meta.path, '--scene', home, ...(FRAMES === undefined ? [] : ['--frames', FRAMES])], { stdio: 'inherit', env })
    process.exit(child.status ?? 1)
  } finally {
    removeScratch(scratch)
  }
}

const userHome = process.argv[at + 1] ?? ''
if (userHome === '' || homedir() !== userHome) {
  console.error(`prove-profile-saved-mode-drive: SAFETY: the scratch HOME ${userHome} was not in place before this process started (the home is ${homedir()}); nothing was run`)
  process.exit(1)
}
const first = join(userHome, '.mercury')
const second = `${first}2`
const project = join(userHome, 'proj')
mkdirSync(project)
process.env.MERCURY_CONFIG_DIR = first
const staged = stageInstall('source', userHome)
process.argv[1] = staged.bundle
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
const { createProfile } = await import('../../src/platform/profiles/profiles.ts')
const { updateSettingsForSource } = await import('../../src/platform/settings/settings.ts')
const { writeBootEnvChoice } = await import('../../src/platform/substrate/startupMenu.ts')
enableConfigs()

let failures = 0
const FIX = 'fix the one rule that arms a start from the saved row, sovereignSwitchState in src/platform/settings/settings.ts and its use in resolvePermissions (src/boot/main/sessionChoices.ts): under the demo flag no warning is asked, so a row whose warning was never accepted in that home arms nothing there'
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${FIX}`}`)
}
const show = (value: unknown): string => JSON.stringify(value)
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const textOf = (records: readonly PtyRecord[]): string =>
  stripAnsi(Buffer.concat(records.filter(row => row.direction === 'output').map(row => row.bytes)).toString('utf8'))

const FACE = 'New Session'
const COMPOSER = 'Type a prompt'
const BAND = 'sovereign mode on'
const WARNING = 'WARNING: Mercury running in Sovereign Mode'
const ASKED = 'Do you want to'
const WAIT_MS = 40_000
const fileOf = (mark: string): string => join(project, `${mark}.txt`)
const MARKS = ['DEMO-P2-BEFORE', 'DEMO-P1-BEFORE', 'DEMO-P2-AFTER', 'DEMO-P1-AFTER']
const turns: ScriptedTurn[] = [
  ...Array.from({ length: 20 }, () => handoffTurn()),
  ...MARKS.flatMap((mark): ScriptedTurn[] => [
    { kind: 'tool_use', name: 'Write', input: { file_path: fileOf(mark), content: `${mark}\n` }, whenBody: mark },
    { kind: 'text', text: `finished ${mark}`, whenBody: mark },
  ]),
  ...Array.from({ length: 20 }, (_, index): ScriptedTurn => ({ kind: 'text', text: `slack ${index}` })),
]
const api = await startFixtureApi(turns)
const ptyEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => ({
  ...staged.env,
  TERM: 'xterm-256color',
  TERM_PROGRAM: 'profile-doors-proof',
  EDITOR: '/usr/bin/true',
  VISUAL: '/usr/bin/true',
  BROWSER: '/usr/bin/true',
  MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  MERCURY_UPDATE_NOTICE: '0',
  MERCURY_DESKTOP_DRIVER: 'none',
  ...extra,
})

type Seen = { text: string; code: number | string }
async function drive(tag: string, word: string, env: NodeJS.ProcessEnv, steps: ReadonlyArray<[until: string | (() => boolean), keys: string]>): Promise<Seen> {
  const pty = recordPty({ argv: [join(staged.bin, word)], cwd: project, env, cols: 120, rows: 40, path: join(userHome, `${tag}.pty`) })
  let ended = false
  void pty.exited.then(() => { ended = true })
  const sees = async (until: string | (() => boolean)): Promise<boolean> => {
    const deadline = Date.now() + WAIT_MS
    while (Date.now() < deadline && !ended) {
      if (typeof until === 'string' ? textOf(pty.records).includes(until) : until()) return true
      await sleep(80)
    }
    return typeof until === 'string' ? textOf(pty.records).includes(until) : until()
  }
  for (const [until, keys] of steps) {
    if (!(await sees(until)) || ended) break
    await sleep(500)
    if (keys !== '' && !ended) pty.send(keys)
  }
  await sleep(900)
  for (const _ of [1, 2]) {
    if (ended) break
    pty.send('\x03')
    await sleep(350)
  }
  const code = await Promise.race([pty.exited, sleep(5_000).then(() => 'still running')])
  await pty.close()
  const text = textOf(pty.records)
  if (FRAMES !== undefined) {
    mkdirSync(FRAMES, { recursive: true })
    writeFileSync(join(FRAMES, `${tag}.txt`), `${text}\n`)
  }
  return { text, code }
}

const demo = (tag: string, word: string, mark: string): Promise<Seen> =>
  drive(tag, word, ptyEnv({ MERCURY_DEMO: '1', ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: FIXTURE_API_KEY }), [
    [FACE, '\r'],
    [COMPOSER, `${mark} write the file now`],
    [`${mark} write`, '\r'],
    [() => existsSync(fileOf(mark)) || api.messageRequests().filter(request => request.raw.includes(mark)).length >= 2, ''],
  ])
const told = (mark: string): number => api.messageRequests().filter(request => request.raw.includes(mark)).length

console.log('── the demo flag in a terminal, through the staged commands: a saved row arms the start only where its warning was accepted ──')
try {
  const rowSaved = writeBootEnvChoice(ROW, '1')
  const accepted = updateSettingsForSource('userSettings', { guardrails: { sovereignConsentSeen: true } })
  const made = createProfile()
  check('Profile 1 holds the row and its accepted warning, and profile 2 is made', rowSaved.ok && accepted.error === null && made.ok && made.profile.home === second, show([rowSaved, accepted.error, made]))

  const before = await demo('demo-profile2-before', 'mercury2', 'DEMO-P2-BEFORE')
  check('mercury2 under the demo flag, before any answer in profile 2: the model asks for a Write, and it is not run unasked', told('DEMO-P2-BEFORE') >= 1 && !existsSync(fileOf('DEMO-P2-BEFORE')), show([told('DEMO-P2-BEFORE'), existsSync(fileOf('DEMO-P2-BEFORE')), before.text.slice(-300)]))
  check('no sovereign band stands there, no warning was shown, and the Write is asked of the operator', !before.text.includes(BAND) && !before.text.includes(WARNING) && before.text.includes(ASKED), before.text.slice(-400))
  const firstBefore = await demo('demo-profile1-before', 'mercury', 'DEMO-P1-BEFORE')
  check('mercury under the demo flag: Profile 1, its warning accepted, runs the Write unasked under the sovereign band, as before', existsSync(fileOf('DEMO-P1-BEFORE')) && firstBefore.text.includes(BAND), show([existsSync(fileOf('DEMO-P1-BEFORE')), firstBefore.text.slice(-300)]))

  const walk = await drive('first-start-profile2', 'mercury2', ptyEnv({}), [
    ['Choose your theme', '\r'],
    ['sign in · 2/4', 's'],
    ['guardrails · 3/4', '\r'],
    ['trust · 4/4', '\r'],
    [WARNING, '\x1b[B'],
    ['❯ 2. Yes, I accept', '\r'],
    [FACE, ''],
  ])
  const order = ['Choose your theme', 'sign in · 2/4', 'guardrails · 3/4', 'trust · 4/4', WARNING].map(step => walk.text.indexOf(step))
  check('profile 2\'s first start in a terminal walks theme, sign in, guardrails, trust, then asks the warning, and Yes, I accept reaches the home screen', order.every((found, index) => found >= 0 && (index === 0 || found > order[index - 1]!)) && walk.text.lastIndexOf(FACE) > order[4]!, show([order, walk.code, walk.text.slice(-200)]))

  const after = await demo('demo-profile2-after', 'mercury2', 'DEMO-P2-AFTER')
  check('after that Yes, mercury2 under the demo flag runs the Write unasked under the sovereign band', existsSync(fileOf('DEMO-P2-AFTER')) && after.text.includes(BAND), show([existsSync(fileOf('DEMO-P2-AFTER')), after.text.slice(-300)]))
  const firstAfter = await demo('demo-profile1-after', 'mercury', 'DEMO-P1-AFTER')
  check('and Profile 1 runs as before', existsSync(fileOf('DEMO-P1-AFTER')) && firstAfter.text.includes(BAND), show([existsSync(fileOf('DEMO-P1-AFTER')), firstAfter.text.slice(-300)]))
} finally {
  await api.close()
  for (const word of ['mercury', 'mercury2']) if (existsSync(join(staged.bin, word))) spawnSync(join(staged.bin, word), ['daemon', 'stop'], { env: staged.env, timeout: 10_000, stdio: 'pipe' })
}
console.log(failures === 0 ? 'prove-profile-saved-mode-drive: all checks passed' : `prove-profile-saved-mode-drive: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
