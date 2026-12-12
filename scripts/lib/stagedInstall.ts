import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { writeShimSet } from '../../src/platform/update-channel/installLayout.ts'
import { distBuildInputs } from './distProvenance.ts'
import { hostLauncher } from './hostLauncher.ts'

const { parseEnginesNode, posixLauncher } = (await import('../release/launcherTemplates.mjs')) as {
  parseEnginesNode: (range: string | undefined) => unknown
  posixLauncher: (policy: unknown) => string
}

const TREE = resolve(import.meta.dir, '..', '..')
const DIST = join(TREE, 'dist')
const DEAD_ADDRESS = 'http://127.0.0.1:1'

export type StagedInstall = {
  kind: 'source' | 'release'
  userHome: string
  home: string
  bin: string
  command: string
  bundle: string
  env: NodeJS.ProcessEnv
}

export function stageBuild(dir: string, built: string | undefined): void {
  if (built === undefined) {
    if (!existsSync(join(DIST, 'mercury.mjs'))) throw new Error(`${join(DIST, 'mercury.mjs')} is absent: run \`bun run build.ts\` in ${TREE}, then run this proof again`)
    const inputs = distBuildInputs(TREE)
    if (inputs.stale) throw new Error(`${inputs.line}: build first (\`bun run build.ts\` in ${TREE}), then run this proof again`)
  }
  const dist = built ?? DIST
  mkdirSync(dir, { recursive: true })
  for (const name of readdirSync(dist)) {
    if (statSync(join(dist, name)).isDirectory()) symlinkSync(join(dist, name), join(dir, name), 'junction')
    else copyFileSync(join(dist, name), join(dir, name), constants.COPYFILE_FICLONE)
  }
}

function executable(path: string, text: string): void {
  writeFileSync(path, text)
  chmodSync(path, 0o755)
}

export function stageInstall(kind: 'source' | 'release', userHome: string, built?: string): StagedInstall {
  const windows = process.platform === 'win32'
  if (windows && kind === 'source') throw new Error('stageInstall stages the source deploy for macOS and Linux only; on Windows it stages the release install')
  const home = join(userHome, '.mercury')
  const envWith = (bin: string): NodeJS.ProcessEnv => ({
    PATH: `${bin}${delimiter}${process.env.PATH ?? '/usr/bin:/bin'}`,
    HOME: userHome,
    TERM: 'dumb',
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_UPDATE_API_BASE_URL: DEAD_ADDRESS,
    ANTHROPIC_BASE_URL: DEAD_ADDRESS,
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
  })
  const launcher = hostLauncher()
  if (launcher.state !== 'built') throw new Error(launcher.skip)
  if (kind === 'source') {
    const runtime = join(home, 'runtime')
    const bin = join(home, 'bin')
    stageBuild(join(runtime, 'builds', 'staged'), built)
    writeFileSync(join(runtime, 'builds', 'staged', 'runtime-manifest.json'), `${JSON.stringify({ schema: 1, dirty: false })}\n`)
    copyFileSync(launcher.path, join(runtime, 'builds', 'staged', 'mercury'))
    symlinkSync(join('builds', 'staged'), join(runtime, 'current'))
    mkdirSync(bin, { recursive: true })
    symlinkSync(join('..', 'runtime', 'current', 'mercury'), join(bin, 'mercury'))
    return { kind, userHome, home, bin, command: join(bin, 'mercury'), bundle: join(runtime, 'current', 'mercury.mjs'), env: envWith(bin) }
  }
  const { version } = JSON.parse(readFileSync(join(built ?? DIST, 'manifest.json'), 'utf8')) as { version: string }
  const { engines } = JSON.parse(readFileSync(join(TREE, 'package.json'), 'utf8')) as { engines?: { node?: string } }
  const versionsDir = join(home, 'versions')
  stageBuild(join(versionsDir, version), built)
  if (windows) {
    const local = join(userHome, 'AppData', 'Local')
    const bin = join(local, 'Mercury', 'bin')
    copyFileSync(launcher.path, join(versionsDir, version, 'mercury.exe'))
    writeFileSync(join(versionsDir, 'current.txt'), `${version}\n`)
    mkdirSync(bin, { recursive: true })
    copyFileSync(launcher.path, join(bin, 'mercury.exe'))
    return { kind, userHome, home, bin, command: join(bin, 'mercury.exe'), bundle: join(versionsDir, version, 'mercury.mjs'), env: { ...envWith(bin), USERPROFILE: userHome, LOCALAPPDATA: local } }
  }
  const bin = join(userHome, '.local', 'bin')
  if (process.platform === 'darwin') {
    executable(join(versionsDir, version, 'mercury'), posixLauncher(parseEnginesNode(engines?.node)))
    copyFileSync(launcher.path, join(versionsDir, version, 'mercury-native'))
  } else {
    copyFileSync(launcher.path, join(versionsDir, version, 'mercury'))
  }
  writeFileSync(join(versionsDir, 'current.txt'), `${version}\n`)
  writeShimSet({ versionsDir, binDir: bin, shimPath: join(bin, 'mercury'), isWindows: false })
  return { kind, userHome, home, bin, command: join(bin, 'mercury'), bundle: join(versionsDir, version, 'mercury.mjs'), env: envWith(bin) }
}
