import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { MISSING_CWD_LINE, evaluateNodeRuntime, nodeRefusalMessage } from '../../src/platform/node-runtime/nodePolicy.js'
import { copyDistCli } from '../lib/copyDistChunks.ts'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'

type Check = (name: string, cond: boolean, detail?: string) => void

const ROOT = resolve(import.meta.dir, '..', '..')
const FIX =
  'the launcher reads and paints the saved frame in native/windows-launcher/src/frame.rs, the splash records what its first frame was made from and saves it in settleLaunchFrame (assets/splash/mercury-splash.mjs), and the runtime answers the guard in src/platform/substrate/launcherFrame.ts'
const BUILD = '5eed'.repeat(10)
const OTHER_BUILD = 'cafe'.repeat(10)
const ALT_SCREEN = Buffer.from('\x1b[?1049h')
const CLEARED = Buffer.from('\x1b[?2026h\x1b[2J\x1b[H')
const IN_PLACE = Buffer.from('\x1b[?2026h\x1b[H')
const DRAWN = Buffer.from('\x1b[?2026l')
const GONE = Buffer.from('the runtime stopped before it took the screen')
const SKIPPED = 'proof: the runtime went on without the splash'
const REFUSED = 'proof: the runtime refused to start'
const TOO_OLD = '18.0.0'

const BOOT_FAULTS = `const fault = process.env.PROOF_BOOT
if (process.argv[1] !== undefined && process.argv[1].endsWith('mercury.mjs')) {
  if (fault === 'old-node') Object.defineProperty(process.versions, 'node', { value: '${TOO_OLD}' })
  if (fault === 'no-folder') process.cwd = () => { throw Object.assign(new Error('ENOENT: no such file or directory, uv_cwd'), { code: 'ENOENT', syscall: 'uv_cwd' }) }
  if (fault === 'throws') {
    require('node:os').homedir = () => { throw new Error('proof: the boot threw') }
    require('node:module').syncBuiltinESMExports()
  }
}
`

const DRIVER = String.raw`import fcntl, json, os, pty, re, select, signal, struct, sys, termios, time
cfg = json.load(open(sys.argv[1]))
said = cfg['out'] + '.job'
pid, fd = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', cfg['rows'], cfg['cols'], 0, 0))
    os.chdir(cfg['cwd'])
    job = os.fork()
    if job == 0:
        os.setpgid(0, 0)
        signal.signal(signal.SIGTTOU, signal.SIG_IGN)
        os.tcsetpgrp(0, os.getpgrp())
        signal.signal(signal.SIGTTOU, signal.SIG_DFL)
        os.execve(cfg['argv'][0], cfg['argv'], cfg['env'])
    for held in (signal.SIGINT, signal.SIGQUIT, signal.SIGTSTP, signal.SIGTTOU, signal.SIGTTIN):
        signal.signal(held, signal.SIG_IGN)

    def say(word):
        with open(said, 'a') as out:
            out.write(word + '\n')

    say('job %d' % job)
    while True:
        st = os.waitpid(job, os.WUNTRACED)[1]
        if not os.WIFSTOPPED(st):
            say('signal %d' % os.WTERMSIG(st) if os.WIFSIGNALED(st) else 'exit %d' % os.WEXITSTATUS(st))
            os._exit(0)
        os.tcsetpgrp(0, os.getpgrp())
        say('stopped')
        while not os.path.exists(said + '.resume'):
            time.sleep(0.01)
        os.remove(said + '.resume')
        os.tcsetpgrp(0, job)
        say('resumed')
        try:
            os.kill(-job, signal.SIGCONT)
        except OSError:
            pass
raw = bytearray()
state = {'open': True}
started = time.monotonic()
first = None


def pump(limit):
    global first
    if not state['open']:
        time.sleep(limit)
        return
    if fd not in select.select([fd], [], [], limit)[0]:
        return
    try:
        data = os.read(fd, 65536)
    except OSError:
        data = b''
    if not data:
        state['open'] = False
        return
    if first is None:
        first = round((time.monotonic() - started) * 1000, 2)
    raw.extend(data)
    raw[:] = re.sub(rb'\r+\n', b'\n', bytes(raw))


def until(needle, limit, start=0):
    end = time.monotonic() + limit
    while state['open'] and raw.find(needle, start) == -1 and time.monotonic() < end:
        pump(0.01)
    return raw.find(needle, start) != -1


def words():
    try:
        return open(said).read().split('\n')[:-1]
    except OSError:
        return []


def job():
    while not words():
        pump(0.01)
    return int(words()[0].split()[1])


def ended():
    last = words()[-1] if words() else ''
    return last if last == 'stopped' or last.startswith(('signal ', 'exit ')) else None


seen = True
if cfg.get('until'):
    seen = until(bytes.fromhex(cfg['until']), 30)
if cfg.get('send'):
    os.write(fd, bytes.fromhex(cfg['send']))
if cfg.get('kill'):
    os.kill(job(), cfg['kill'])
end = time.monotonic() + cfg['budget']
how = None
while time.monotonic() < end and how is None:
    pump(0.01)
    how = ended()
    if how == 'stopped' and cfg.get('resume'):
        seen = seen and until(bytes.fromhex(cfg.pop('resume')), 10, len(bytes.fromhex(cfg['until'])))
        open(said + '.resume', 'w').close()
        while ended() == 'stopped':
            pump(0.01)
        how = None
settle = time.monotonic() + 0.2
while state['open'] and time.monotonic() < settle:
    pump(0.02)
if how is None or how == 'stopped':
    os.kill(job(), signal.SIGKILL)
    if how == 'stopped':
        open(said + '.resume', 'w').close()
while os.waitpid(pid, os.WNOHANG)[0] == 0:
    pump(0.01)
os.close(fd)
open(cfg['raw'], 'wb').write(bytes(raw))
json.dump({'seen': seen, 'ended': how, 'firstByteMs': first}, open(cfg['out'], 'w'))
`

const runtime = (splash: string): string => `const mode = process.env.PROOF_RUNTIME
const said = process.env.MERCURY_LAUNCH_FRAME ?? null
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
if (mode === 'stall') await pause(60_000)
if (mode === 'slow') await pause(1_500)
const { runSplashBeside, startDirectSplash } = await import(${JSON.stringify(join(ROOT, 'src', 'platform', 'substrate', 'directSplash.ts'))})
if (mode === 'refuse') {
  const { releaseLauncherFrame } = await import(${JSON.stringify(join(ROOT, 'src', 'platform', 'substrate', 'launcherFrame.ts'))})
  releaseLauncherFrame()
  process.stderr.write(${JSON.stringify(`${REFUSED}\n`)})
  process.exit(1)
}
if (mode === 'skip') {
  process.env.MERCURY_ALT_HELD = '1'
  startDirectSplash({ home: null, delegated: true })
  process.stderr.write(${JSON.stringify(`${SKIPPED}\n`)})
} else {
  await runSplashBeside(${JSON.stringify(splash)}, true)
}
process.stdout.write('\\nPROOF-RUNTIME ' + JSON.stringify({ said, left: process.env.MERCURY_LAUNCH_FRAME ?? null }) + '\\n')
process.exit(0)
`

const fakeNode = (realNode: string, version: string): string => `#!/bin/sh
case "$1" in
  -p) echo "${version}"; exit 0 ;;
esac
exec "${realNode}" "$@"
`

interface Leg {
  raw: Buffer
  seen: boolean
  ended: string | null
  firstByteMs: number | null
}

interface Launch {
  cols?: number
  rows?: number
  cwd?: string
  env?: Record<string, string>
  until?: Buffer
  send?: number[]
  kill?: number
  resume?: Buffer
  budget?: number
}

interface Memo {
  head: Buffer
  restore: Buffer
  frame: Buffer
}

function memoOf(bytes: Buffer): Memo | null {
  const at = bytes.indexOf('\nrestore ')
  if (at === -1) return null
  let rest = bytes.subarray(at + 1)
  const take = (word: string): Buffer | null => {
    const line = rest.indexOf('\n')
    const count = Number(rest.subarray(word.length + 1, line).toString())
    if (!rest.subarray(0, word.length + 1).equals(Buffer.from(`${word} `)) || !Number.isInteger(count)) return null
    const body = rest.subarray(line + 1, line + 1 + count)
    rest = rest.subarray(line + 2 + count)
    return body
  }
  const restore = take('restore')
  const frame = restore === null ? null : take('frame')
  return restore === null || frame === null ? null : { head: bytes.subarray(0, at + 1), restore, frame }
}

function rowsDrawn(bytes: Buffer, opening: Buffer, from = 0): string[] | null {
  const start = bytes.indexOf(opening, from)
  const end = start === -1 ? -1 : bytes.indexOf(DRAWN, start)
  if (end === -1) return null
  const rows = bytes.subarray(start + opening.length, end).toString('latin1').split('\n')
  return opening === CLEARED ? rows : rows.map((row, at) => (at === rows.length - 1 ? row.replace(/\x1b\[\d+;1H\x1b\[J$/, '') : row).replace(/^\x1b\[2K/, ''))
}

const keeps = (painted: string[] | null, own: string[] | null): boolean =>
  painted !== null && own !== null && painted.length === own.length && painted.some(row => row !== '') && painted.every((row, at) => row === '' || row === own[at])

const memoBytes = (memo: Memo): Buffer =>
  Buffer.concat([memo.head, Buffer.from(`restore ${memo.restore.length}\n`), memo.restore, Buffer.from(`\nframe ${memo.frame.length}\n`), memo.frame, Buffer.from('\n')])

function withOneColourMoved(frame: Buffer): Buffer {
  const moved = Buffer.from(frame)
  for (let at = moved.length - 1; at > 0; at--) {
    if (moved[at] === 0x6d && moved[at - 1]! >= 0x30 && moved[at - 1]! <= 0x39) {
      moved[at - 1] = moved[at - 1] === 0x39 ? 0x38 : moved[at - 1]! + 1
      return moved
    }
  }
  throw new Error('the saved frame carries no colour to move')
}

function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

interface World {
  cols: number
  rows: number
  colour: Record<string, string>
  asked: Record<string, string>
  theme: string | null
  startups: number
  model: string | null
  profile: number | null
  session: 'none' | 'here' | 'elsewhere'
  other: string
  elsewhere: boolean
}

const COLOURS: Record<string, string>[] = [
  { TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  { TERM: 'xterm-256color', COLORTERM: '24bit' },
  { TERM: 'xterm-256color', TERM_PROGRAM: 'iTerm.app' },
  { TERM: 'xterm-256color', TERM_PROGRAM: 'Apple_Terminal' },
  { TERM: 'xterm-kitty' },
  { TERM: 'xterm-256color' },
  { TERM: 'xterm' },
  { TERM: 'screen-256color', TMUX: '/tmp/tmux-proof' },
  { TERM: 'xterm-256color', COLORTERM: 'truecolor', NO_COLOR: '1' },
  { TERM: 'xterm-256color', FORCE_COLOR: '3' },
  { TERM: 'xterm-256color', FORCE_COLOR: '2' },
  { TERM: 'xterm-256color', COLORTERM: 'truecolor', MERCURY_TRUECOLOR: '0' },
  { TERM: 'linux' },
]
const ASKS: Record<string, string>[] = [
  {},
  {},
  { MERCURY_CRITTER: 'octopus' },
  { MERCURY_CRITTER: 'jellyfish' },
  { MERCURY_THEME_PIN: 'dark' },
  { MERCURY_OASIS_BG: '0' },
  { MERCURY_SPLASH_CHAT: '1' },
  { MERCURY_REDUCED_MOTION: '1' },
]
const THEMES = [null, 'true-black', 'dark', 'light']
const MODELS = [null, 'proof-model', 'opus', 'a-model-name-long-enough-to-be-cut[1m]']
const PROFILES = [null, 1, 2, 3, 7]
const SESSIONS = ['none', 'here', 'elsewhere'] as const

export function proveLauncherFrame(o: { check: Check; base: string; launcher: string; supported: string }): void {
  const python = Bun.which('python3')
  if (python === null) {
    console.log('  [SKIP] no python3 on PATH: every leg needs a pty, and this proof mints one with python3')
    return
  }
  const app = join(o.base, 'frame app')
  const home = join(o.base, 'frame home')
  const here = join(o.base, 'frame here')
  const elsewhere = join(o.base, 'frame elsewhere')
  for (const dir of [app, home, here, elsewhere]) mkdirSync(dir, { recursive: true })
  const configFile = join(home, '.mercury.json')
  const config = (theme: string | null, startups: number): void => writeFileSync(configFile, JSON.stringify({ numStartups: startups, ...(theme === null ? {} : { theme }) }) + '\n')
  const settings = (model: string | null): void => (model === null ? rmSync(join(home, 'settings.json'), { force: true }) : writeFileSync(join(home, 'settings.json'), JSON.stringify({ engine: { model } }) + '\n'))
  const profile = (id: number | null): void => (id === null ? rmSync(join(home, 'profile.json'), { force: true }) : writeFileSync(join(home, 'profile.json'), JSON.stringify({ first: 'Proof', id }) + '\n'))
  const session = (where: World['session'], other = elsewhere): void => {
    const project = join(home, 'projects', 'proof-project')
    rmSync(project, { recursive: true, force: true })
    if (where === 'none') return
    const dir = where === 'here' ? here : other
    mkdirSync(dir, { recursive: true })
    mkdirSync(project, { recursive: true })
    writeFileSync(join(project, 'project.json'), JSON.stringify({ schema: 1, dir, firstChatAt: Date.now() - 3_600_000 }))
    writeFileSync(join(project, '0a1b2c3d-1111-2222-3333-444455556666.jsonl'), `{"kind":"input","cwd":${JSON.stringify(dir)}}\n{"kind":"output","text":"hi"}\n`)
  }
  const manifest = (build: string): void => writeFileSync(join(app, 'manifest.json'), JSON.stringify({ version: '9.8.7-proof', buildTree: build }) + '\n')
  manifest(BUILD)
  config('true-black', 1)
  settings('proof-model')
  copyFileSync(o.launcher, join(app, 'mercury'))
  copyFileSync(join(ROOT, 'assets', 'splash', 'mercury-splash.mjs'), join(app, 'splash.mjs'))
  copyFileSync(join(ROOT, 'assets', 'splash', 'splash-core.mjs'), join(app, 'splash-core.mjs'))
  writeFileSync(join(app, 'mercury.mjs'), runtime(join(app, 'splash.mjs')))
  writeFileSync(join(app, 'node'), fakeNode(process.execPath, o.supported))
  for (const name of ['mercury', 'node']) chmodSync(join(app, name), 0o755)
  const driver = join(o.base, 'frame-driver.py')
  writeFileSync(driver, DRIVER)
  const memoPath = join(home, 'launch-frame')
  let turn = 0
  const run = (leg: Launch, door = join(app, 'mercury')): Leg => {
    turn += 1
    const cfg = join(o.base, `frame-${turn}.json`)
    const out = join(o.base, `frame-${turn}.out`)
    const raw = join(o.base, `frame-${turn}.raw`)
    writeFileSync(
      cfg,
      JSON.stringify({
        argv: [door],
        cwd: leg.cwd ?? here,
        cols: leg.cols ?? 120,
        rows: leg.rows ?? 40,
        env: {
          PATH: '/usr/bin:/bin',
          HOME: home,
          MERCURY_CONFIG_DIR: home,
          MERCURY_NODE: join(app, 'node'),
          TERM: 'xterm-256color',
          COLORTERM: 'truecolor',
          MERCURY_LAUNCH_RIPPLE: '0',
          ...leg.env,
        },
        until: leg.until?.toString('hex'),
        send: leg.send === undefined ? undefined : Buffer.from(leg.send).toString('hex'),
        kill: leg.kill,
        resume: leg.resume?.toString('hex'),
        budget: leg.budget ?? 30,
        raw,
        out,
      }),
    )
    spawnSync(python, [driver, cfg], { encoding: 'utf8', timeout: 90_000 })
    const said = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as Omit<Leg, 'raw'>) : { seen: false, ended: null, firstByteMs: null }
    return { ...said, raw: existsSync(raw) ? readFileSync(raw) : Buffer.alloc(0) }
  }
  const told = (leg: Leg): { said?: string | null; left?: string | null } => {
    const line = /PROOF-RUNTIME (\{.*\})/.exec(leg.raw.toString('utf8'))
    return line === null ? {} : JSON.parse(line[1]!)
  }
  const launcherPainted = (leg: Leg): boolean => /^\d+$/.test(told(leg).said ?? '')
  const startsWith = (leg: Leg, bytes: Buffer): boolean => leg.raw.subarray(0, bytes.length).equals(bytes)
  const overPainted = (leg: Leg, painted: Buffer): string[] | null => {
    const entered = leg.raw.indexOf(ALT_SCREEN, painted.length)
    const drawn = leg.raw.indexOf(DRAWN, painted.length)
    return entered !== -1 && entered < drawn ? null : rowsDrawn(leg.raw, IN_PLACE, painted.length)
  }
  const words = (leg: Leg): string => `first bytes ${JSON.stringify(leg.raw.subarray(0, 48).toString('latin1'))} · ${JSON.stringify(told(leg))} · ended ${leg.ended} · ${FIX}`

  const first = run({})
  const saved = existsSync(memoPath) ? memoOf(readFileSync(memoPath)) : null
  const own = rowsDrawn(first.raw, CLEARED)
  o.check(
    'with no saved frame the launcher paints nothing and says so, and the splash paints its first frame and saves it under the build beside it',
    saved !== null && own !== null && told(first).said === 'ask' && startsWith(first, ALT_SCREEN) && saved.head.toString('latin1').startsWith(`mercury-launch-frame 1\nbuild ${BUILD}\nsize 120 40\n`) && first.ended === 'exit 0',
    `saved frame ${saved === null ? 'absent or unreadable' : `${saved.frame.length} bytes under ${JSON.stringify(saved.head.subarray(0, 80).toString('latin1'))}`} · ${words(first)}`,
  )
  if (saved === null || own === null) return
  const good = readFileSync(memoPath)
  const { frame, restore } = saved
  const kept = rowsDrawn(frame, CLEARED)
  o.check(
    'every row of the saved frame is a row of that first frame or is left empty, and it keeps most of the rows that carry ink',
    keeps(kept, own) && kept!.filter(row => row !== '').length * 2 > own.filter(row => row.replace(/\x1b\[[0-9;]*m/g, '').trim() !== '').length,
    `${kept?.filter(row => row !== '').length} rows kept of ${own.length} · ${FIX}`,
  )
  const natively = (leg: Leg): boolean => launcherPainted(leg) && startsWith(leg, frame) && keeps(kept, overPainted(leg, frame)) && told(leg).left === null && !leg.raw.includes(GONE) && leg.ended === 'exit 0'

  const second = run({})
  o.check('on the next launch the first bytes on the terminal are that frame, written before Node starts', launcherPainted(second) && startsWith(second, frame), words(second))
  o.check(
    'the splash then paints its own first frame over it without entering the alternate screen again, and every row the launcher painted is the same row of it',
    keeps(kept, overPainted(second, frame)) && JSON.stringify(overPainted(second, frame)) === JSON.stringify(own),
    `${second.raw.length} bytes · ${FIX}`,
  )
  o.check('the runtime answered the guard, which left without a word, and kept nothing of the marker', told(second).left === null && !second.raw.includes(GONE) && second.ended === 'exit 0', words(second))
  o.check('a launch that changes nothing the frame was made from leaves the saved frame as it was', readFileSync(memoPath).equals(good))
  console.log(`  first byte on the terminal: ${first.firstByteMs} ms with no saved frame · ${second.firstByteMs} ms with one`)

  config('true-black', 2)
  o.check('a config file rewritten with the same theme, as every session rewrites it, still gets the frame', natively(run({})), FIX)
  writeFileSync(configFile, '\t{ "th\\u0065me" :\r\n"true-bl\\u0061ck", "numStartups": 3.0e0, "more": [ {"a": "\\ud83d\\ude00"} ] }\n')
  o.check('a config file spelled another way that reads the same still gets the frame', natively(run({})), FIX)
  config('true-black', 2)
  for (const where of ['elsewhere', 'here'] as const) {
    session(where)
    const ran = run({})
    o.check(
      `a session to continue ${where === 'here' ? 'in this folder' : 'in another folder'} moves no row the launcher painted, and the saved frame stays as it was`,
      natively(ran) && readFileSync(memoPath).equals(good),
      words(ran),
    )
    o.check(`and with it the splash's frame ${where === 'here' ? 'is the one it painted with no session' : 'differs in a row the launcher left empty'}`, (JSON.stringify(overPainted(ran, frame)) === JSON.stringify(own)) === (where === 'here'), FIX)
  }
  session('none')

  const deferred = (name: string, leg: Launch, before: () => void, after: () => void = () => {}): void => {
    writeFileSync(memoPath, good)
    before()
    const ran = run(leg)
    after()
    o.check(`the launcher paints nothing when ${name}`, told(ran).said === 'ask' && startsWith(ran, ALT_SCREEN) && ran.ended === 'exit 0', words(ran))
  }
  deferred('the terminal has another width', { cols: 132 }, () => {})
  deferred('the terminal has another height', { rows: 41 }, () => {})
  deferred('it starts in another folder', { cwd: elsewhere }, () => {})
  deferred('a variable the splash read has another value', { env: { MERCURY_CRITTER: 'octopus' } }, () => {})
  deferred('a variable the splash read is empty now', { env: { COLORTERM: '', TERM_PROGRAM: 'ghostty' } }, () => {})
  deferred('the theme the splash read from the config file has changed', {}, () => config('dark', 3), () => config('true-black', 3))
  deferred('the model the splash read from the settings file has changed', {}, () => settings('opus'), () => settings('proof-model'))
  deferred('a file the splash read whole has changed', {}, () => writeFileSync(join(home, 'boot-env.json'), '{"version":1,"env":{}}\n'), () => rmSync(join(home, 'boot-env.json'), { force: true }))
  deferred('a file the splash looked for has appeared', {}, () => writeFileSync(join(home, '.config.json'), '{"theme":"true-black"}\n'), () => rmSync(join(home, '.config.json'), { force: true }))
  deferred('the payload beside the launcher is of another build', {}, () => manifest(OTHER_BUILD), () => manifest(BUILD))
  deferred('the payload beside the launcher names no build', {}, () => writeFileSync(join(app, 'manifest.json'), '{"version":"9.8.7-proof"}\n'), () => manifest(BUILD))
  deferred('the saved frame is cut short', {}, () => writeFileSync(memoPath, good.subarray(0, good.length - 7)))
  deferred('the saved frame has bytes after its end', {}, () => writeFileSync(memoPath, Buffer.concat([good, Buffer.from('x')])))
  deferred('the saved frame is of another schema', {}, () => writeFileSync(memoPath, Buffer.concat([Buffer.from('mercury-launch-frame 0\n'), good.subarray(good.indexOf('\n') + 1)])))
  deferred('the saved frame carries a row it does not know', {}, () => writeFileSync(memoPath, Buffer.concat([saved.head, Buffer.from('clock 12:00\n'), good.subarray(saved.head.length)])))
  deferred('the saved frame is gone', {}, () => rmSync(memoPath))
  for (const [name, text] of [
    ['holds one key twice, though the last one reads the same', '{"theme":"dark","numStartups":3,"theme":"true-black"}'],
    ['holds a negative zero', '{"theme":"true-black","numStartups":-0}'],
    ['holds a number past the largest double', '{"theme":"true-black","numStartups":1e999}'],
    ['holds half of a surrogate pair', '{"theme":"true-black","name":"\\ud83d"}'],
    ['is nested past the depth the launcher reads', `{"theme":"true-black","deep":${'['.repeat(80)}${']'.repeat(80)}}`],
    ['no longer parses', '{"theme":"true-black"'],
  ] as const) {
    deferred(`the config file ${name}`, {}, () => writeFileSync(configFile, text), () => config('true-black', 3))
  }
  deferred('the config file is not UTF-8', {}, () => writeFileSync(configFile, Buffer.concat([Buffer.from('{"theme":"true-black","name":"'), Buffer.from([0xff, 0xfe]), Buffer.from('"}')])), () => config('true-black', 3))

  const wrong = { ...saved, frame: withOneColourMoved(saved.frame) }
  writeFileSync(memoPath, memoBytes(wrong))
  const corrected = run({})
  o.check(
    'a saved frame with a row that is not the splash\'s is painted once, and the splash paints its own rows over it at once',
    launcherPainted(corrected) && startsWith(corrected, wrong.frame) && !keeps(rowsDrawn(wrong.frame, CLEARED), own) && JSON.stringify(overPainted(corrected, frame)) === JSON.stringify(own) && corrected.ended === 'exit 0',
    words(corrected),
  )
  o.check('and the splash puts its own frame in the place of the wrong one before it goes on', readFileSync(memoPath).equals(good), `${readFileSync(memoPath).length} bytes saved, ${good.length} wanted · ${FIX}`)
  o.check('so the launch after that paints the right frame', natively(run({})), FIX)

  const small = { cols: 72, rows: 20 }
  rmSync(memoPath, { force: true })
  run(small)
  o.check('at a size where a session to continue moves every row, the splash saves no frame', !existsSync(memoPath), FIX)
  writeFileSync(memoPath, Buffer.concat([Buffer.from(saved.head.toString('latin1').replace('\nsize 120 40\n', '\nsize 72 20\n'), 'latin1'), good.subarray(saved.head.length)]))
  const unkept = run(small)
  o.check(
    'a saved frame the launcher painted at such a size is painted over by the splash and then removed',
    launcherPainted(unkept) && startsWith(unkept, frame) && overPainted(unkept, frame) !== null && !existsSync(memoPath) && unkept.ended === 'exit 0',
    `saved frame ${existsSync(memoPath) ? 'still present' : 'removed'} · ${words(unkept)}`,
  )
  o.check('so the launch after that paints nothing ahead of the splash', told(run(small)).said === 'ask', FIX)

  const afterFrame = (leg: Leg): Buffer => leg.raw.subarray(frame.length)
  const stalled = (name: string, leg: Launch, want: { ended: string; line: boolean }): void => {
    writeFileSync(memoPath, good)
    const ran = run({ ...leg, env: { PROOF_RUNTIME: 'stall' }, until: frame, budget: 12 })
    o.check(
      `${name}: the terminal is back on the main screen with its cursor, ${want.line ? 'and one line says what to do' : 'with nothing else written'}`,
      ran.seen && startsWith(ran, frame) && afterFrame(ran).includes(restore) && afterFrame(ran).includes(GONE) === want.line && ran.ended === want.ended,
      `ended ${ran.ended} · after the frame ${JSON.stringify(afterFrame(ran).toString('latin1').slice(0, 220))} · ${FIX}`,
    )
  }
  stalled('Ctrl-C typed before the runtime answers', { send: [0x03] }, { ended: 'signal 2', line: false })
  stalled('Ctrl-\\ typed before the runtime answers', { send: [0x1c] }, { ended: 'signal 3', line: false })
  stalled('Ctrl-Z typed before the runtime answers', { send: [0x1a] }, { ended: 'stopped', line: false })
  stalled('the runtime killed before it answers', { kill: 9 }, { ended: 'signal 9', line: true })

  writeFileSync(memoPath, good)
  const resumed = run({ env: { PROOF_RUNTIME: 'slow' }, until: frame, send: [0x1a], resume: restore })
  const back = afterFrame(resumed).indexOf(restore)
  o.check(
    'a launch stopped with Ctrl-Z and brought back finds its guard gone, so the splash enters the alternate screen itself and paints its whole frame',
    resumed.seen && launcherPainted(resumed) && back !== -1 && afterFrame(resumed).indexOf(ALT_SCREEN, back) !== -1 && JSON.stringify(rowsDrawn(afterFrame(resumed), CLEARED, back)) === JSON.stringify(own) && told(resumed).left === null && resumed.ended === 'exit 0',
    `ended ${resumed.ended} · ${JSON.stringify(told(resumed))} · after the frame ${JSON.stringify(afterFrame(resumed).toString('latin1').slice(0, 160))} · ${FIX}`,
  )

  writeFileSync(memoPath, good)
  const skipped = run({ env: { PROOF_RUNTIME: 'skip' } })
  o.check(
    'a runtime that goes on without the splash puts the terminal back first, so its words land on the main screen',
    startsWith(skipped, frame) && afterFrame(skipped).includes(restore) && afterFrame(skipped).indexOf(SKIPPED) > afterFrame(skipped).indexOf(restore) && !skipped.raw.includes(GONE) && skipped.ended === 'exit 0',
    `ended ${skipped.ended} · after the frame ${JSON.stringify(afterFrame(skipped).toString('latin1').slice(0, 220))} · ${FIX}`,
  )

  const wordsAfterTheRestore = (leg: Leg, said: string): boolean =>
    startsWith(leg, frame) && afterFrame(leg).includes(restore) && afterFrame(leg).indexOf(said) > afterFrame(leg).indexOf(restore) && !leg.raw.includes(GONE) && leg.ended === 'exit 1'
  const shown = (leg: Leg): string => `ended ${leg.ended} · after the frame ${JSON.stringify(afterFrame(leg).toString('latin1').slice(0, 320))} · ${FIX}`
  writeFileSync(memoPath, good)
  const refused = run({ env: { PROOF_RUNTIME: 'refuse' } })
  o.check('a runtime that refuses to start puts the terminal back before it says why, and what it said stays on the main screen', wordsAfterTheRestore(refused, REFUSED), shown(refused))

  const dist = join(ROOT, 'dist')
  const built = existsSync(join(dist, 'mercury.mjs')) && existsSync(join(dist, 'manifest.json')) ? (JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8')) as { buildTree?: unknown }).buildTree : undefined
  const node = existsSync(vendoredNodeIn(dist)) ? vendoredNodeIn(dist) : Bun.which('node')
  if (typeof built !== 'string' || node === null) {
    console.log(`  [SKIP] ${node === null ? 'no Node on PATH and none vendored in dist' : 'dist/ holds no built runtime (bun run build.ts)'}: the three legs where the built runtime fails at boot need both`)
  } else {
    const builtApp = join(o.base, 'frame built app')
    mkdirSync(builtApp, { recursive: true })
    copyDistCli(dist, builtApp)
    for (const name of ['manifest.json', 'splash.mjs', 'splash-core.mjs']) copyFileSync(join(dist, name), join(builtApp, name))
    copyFileSync(o.launcher, join(builtApp, 'mercury'))
    chmodSync(join(builtApp, 'mercury'), 0o755)
    const faults = join(o.base, 'frame-boot-faults.cjs')
    writeFileSync(faults, BOOT_FAULTS)
    const savedForBuilt = Buffer.from(good.toString('latin1').replace(`\nbuild ${BUILD}\n`, `\nbuild ${built}\n`), 'latin1')
    for (const [fault, name, said] of [
      ['old-node', 'that finds its Node too old', nodeRefusalMessage(evaluateNodeRuntime(TOO_OLD)).split('\n')[0]!],
      ['no-folder', 'that finds its folder gone', MISSING_CWD_LINE],
      ['throws', 'whose boot throws', 'MERCURY COULD NOT START'],
    ] as const) {
      writeFileSync(memoPath, savedForBuilt)
      const failed = run({ env: { MERCURY_NODE: node, NODE_OPTIONS: `--require="${faults}"`, PROOF_BOOT: fault } }, join(builtApp, 'mercury'))
      o.check(`the built runtime ${name} puts the terminal back before it says so, and what it said stays on the main screen`, wordsAfterTheRestore(failed, said), shown(failed))
    }
  }

  const seed = Number(process.env.LAUNCH_FRAME_SEED ?? Date.now() % 2 ** 31)
  const random = seeded(seed)
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!
  const between = (low: number, high: number): number => low + Math.floor(random() * (high - low + 1))
  const size = (): Pick<World, 'cols' | 'rows'> => (random() < 0.7 ? { cols: between(100, 200), rows: between(26, 55) } : { cols: between(40, 220), rows: between(10, 70) })
  const named = (): string => Array.from({ length: between(1, 40) }, () => pick([...'abcdefghijklmnopqrstuvwxyz-'])).join('')
  const world = (): World => ({ ...size(), colour: pick(COLOURS), asked: pick(ASKS), theme: pick(THEMES), startups: between(1, 99), model: pick(MODELS), profile: pick(PROFILES), session: pick(SESSIONS), other: named(), elsewhere: random() < 0.25 })
  const moves: ((w: World) => World)[] = [
    w => ({ ...w, ...size() }),
    w => ({ ...w, colour: pick(COLOURS) }),
    w => ({ ...w, asked: pick(ASKS) }),
    w => ({ ...w, theme: pick(THEMES) }),
    w => ({ ...w, model: pick(MODELS) }),
    w => ({ ...w, profile: pick(PROFILES) }),
    w => ({ ...w, session: pick(SESSIONS) }),
    w => ({ ...w, session: 'elsewhere', other: named() }),
    w => ({ ...w, elsewhere: !w.elsewhere }),
    w => ({ ...w, startups: w.startups + 1 }),
  ]
  const enter = (w: World): Leg => {
    config(w.theme, w.startups)
    settings(w.model)
    profile(w.profile)
    session(w.session, join(o.base, 'frame others', w.other))
    return run({ cols: w.cols, rows: w.rows, cwd: w.elsewhere ? elsewhere : here, env: { TERM: '', COLORTERM: '', ...w.colour, ...w.asked } })
  }
  const LEGS = 14
  let painted = 0
  let frames = 0
  console.log(`  seed ${seed} for the ${LEGS} legs that follow (LAUNCH_FRAME_SEED=${seed} runs them again)`)
  for (let leg = 1; leg <= LEGS; leg++) {
    rmSync(memoPath, { force: true })
    const before = world()
    enter(before)
    const after = leg % 2 === 0 ? { ...before, startups: before.startups + 1 } : Array.from({ length: between(1, 2) }).reduce<World>(w => pick(moves)(w), before)
    const memo = existsSync(memoPath) ? memoOf(readFileSync(memoPath)) : null
    const ran = enter(after)
    const shown = memo === null ? null : memo.frame
    const paintedRows = shown === null ? null : rowsDrawn(shown, CLEARED)
    frames += memo === null ? 0 : 1
    painted += launcherPainted(ran) ? 1 : 0
    o.check(
      `leg ${leg} of seed ${seed}: ${launcherPainted(ran) ? "every row the launcher painted is that row of the splash's own first frame" : 'the launcher painted nothing'}`,
      ran.ended === 'exit 0' && (launcherPainted(ran) ? shown !== null && startsWith(ran, shown) && keeps(paintedRows, overPainted(ran, shown)) : told(ran).said === 'ask'),
      `saved under ${JSON.stringify(before)} · launched under ${JSON.stringify(after)} · ${words(ran)}`,
    )
  }
  console.log(`  of ${LEGS} seeded legs, ${frames} saved a frame at their first launch and ${painted} had it painted by the launcher at their second`)
}
