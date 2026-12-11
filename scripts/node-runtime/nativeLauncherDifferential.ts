import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
// @ts-ignore -- untyped .mjs module
import { posixLauncher, VENDORED_RUNTIME_POSIX } from '../release/launcherTemplates.mjs'
import { noteProofSkip } from '../lib/captureDriver.ts'

type Check = (name: string, cond: boolean, detail?: string) => void

interface Form {
  name: string
  args: string[]
  env?: Record<string, string>
  tty?: boolean
  payload?: 'path-node' | 'recorded-runtime' | 'unrecorded-runtime' | 'no-bundle' | 'no-enter-screen'
  nodeVersion?: string
  verifier?: 'speaks' | 'silent'
}

interface Answer {
  status: number | null
  stdout: string
  stderr: string
  nodeStarts: string[]
}

const PRODUCT = '9.8.7-proof'
const VERIFIER_LINE = 'mercury: provenance — the proof verifier spoke'

const BUNDLE = `const args = process.argv.slice(2)
if (args.length === 1 && ['--version', '-v', '-V', 'version'].includes(args[0])) {
  console.log('Mercury ${PRODUCT}')
  process.exit(0)
}
const e = process.env
console.log(JSON.stringify({
  args,
  delegated: e.MERCURY_SPLASH_DELEGATED ?? '',
  launchId: (e.MERCURY_LAUNCH_ID ?? '').replace(/^(posix|exe)-.+$/, 'minted'),
  cache: e.NODE_COMPILE_CACHE ?? '',
  disable: e.NODE_DISABLE_COMPILE_CACHE ?? '',
  held: e.MERCURY_ALT_HELD ?? '',
  handoff: e.MERCURY_SPLASH_HANDOFF ?? '',
}))
const exit = args.indexOf('--exit')
process.exit(exit === -1 ? 0 : Number(args[exit + 1]))
`

const ON_A_TERMINAL = `import os, pty, sys
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
while True:
    try:
        data = os.read(fd, 65536)
    except OSError:
        break
    if not data:
        break
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`

const fakeNode = (starts: string, realNode: string): string => `#!/bin/sh
printf '%s\\n' "$*" >> "${starts}"
[ -n "$FAKE_NODE_VERSION" ] || exit 1
case "$1" in
  -p) echo "$FAKE_NODE_VERSION"; exit 0 ;;
  -v|--version) echo "v$FAKE_NODE_VERSION"; exit 0 ;;
esac
exec "${realNode}" "$@"
`

export function proveNativeAnswersAsTheShellLauncher(o: { check: Check; base: string; policy: unknown; launcher: string; supported: string }): void {
  const python = Bun.which('python3')
  if (python === null) {
    noteProofSkip('nativeLauncherDifferential', 'no python3 on PATH: the terminal forms need a pty, and this proof mints one with python3')
    return
  }
  const dir = join(o.base, 'differential app')
  const home = join(o.base, 'differential home')
  const pathDir = join(o.base, 'differential path')
  const starts = join(o.base, 'differential-node-starts.log')
  const vendored = join(dir, ...VENDORED_RUNTIME_POSIX.split('/'))
  const lay = (payload: NonNullable<Form['payload']>): void => {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    mkdirSync(home, { recursive: true })
    mkdirSync(pathDir, { recursive: true })
    writeFileSync(join(pathDir, 'node'), fakeNode(starts, process.execPath))
    chmodSync(join(pathDir, 'node'), 0o755)
    copyFileSync(o.launcher, join(dir, 'mercury'))
    writeFileSync(join(dir, 'mercury.sh'), posixLauncher(o.policy))
    for (const name of ['mercury', 'mercury.sh']) chmodSync(join(dir, name), 0o755)
    if (payload !== 'no-bundle') writeFileSync(join(dir, 'mercury.mjs'), BUNDLE)
    if (payload !== 'no-enter-screen') {
      writeFileSync(join(dir, 'splash.mjs'), '')
      writeFileSync(join(dir, 'splash-core.mjs'), '')
    }
    writeFileSync(join(dir, 'verify-artifact.mjs'), `process.stderr.write('${VERIFIER_LINE}\\n')\n`)
    if (payload === 'recorded-runtime' || payload === 'unrecorded-runtime') {
      mkdirSync(join(vendored, '..'), { recursive: true })
      writeFileSync(vendored, fakeNode(starts, process.execPath))
      chmodSync(vendored, 0o755)
    }
    if (payload === 'recorded-runtime') {
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ version: PRODUCT, runtime: { vendored: true, version: o.supported } }))
    }
  }
  const ask = (form: Form, door: 'mercury' | 'mercury.sh'): Answer => {
    rmSync(starts, { force: true })
    const env: NodeJS.ProcessEnv = {
      PATH: `${pathDir}:/usr/bin:/bin`,
      HOME: home,
      MERCURY_CONFIG_DIR: home,
      TERM: 'xterm-256color',
      FAKE_NODE_VERSION: form.nodeVersion ?? o.supported,
      ...form.env,
    }
    const command = door === 'mercury' ? [join(dir, door)] : ['sh', join(dir, door)]
    const r = form.tty
      ? spawnSync(python, ['-c', ON_A_TERMINAL, ...command, ...form.args], { cwd: o.base, env, encoding: 'utf8', timeout: 60_000, input: '' })
      : spawnSync(command[0]!, [...command.slice(1), ...form.args], { cwd: o.base, env, encoding: 'utf8', timeout: 60_000, input: '' })
    return {
      status: r.status,
      stdout: (r.stdout ?? '').replace(/\r\n/g, '\n'),
      stderr: (r.stderr ?? '').replace(/\r\n/g, '\n'),
      nodeStarts: existsSync(starts) ? readFileSync(starts, 'utf8').split('\n').filter(line => line !== '') : [],
    }
  }
  const WORDMARK_TONES: Array<Record<string, string>> = [
    { NO_COLOR: '1' },
    { FORCE_COLOR: '0' },
    { FORCE_COLOR: '' },
    { FORCE_COLOR: '2' },
    { FORCE_COLOR: '3', NO_COLOR: '1' },
    { TERM: 'dumb' },
    { TERM: 'linux' },
    { TERM: 'xterm' },
    { COLORTERM: 'truecolor' },
    { COLORTERM: '24bit', TERM: 'xterm' },
    { TERM_PROGRAM: 'iTerm.app', TERM: 'xterm' },
    { TERM_PROGRAM: 'ghostty', TERM: 'xterm' },
    { TERM: 'xterm-kitty' },
    { TERM: 'wezterm' },
    { TERM: 'screen-256color' },
  ]
  const forms: Form[] = [
    { name: 'bare, piped', args: [], verifier: 'silent' },
    { name: 'a prompt, piped', args: ['probe arg'] },
    { name: 'arguments and the exit code', args: ['a b', '--exit', '7', 'c'] },
    ...['--version', '-v', '-V', 'version'].map(ask => ({ name: `${ask} on a PATH node`, args: [ask] })),
    ...['--version', '-v', '-V', 'version'].map(ask => ({ name: `${ask} on the recorded runtime`, args: [ask], payload: 'recorded-runtime' as const })),
    { name: '--version on the recorded runtime, piped through a feature trace', args: ['--version'], payload: 'recorded-runtime', env: { MERCURY_FEATURE_TRACE: join(o.base, 'trace.tsv') } },
    { name: '--version --json on the recorded runtime', args: ['--version', '--json'], payload: 'recorded-runtime' },
    { name: '--version on a runtime the manifest does not record', args: ['--version'], payload: 'unrecorded-runtime' },
    { name: '--version with the bundle missing', args: ['--version'], payload: 'no-bundle' },
    { name: '--version with MERCURY_NODE naming no file', args: ['--version'], env: { MERCURY_NODE: join(o.base, 'no-such-node') } },
    { name: '--version on a Node below the floor', args: ['--version'], nodeVersion: '22.21.0' },
    { name: '--version on a prerelease Node', args: ['--version'], nodeVersion: '26.99.0-nightly' },
    { name: '--version on a Node that cannot run', args: ['--version'], nodeVersion: '' },
    { name: 'a verb', args: ['health'] },
    { name: '--help', args: ['--help'] },
    { name: 'install --dry-run disables the compile cache', args: ['install', '--dry-run'] },
    { name: 'install -- --dry-run keeps it', args: ['install', '--', '--dry-run'] },
    { name: "the operator's own cache folder wins", args: ['run', 'x'], env: { NODE_COMPILE_CACHE: join(o.base, 'own cache') } },
    { name: 'NODE_DISABLE_COMPILE_CACHE opts out', args: ['run', 'x'], env: { NODE_DISABLE_COMPILE_CACHE: '1' } },
    { name: 'MERCURY_HOME names the config home', args: ['run', 'x'], env: { MERCURY_CONFIG_DIR: '', MERCURY_HOME: join(o.base, 'second home') } },
    { name: 'the default config home', args: ['run', 'x'], env: { MERCURY_CONFIG_DIR: '' } },
    { name: 'no config home at all arms no cache', args: ['run', 'x'], env: { MERCURY_CONFIG_DIR: '', HOME: '' } },
    { name: 'bare on a terminal', args: [], tty: true, verifier: 'silent' },
    { name: 'a prompt on a terminal', args: ['fix (this) thing'], tty: true, verifier: 'silent' },
    { name: '--version on a terminal', args: ['--version'], tty: true, verifier: 'silent' },
    { name: 'a verb on a terminal', args: ['health'], tty: true, verifier: 'silent' },
    { name: 'a leading dash on a terminal', args: ['--rollback'], tty: true, verifier: 'silent' },
    { name: 'MERCURY_SPLASH=off on a terminal', args: [], tty: true, env: { MERCURY_SPLASH: 'off' }, verifier: 'speaks' },
    { name: 'MERCURY_NO_BANNER=1 on a terminal', args: [], tty: true, env: { MERCURY_NO_BANNER: '1' }, verifier: 'speaks' },
    { name: 'MERCURY_SPLASH=static on a terminal', args: [], tty: true, env: { MERCURY_SPLASH: 'static' }, verifier: 'speaks' },
    { name: 'no enter screen beside the launcher, on a terminal', args: [], tty: true, payload: 'no-enter-screen', verifier: 'speaks' },
    ...WORDMARK_TONES.map((tone: Record<string, string>) => ({ name: `the static wordmark under ${JSON.stringify(tone)}`, args: [], tty: true, env: { MERCURY_SPLASH: 'static', ...tone } })),
  ]
  for (const form of forms) {
    lay(form.payload ?? 'path-node')
    const shell = ask(form, 'mercury.sh')
    const native = ask(form, 'mercury')
    const same = native.status === shell.status && native.stdout === shell.stdout && native.stderr === shell.stderr
    o.check(
      `native = sh · ${form.name} · exit ${native.status}`,
      same,
      `sh ${JSON.stringify({ status: shell.status, stdout: shell.stdout.slice(0, 300), stderr: shell.stderr.slice(0, 300) })} · native ${JSON.stringify({ status: native.status, stdout: native.stdout.slice(0, 300), stderr: native.stderr.slice(0, 300) })} · the native launcher (native/windows-launcher/src) must print and exit exactly as mercury.sh does for this form`,
    )
    if (form.verifier !== undefined) {
      const spoken = (answer: Answer): number => (answer.stdout + answer.stderr).split(VERIFIER_LINE).length - 1
      const wanted = form.verifier === 'speaks' ? 1 : 0
      o.check(
        `the provenance line ${form.verifier === 'speaks' ? 'is said once, by the launcher' : 'is not said by the launcher'} · ${form.name}`,
        spoken(shell) === wanted && spoken(native) === wanted,
        `mercury.sh said it ${spoken(shell)} time(s), mercury ${spoken(native)} · the launcher runs verify-artifact.mjs --launcher only on a bare boot whose stdin and stderr are terminals and whose enter screen it does not delegate (posixLauncher in scripts/release/launcherTemplates.mjs, launch in native/windows-launcher/src/main.rs)`,
      )
    }
    const runtimeStarts = (answer: Answer): string[] => answer.nodeStarts.filter(line => !line.includes('mercury.mjs'))
    const recorded = form.payload === 'recorded-runtime'
    o.check(
      `native starts ${recorded ? 'no Node before the runtime' : 'the Node starts mercury.sh does, less the node -v a refusal asks for its words'} · ${form.name}`,
      recorded ? runtimeStarts(native).length === 0 : JSON.stringify(native.nodeStarts) === JSON.stringify(shell.nodeStarts.filter(line => line !== '-v')),
      `sh ${JSON.stringify(shell.nodeStarts)} · native ${JSON.stringify(native.nodeStarts)}`,
    )
  }
  lay('recorded-runtime')
  const answered = ask({ name: '', args: ['--version'] }, 'mercury')
  o.check('the recorded runtime: --version is answered from manifest.json with no Node start at all', answered.stdout === `Mercury ${PRODUCT}\n` && answered.nodeStarts.length === 0, JSON.stringify(answered))
  const traced = ask({ name: '', args: ['--version'], env: { MERCURY_FEATURE_TRACE: join(o.base, 'trace.tsv') } }, 'mercury')
  o.check('a feature trace sends --version through the runtime', traced.nodeStarts.length === 1 && traced.nodeStarts[0]!.endsWith('mercury.mjs --version'), JSON.stringify(traced.nodeStarts))
}
