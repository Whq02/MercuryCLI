#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { PathEntryIo, PathEntryOutcome, UserPathRead } from '../../src/platform/update-channel/installPath.js'
import { resolveLayoutRoots, type LayoutRoots } from '../../src/platform/update-channel/installLayout.js'
import { removeScratch } from '../lib/removeScratch.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { readDistCliChunks } from '../lib/copyDistChunks.ts'

const ROOT = join(import.meta.dir, '..', '..')
process.chdir(ROOT)

if (!process.env.MERCURY_PROOF_LAYOUT_SCRATCH) {
  const { realpathSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'install path ')))
  const importHome = join(scratch, 'home-import')
  const configDir = join(importHome, '.mercury')
  const localAppData = join(importHome, 'AppData', 'Local')
  const appData = join(importHome, 'AppData', 'Roaming')
  for (const d of [importHome, configDir, localAppData, appData]) mkdirSync(d, { recursive: true })
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MERCURY_PROOF_LAYOUT_SCRATCH: scratch,
    HOME: importHome,
    USERPROFILE: importHome,
    LOCALAPPDATA: localAppData,
    APPDATA: appData,
    XDG_CONFIG_HOME: join(importHome, '.config'),
    MERCURY_CONFIG_DIR: configDir,
    MERCURY_VERSIONS_DIR: join(configDir, 'versions'),
  }
  for (const k of ['MERCURY_HOME', 'HOMEDRIVE', 'HOMEPATH', 'MERCURY_USER_PATH_FILE', 'MERCURY_UPDATE_FAULT']) delete env[k]
  try {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', env })
    process.exit(child.status ?? 1)
  } finally {
    removeScratch(scratch)
  }
}

const scratch = process.env.MERCURY_PROOF_LAYOUT_SCRATCH!
for (const k of ['MERCURY_USER_PATH_FILE', 'MERCURY_UPDATE_FAULT']) delete process.env[k]
{
  const roots = resolveLayoutRoots()
  const base = resolve(scratch)
  for (const p of [roots.versionsDir, roots.binDir, roots.shimPath, ...(roots.shimSetPaths ?? [])]) {
    const rel = relative(base, resolve(p))
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
      console.log(`  [FAIL] SAFETY: resolved layout root escapes scratch: ${p}`)
      process.exit(1)
    }
  }
}

const {
  ensureBinDirOnPath,
  fishConfText,
  manualPathLine,
  parseUserPathReadOutput,
  PATH_SENTINEL,
  planBinDirOnPath,
  realPathEntryIo,
  removeBinDirFromPath,
  shGuardedLine,
  spellUnderHome,
  textNamesDir,
  userPathListsDir,
  WIN32_READ_USER_PATH_PS1,
  WIN32_USER_PATH_STORE,
  WIN32_WRITE_USER_PATH_PS1,
} = await import('../../src/platform/update-channel/installPath.js')
const { describePathOutcome, describePathRemoval } = await import('../../src/commands/verbs/installVerb.js')
const { cmdLauncher, parseEnginesNode, posixLauncher, ps1Launcher } = (await import('../release/launcherTemplates.mjs')) as {
  cmdLauncher: (p: unknown) => string
  parseEnginesNode: (range: string | undefined) => unknown
  posixLauncher: (p: unknown) => string
  ps1Launcher: (p: unknown) => string
}
const { readCompatFloor, releaseLayoutSection } = (await import('../release/payloadContract.mjs')) as {
  readCompatFloor: () => unknown
  releaseLayoutSection: (dir: string, target: string, floor: unknown) => Record<string, unknown>
}

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string; engines?: { node?: string } }
const VERSION = pkg.version
const NODE_POLICY = parseEnginesNode(pkg.engines?.node)
const IS_WIN = process.platform === 'win32'

let failures = 0
const FIX_WHERE_HINT = 'to fix, change the PATH decision in src/platform/update-channel/installPath.ts (ensureBinDirOnPath, removeBinDirFromPath), the printed lines in src/commands/verbs/installVerb.ts (describePathOutcome, describePathRemoval), or the launchers in scripts/release/launcherTemplates.mjs, whichever this check names'
const check = (name: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${cond ? '' : ` — ${detail ? `${detail} — ` : ''}${FIX_WHERE_HINT}`}`)
  if (!cond) failures++
}
const section = (title: string): void => console.log(`\n── ${title} ──`)
const count = (text: string, needle: string): number => text.split(needle).length - 1
const has = (cmd: string): boolean => spawnSync(IS_WIN ? 'where' : 'sh', IS_WIN ? [cmd] : ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0

interface FakeOpts {
  home: string
  env?: Record<string, string>
  files?: Record<string, string>
  resolve?: string | null
  userPath?: UserPathRead
  failAppend?: string
  failRead?: boolean
  failWrite?: string
  failFileWrite?: string
  failRemove?: string
  links?: string[]
  zdot?: string | null
}
function fakeIo(opts: FakeOpts) {
  const files = new Map(Object.entries(opts.files ?? {}))
  const appends: { path: string; text: string }[] = []
  const writes: { expected: string; value: string; kind: string }[] = []
  const fileWrites: string[] = []
  const removals: string[] = []
  let resolves = 0
  let zdotAsks = 0
  const io: PathEntryIo = {
    env: { PATH: '/usr/bin:/bin', ...(opts.env ?? {}) },
    home: opts.home,
    readFile: p => {
      if (opts.failRead) throw Object.assign(new Error(`EACCES: permission denied, open '${p}'`), { code: 'EACCES' })
      return files.get(p) ?? null
    },
    appendFile: (p, t) => {
      if (opts.failAppend !== undefined && p.endsWith(opts.failAppend)) {
        throw Object.assign(new Error(`EACCES: permission denied, open '${p}'`), { code: 'EACCES' })
      }
      files.set(p, (files.get(p) ?? '') + t)
      appends.push({ path: p, text: t })
    },
    writeFile: (p, t) => {
      if (opts.failFileWrite !== undefined && p.endsWith(opts.failFileWrite)) {
        throw Object.assign(new Error(`EACCES: permission denied, open '${p}'`), { code: 'EACCES' })
      }
      files.set(p, t)
      fileWrites.push(p)
    },
    removeFile: p => {
      if (opts.failRemove !== undefined && p.endsWith(opts.failRemove)) {
        throw Object.assign(new Error(`EACCES: permission denied, unlink '${p}'`), { code: 'EACCES' })
      }
      files.delete(p)
      removals.push(p)
    },
    isSymlink: p => (opts.links ?? []).includes(p),
    resolveCommand: () => {
      resolves++
      return opts.resolve ?? null
    },
    zshDotDir: () => {
      zdotAsks++
      return opts.zdot ?? null
    },
    readUserPath: () => opts.userPath ?? { state: 'failed', note: 'no store in this fixture' },
    writeUserPath: (expected, value, kind) => {
      if (opts.failWrite !== undefined) throw new Error(opts.failWrite)
      writes.push({ expected, value, kind })
    },
  }
  return { io, files, appends, writes, fileWrites, removals, resolves: () => resolves, zdotAsks: () => zdotAsks }
}

const HOME_P = '/home/sam'
const posixRoots = (home: string, binDir = join(home, '.local', 'bin')): LayoutRoots => ({
  versionsDir: join(home, '.mercury', 'versions'),
  binDir,
  shimPath: join(binDir, 'mercury'),
  shimSetPaths: [join(binDir, 'mercury')],
  isWindows: false,
})
const WIN_BIN = 'C:\\Users\\Sam\\AppData\\Local\\Mercury\\bin'
const winRoots: LayoutRoots = {
  versionsDir: 'C:\\Users\\Sam\\.mercury\\versions',
  binDir: WIN_BIN,
  shimPath: `${WIN_BIN}\\mercury.cmd`,
  shimSetPaths: [`${WIN_BIN}\\mercury.cmd`, `${WIN_BIN}\\mercury`],
  isWindows: true,
}
const P_LINE = 'export PATH="$HOME/.local/bin:$PATH"'
const P_GUARD = `${shGuardedLine('$HOME/.local/bin')}\n`
const P_MADE = `${shGuardedLine('$HOME/.local/bin', true)}\n`
const STOCK_PROFILE = 'if [ -n "$BASH_VERSION" ]; then\n    if [ -f "$HOME/.bashrc" ]; then\n        . "$HOME/.bashrc"\n    fi\nfi\nif [ -d "$HOME/.local/bin" ] ; then\n    PATH="$HOME/.local/bin:$PATH"\nfi\n'
const STOCK_BASHRC = 'case $- in\n    *i*) ;;\n      *) return;;\nesac\n'

section('§1 the POSIX decision through the seam')
if (IS_WIN) console.log('  [SKIP] §1, §1b and §1c drive the POSIX decision with POSIX paths — on a Windows host the win32 decision (§2) is the law')
else {
  const roots = posixRoots(HOME_P)
  {
    const f = fakeIo({ home: HOME_P, env: { PATH: `${HOME_P}/.local/bin/:/usr/bin:/bin`, SHELL: '/bin/zsh' }, resolve: '/usr/bin/mercury' })
    const out = ensureBinDirOnPath(roots, f.io)
    check('the folder first on this process PATH (any spelling) ⇒ on-path, no lookup, no write', out.state === 'on-path' && f.resolves() === 0 && f.appends.length === 0)
    check('the on-path line is calm', describePathOutcome(out, false, HOME_P) === `PATH: ${HOME_P}/.local/bin is already on your PATH`)
  }
  {
    const f = fakeIo({ home: HOME_P, env: { PATH: `/usr/bin:${HOME_P}/.local/bin/:/bin`, SHELL: '/bin/zsh' } })
    const out = ensureBinDirOnPath(roots, f.io)
    check('the folder later on PATH with no `mercury` ahead of it ⇒ on-path, one lookup, no write, the same calm line', out.state === 'on-path' && f.resolves() === 1 && f.appends.length === 0 && describePathOutcome(out, false, HOME_P) === `PATH: ${HOME_P}/.local/bin is already on your PATH`)
  }
  {
    const f = fakeIo({ home: HOME_P, env: { PATH: `/opt/other/bin:${HOME_P}/.local/bin:/bin`, SHELL: '/bin/zsh' }, resolve: '/opt/other/bin/mercury' })
    const out = ensureBinDirOnPath(roots, f.io)
    check(
      'another `mercury` in a folder ahead of it on PATH ⇒ on-path still and no write, and under the line stand the command the shell runs, the stable command and the fix',
      out.state === 'on-path' && f.appends.length === 0 && describePathOutcome(out, false, HOME_P) === [`PATH: ${HOME_P}/.local/bin is already on your PATH`, `the \`mercury\` your shell runs is /opt/other/bin/mercury; the stable command is ${roots.shimPath}`, `put ${HOME_P}/.local/bin ahead of it on PATH — in this terminal: ${out.line}`].join('\n'),
      describePathOutcome(out, false, HOME_P),
    )
  }
  {
    const f = fakeIo({ home: HOME_P, env: { PATH: `/usr/bin:${HOME_P}/.local/bin:/opt/other/bin`, SHELL: '/bin/zsh' }, resolve: '/opt/other/bin/mercury' })
    const plan = planBinDirOnPath(roots, f.io)
    check('a `mercury` in a folder after it on PATH, found because the stable command is not written yet, is not named: once written the stable command is found first', plan.state === 'on-path' && describePathOutcome(plan, false, HOME_P) === `PATH: ${HOME_P}/.local/bin is already on your PATH`, describePathOutcome(plan, false, HOME_P))
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/zsh' }, resolve: '/opt/other/bin/mercury' })
    const out = ensureBinDirOnPath(roots, f.io)
    check('a `mercury` that already resolves elsewhere ⇒ reachable, PATH unchanged, no write', out.state === 'reachable' && out.state === 'reachable' && out.resolved === '/opt/other/bin/mercury' && f.appends.length === 0)
    check('the reachable line says what runs and that nothing changed', describePathOutcome(out, false, HOME_P) === 'PATH: unchanged — a `mercury` command already runs from /opt/other/bin/mercury')
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/zsh' }, resolve: roots.shimPath })
    check('a lookup that lands on OUR shim counts as on-path', ensureBinDirOnPath(roots, f.io).state === 'on-path')
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/zsh' } })
    const plan = planBinDirOnPath(roots, f.io)
    check('the plan names ~/.zshrc and writes nothing', plan.state === 'would-write' && plan.targets.join() === `${HOME_P}/.zshrc` && f.appends.length === 0)
    check('the dry-run line names the act', describePathOutcome(plan, false, HOME_P) === `PATH: would add ${HOME_P}/.local/bin in ~/.zshrc`)
    const out = ensureBinDirOnPath(roots, f.io)
    check('zsh ⇒ written to ~/.zshrc, the current-shell line spelled with $HOME', out.state === 'written' && out.targets.join() === `${HOME_P}/.zshrc` && out.line === P_LINE)
    check('the file install made holds exactly the guarded line, which says that install made the file and ends with the one sentinel', f.files.get(`${HOME_P}/.zshrc`) === P_MADE && P_MADE !== P_GUARD && P_MADE.trimEnd().endsWith(`# ${PATH_SENTINEL}`) && count(P_MADE, PATH_SENTINEL) === 1 && count(P_GUARD, PATH_SENTINEL) === 1, f.files.get(`${HOME_P}/.zshrc`))
    check('the written line reads as one sentence', describePathOutcome(out, false, HOME_P) === `PATH: added ${HOME_P}/.local/bin in ~/.zshrc — open a new terminal, or run: ${P_LINE}`)
    check('the rest of this run sees the folder first on PATH', (f.io.env.PATH ?? '').startsWith(`${HOME_P}/.local/bin:`))
    const guard = shGuardedLine('$HOME/.local/bin')
    const once = spawnSync('sh', ['-c', `${guard}\nprintf '%s' "$PATH"`], { encoding: 'utf8', env: { HOME: HOME_P, PATH: '/usr/bin:/bin', MERCURY_LOCAL_PROBE_TARGETS: 'none' } }).stdout
    const twice = spawnSync('sh', ['-c', `${guard}\n${guard}\nprintf '%s' "$PATH"`], { encoding: 'utf8', env: { HOME: HOME_P, PATH: '/usr/bin:/bin', MERCURY_LOCAL_PROBE_TARGETS: 'none' } }).stdout
    check('the guarded line prepends the folder under sh', once === `${HOME_P}/.local/bin:/usr/bin:/bin`, once)
    check('the guard makes a second evaluation a no-op (sourced twice ⇒ once on PATH)', twice === once, twice)
    const zshOnce = has('zsh')
      ? spawnSync('zsh', ['-c', `${guard}\n${guard}\nprintf '%s' "$PATH"`], { encoding: 'utf8', env: { HOME: HOME_P, PATH: '/usr/bin:/bin', MERCURY_LOCAL_PROBE_TARGETS: 'none' } }).stdout
      : once
    check('the same line behaves under zsh', zshOnce === once, zshOnce)
    f.io.env.PATH = '/usr/bin:/bin'
    const again = ensureBinDirOnPath(roots, f.io)
    check('a second run ⇒ present (the sentinel), the file untouched', again.state === 'present' && f.appends.length === 1 && f.files.get(`${HOME_P}/.zshrc`) === P_MADE)
    check('the present line on a first install points at a new terminal', describePathOutcome(again, false, HOME_P) === `PATH: ~/.zshrc already names ${HOME_P}/.local/bin — open a new terminal, or run: ${P_LINE}`)
    check('the present line on a repeat install says the folder is already on PATH and gives no advice', describePathOutcome(again, false, HOME_P, true) === `PATH: ${HOME_P}/.local/bin is already on your PATH — ~/.zshrc names it`)
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/usr/local/bin/zsh' }, files: { [`${HOME_P}/.zshrc`]: 'alias ll=ls' } })
    ensureBinDirOnPath(roots, f.io)
    check('an rc without a trailing newline gets the line on its own line', f.files.get(`${HOME_P}/.zshrc`) === `alias ll=ls\n${P_GUARD}`)
  }
  for (const own of ['export PATH="$HOME/.local/bin:$PATH"\n', 'PATH=~/.local/bin:$PATH\n', `export PATH=${HOME_P}/.local/bin:$PATH\n`, 'export PATH="${HOME}/.local/bin:$PATH"\n']) {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/zsh' }, files: { [`${HOME_P}/.zshrc`]: own } })
    const out = ensureBinDirOnPath(roots, f.io)
    check(`an rc that already names the folder is left alone (${own.trim()})`, out.state === 'present' && f.appends.length === 0)
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/bash' } })
    const out = ensureBinDirOnPath(roots, f.io)
    check('bash with no profile ⇒ ~/.bashrc and ~/.profile (never a new ~/.bash_profile beside nothing else… the POSIX profile)', out.state === 'written' && out.targets.join() === `${HOME_P}/.bashrc,${HOME_P}/.profile`)
    check('both files carry the line exactly once', count(f.files.get(`${HOME_P}/.bashrc`) ?? '', PATH_SENTINEL) === 1 && count(f.files.get(`${HOME_P}/.profile`) ?? '', PATH_SENTINEL) === 1)
    check('the bash line names both files', describePathOutcome(out, false, HOME_P) === `PATH: added ${HOME_P}/.local/bin in ~/.bashrc and ~/.profile — open a new terminal, or run: ${P_LINE}`)
    f.io.env.PATH = '/usr/bin:/bin'
    const againBash = ensureBinDirOnPath(roots, f.io)
    check('a repeat with two files ⇒ present, and the repeat line names both (plural) with no advice', againBash.state === 'present' && describePathOutcome(againBash, false, HOME_P, true) === `PATH: ${HOME_P}/.local/bin is already on your PATH — ~/.bashrc and ~/.profile name it`)
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/bash' }, files: { [`${HOME_P}/.bash_profile`]: '# mine\n' } })
    const out = ensureBinDirOnPath(roots, f.io)
    check('bash with an existing ~/.bash_profile ⇒ that profile (the first bash reads)', out.state === 'written' && out.targets.join() === `${HOME_P}/.bashrc,${HOME_P}/.bash_profile`)
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/bash' }, files: { [`${HOME_P}/.profile`]: '# mine\n' } })
    const out = ensureBinDirOnPath(roots, f.io)
    check('bash with only ~/.profile ⇒ ~/.profile (a new ~/.bash_profile would silence it)', out.state === 'written' && out.targets.join() === `${HOME_P}/.bashrc,${HOME_P}/.profile` && !f.files.has(`${HOME_P}/.bash_profile`))
  }
  {
    const named = `${STOCK_BASHRC}${P_LINE}\n`
    const at = (name: string): string => `${HOME_P}/${name}`
    const tilde = (names: string[]): string => names.map(name => `~/${name}`).join(' and ')
    const cases: [what: string, had: Record<string, string>, wrote: string[]][] = [
      ['the stock ~/.profile block adds the folder at login only and ~/.bashrc does not name it', { '.profile': STOCK_PROFILE, '.bashrc': STOCK_BASHRC }, ['.bashrc']],
      ['the stock ~/.profile block and no ~/.bashrc', { '.profile': STOCK_PROFILE }, ['.bashrc']],
      ['~/.bashrc names the folder and the login file ~/.bash_profile does not', { '.bashrc': named, '.bash_profile': '# mine\n' }, ['.bash_profile']],
      ['~/.bashrc names the folder and there is no login file', { '.bashrc': named }, ['.profile']],
      ['neither bash file exists', {}, ['.bashrc', '.profile']],
      ['both bash files name the folder', { '.bashrc': named, '.profile': STOCK_PROFILE }, []],
    ]
    for (const [what, had, wrote] of cases) {
      const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/bash' }, files: Object.fromEntries(Object.entries(had).map(([name, text]) => [at(name), text])) })
      const kept = Object.keys(had).filter(name => !wrote.includes(name))
      const asHad = (names: string[]): boolean => names.every(name => f.files.get(at(name)) === had[name])
      const plan = planBinDirOnPath(roots, f.io)
      check(`${what} ⇒ the plan names ${wrote.length > 0 ? tilde(wrote) : 'no file'} and writes nothing`, (wrote.length > 0 ? plan.state === 'would-write' && plan.targets.join() === wrote.map(at).join() : plan.state === 'present') && f.appends.length === 0, `${plan.state} ${'targets' in plan ? plan.targets.join() : ''}`)
      const out = ensureBinDirOnPath(roots, f.io)
      if (wrote.length > 0) {
        check(`… ⇒ the line goes to ${tilde(wrote)}, the file a new terminal reads that did not name the folder`, out.state === 'written' && out.targets.join() === wrote.map(at).join() && wrote.every(name => f.files.get(at(name)) === (name in had ? `${had[name]}${P_GUARD}` : P_MADE)), `${out.state} ${'targets' in out ? out.targets.join() : ''}`)
        check('… the printed line names the file it wrote', describePathOutcome(out, false, HOME_P) === `PATH: added ${HOME_P}/.local/bin in ${tilde(wrote)} — open a new terminal, or run: ${P_LINE}`, describePathOutcome(out, false, HOME_P))
      } else {
        check('… ⇒ present, nothing written', out.state === 'present' && out.targets.join() === `${at('.bashrc')},${at('.profile')}` && f.appends.length === 0, out.state)
      }
      check('… a file that already names the folder is not written again', asHad(kept) && f.appends.length === wrote.length, kept.filter(name => f.files.get(at(name)) !== had[name]).join())
      f.io.env.PATH = '/usr/bin:/bin'
      const again = ensureBinDirOnPath(roots, f.io)
      check('… a second install changes nothing', again.state === 'present' && f.appends.length === wrote.length, again.state)
      const un = removeBinDirFromPath(roots, f.io)
      check('… the uninstall leaves the startup files as before the install: every file the user had byte-identical, a file install made gone', (wrote.length > 0 ? un.state === 'removed' && un.targets.join() === wrote.map(at).join() : un.state === 'absent') && asHad(Object.keys(had)) && f.files.size === Object.keys(had).length, `${un.state} ${'targets' in un ? un.targets.join() : ''} · ${[...f.files.keys()].join()}`)
    }
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/usr/bin/fish' } })
    const out = ensureBinDirOnPath(roots, f.io)
    const conf = f.files.get(`${HOME_P}/.config/fish/conf.d/mercury.fish`) ?? ''
    check('fish ⇒ its own conf.d file, fish_add_path with the contains fallback', out.state === 'written' && out.targets.join() === `${HOME_P}/.config/fish/conf.d/mercury.fish` && conf.includes('fish_add_path --path "$HOME/.local/bin"') && conf.includes('set -gx PATH "$HOME/.local/bin" $PATH') && conf.includes(PATH_SENTINEL))
    check('the fish current-shell line is fish_add_path', out.line === 'fish_add_path "$HOME/.local/bin"')
    f.io.env.PATH = '/usr/bin:/bin'
    check('a second fish run ⇒ present', ensureBinDirOnPath(roots, f.io).state === 'present' && f.appends.length === 1)
    const g = fakeIo({ home: HOME_P, env: { SHELL: '/usr/bin/fish' }, files: { [`${HOME_P}/.config/fish/config.fish`]: 'fish_add_path ~/.local/bin\n' } })
    check('a config.fish that already names the folder ⇒ present', ensureBinDirOnPath(roots, g.io).state === 'present' && g.appends.length === 0)
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/tcsh' } })
    const out = ensureBinDirOnPath(roots, f.io)
    check('an unknown shell ⇒ refused, nothing written, the exact line named', out.state === 'refused' && out.reason.includes('tcsh') && out.line === P_LINE && f.appends.length === 0)
    check('the refusal is the note, and it names the line', describePathOutcome(out, false, HOME_P) === `note: ${HOME_P}/.local/bin is not on your PATH — your shell (tcsh) has no startup file this installer knows; add it yourself: ${P_LINE}`)
    const g = fakeIo({ home: HOME_P })
    const unset = ensureBinDirOnPath(roots, g.io)
    check('SHELL unset ⇒ refused, nothing written', unset.state === 'refused' && unset.reason.includes('SHELL is not set') && g.appends.length === 0)
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/bash' }, failAppend: '.profile' })
    const out = ensureBinDirOnPath(roots, f.io)
    check('a permission failure ⇒ refused, naming the file, the error and what was already written', out.state === 'refused' && out.reason.includes('could not write ~/.profile') && out.reason.includes('EACCES') && out.reason.includes('already written: ~/.bashrc'))
    check('the PATH of this run is not extended after a refusal', !(f.io.env.PATH ?? '').includes('.local/bin'))
    const g = fakeIo({ home: HOME_P, env: { SHELL: '/bin/zsh' }, failRead: true })
    const read = ensureBinDirOnPath(roots, g.io)
    check('an unreadable startup file ⇒ refused before any write', read.state === 'refused' && read.reason.includes('could not be read') && g.appends.length === 0)
  }
  {
    const outside = posixRoots(HOME_P, '/opt/mercury/bin')
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/zsh' } })
    const out = ensureBinDirOnPath(outside, f.io)
    check('a folder outside the home is spelled absolute', out.state === 'written' && out.line === 'export PATH="/opt/mercury/bin:$PATH"' && (f.files.get(`${HOME_P}/.zshrc`) ?? '').includes('"/opt/mercury/bin:$PATH"'))
    check('spellUnderHome: under the home ⇒ $HOME, the home itself, outside ⇒ absolute, ~ on request', spellUnderHome('/home/sam/.local/bin', '/home/sam/') === '$HOME/.local/bin' && spellUnderHome('/home/sam', '/home/sam') === '$HOME' && spellUnderHome('/opt/x', '/home/sam') === '/opt/x' && spellUnderHome('/home/sam/.zshrc', '/home/sam', '~') === '~/.zshrc')
    check('textNamesDir: sentinel, absolute, $HOME, ${HOME}, ~ — and not a different folder', textNamesDir(`# ${PATH_SENTINEL}`, '/home/sam/.local/bin', HOME_P) && textNamesDir('/home/sam/.local/bin', '/home/sam/.local/bin', HOME_P) && textNamesDir('${HOME}/.local/bin', '/home/sam/.local/bin', HOME_P) && !textNamesDir('export PATH="$HOME/bin:$PATH"', '/home/sam/.local/bin', HOME_P))
  }
}

section('§1b f01: the zsh startup file lives under ZDOTDIR when the user set one')
if (!IS_WIN) {
  const roots = posixRoots(HOME_P)
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/zsh', ZDOTDIR: `${HOME_P}/.config/zsh` } })
    const out = ensureBinDirOnPath(roots, f.io)
    check('an exported ZDOTDIR ⇒ the line goes to $ZDOTDIR/.zshrc, and zsh is not asked', out.state === 'written' && out.targets.join() === `${HOME_P}/.config/zsh/.zshrc` && f.files.get(`${HOME_P}/.config/zsh/.zshrc`) === P_MADE && !f.files.has(`${HOME_P}/.zshrc`) && f.zdotAsks() === 0)
    check('the written line names the real file', describePathOutcome(out, false, HOME_P) === `PATH: added ${HOME_P}/.local/bin in ~/.config/zsh/.zshrc — open a new terminal, or run: ${P_LINE}`)
    f.io.env.PATH = '/usr/bin:/bin'
    check('a second run reads the same file ⇒ present', ensureBinDirOnPath(roots, f.io).state === 'present')
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/zsh' }, zdot: `${HOME_P}/dotfiles/zsh` })
    const out = ensureBinDirOnPath(roots, f.io)
    check('ZDOTDIR set in ~/.zshenv without export ⇒ zsh is asked once and its answer is the startup folder', out.state === 'written' && out.targets.join() === `${HOME_P}/dotfiles/zsh/.zshrc` && f.zdotAsks() === 1 && !f.files.has(`${HOME_P}/.zshrc`))
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/zsh', ZDOTDIR: 'zsh-config' }, zdot: 'nonsense output' })
    const out = ensureBinDirOnPath(roots, f.io)
    check('a ZDOTDIR that is not an absolute path (either source) is ignored ⇒ ~/.zshrc', out.state === 'written' && out.targets.join() === `${HOME_P}/.zshrc`)
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/zsh' }, zdot: null })
    const out = ensureBinDirOnPath(roots, f.io)
    check('no ZDOTDIR anywhere ⇒ ~/.zshrc as before', out.state === 'written' && out.targets.join() === `${HOME_P}/.zshrc`)
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/bash' }, zdot: `${HOME_P}/dotfiles/zsh` })
    ensureBinDirOnPath(roots, f.io)
    check('bash never asks zsh', f.zdotAsks() === 0)
  }
}

section('§1c f05: uninstall takes the PATH line back — only the line it wrote, in every file it could have written')
if (!IS_WIN) {
  const roots = posixRoots(HOME_P)
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/zsh' }, files: { [`${HOME_P}/.zshrc`]: `alias ll=ls\n${P_GUARD}export EDITOR=vi\n` } })
    const out = removeBinDirFromPath(roots, f.io)
    check('zsh: the sentinel line goes, the lines around it stay', out.state === 'removed' && out.targets.join() === `${HOME_P}/.zshrc` && f.files.get(`${HOME_P}/.zshrc`) === 'alias ll=ls\nexport EDITOR=vi\n')
    check('the removal line names the file', describePathRemoval(out, false, HOME_P) === 'removed: the PATH line in ~/.zshrc')
    check('a second removal finds nothing and says nothing', removeBinDirFromPath(roots, f.io).state === 'absent' && describePathRemoval({ state: 'absent', dir: roots.binDir }, false, HOME_P) === null)
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/bash' }, files: { [`${HOME_P}/.bashrc`]: P_GUARD, [`${HOME_P}/.profile`]: `# mine\n${P_GUARD}` } })
    const out = removeBinDirFromPath(roots, f.io)
    check('bash: both files lose the line; a file that held only the plain line is left empty, for that line does not say who made the file', out.state === 'removed' && out.targets.join() === `${HOME_P}/.bashrc,${HOME_P}/.profile` && f.files.get(`${HOME_P}/.bashrc`) === '' && f.files.get(`${HOME_P}/.profile`) === '# mine\n')
    check('the removal line names both files', describePathRemoval(out, false, HOME_P) === 'removed: the PATH line in ~/.bashrc and ~/.profile')
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/zsh' }, zdot: `${HOME_P}/dotfiles/zsh`, files: { [`${HOME_P}/dotfiles/zsh/.zshrc`]: P_GUARD } })
    const out = removeBinDirFromPath(roots, f.io)
    check('zsh under ZDOTDIR: the line is found where install wrote it', out.state === 'removed' && out.targets.join() === `${HOME_P}/dotfiles/zsh/.zshrc` && f.files.get(`${HOME_P}/dotfiles/zsh/.zshrc`) === '')
  }
  {
    const conf = `${HOME_P}/.config/fish/conf.d/mercury.fish`
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/usr/bin/fish' }, files: { [conf]: fishConfText('$HOME/.local/bin') } })
    const out = removeBinDirFromPath(roots, f.io)
    check('fish: the conf.d file install wrote is removed whole', out.state === 'removed' && out.targets.join() === conf && f.removals.join() === conf && !f.files.has(conf))
    const g = fakeIo({ home: HOME_P, env: { SHELL: '/usr/bin/fish' }, files: { [conf]: `${fishConfText('$HOME/.local/bin')}set -gx MINE 1\n` } })
    check('a conf.d file the user added to is left alone', removeBinDirFromPath(roots, g.io).state === 'absent' && g.removals.length === 0)
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/zsh' }, files: { [`${HOME_P}/.zshrc`]: 'export PATH="$HOME/.local/bin:$PATH"\n' } })
    check('a PATH line the user wrote (no sentinel) is never touched', removeBinDirFromPath(roots, f.io).state === 'absent' && f.fileWrites.length === 0)
  }
  {
    const f = fakeIo({ home: HOME_P, env: { SHELL: '/bin/zsh' }, files: { [`${HOME_P}/.zshrc`]: P_GUARD }, failFileWrite: '.zshrc' })
    const out = removeBinDirFromPath(roots, f.io)
    check('a file that cannot be written ⇒ refused, the file and the error named', out.state === 'refused' && out.reason.includes('could not write ~/.zshrc') && out.reason.includes('EACCES'))
    check('the refusal is a note that says the folder is still on PATH', describePathRemoval(out, false, HOME_P) === `note: ${HOME_P}/.local/bin is still on your PATH — ${out.reason}`)
  }
  {
    const zshrc = `${HOME_P}/.zshrc`
    const made = (shell: string, more: Partial<FakeOpts> = {}) => {
      const f = fakeIo({ home: HOME_P, env: { SHELL: shell }, ...more })
      ensureBinDirOnPath(roots, f.io)
      return f
    }
    {
      const f = made('/bin/zsh')
      const out = removeBinDirFromPath(roots, f.io)
      check('a startup file install made, holding nothing but its line, is removed with the line', out.state === 'removed' && out.targets.join() === zshrc && f.removals.join() === zshrc && !f.files.has(zshrc) && f.fileWrites.length === 0, `${out.state} · removed ${f.removals.join()} · written ${f.fileWrites.join()}`)
      check('… and the removal line reads as it did', describePathRemoval(out, false, HOME_P) === 'removed: the PATH line in ~/.zshrc')
    }
    {
      const f = made('/bin/bash')
      const out = removeBinDirFromPath(roots, f.io)
      check('bash on a home with no startup file: both files install made are removed', out.state === 'removed' && f.removals.join() === `${HOME_P}/.bashrc,${HOME_P}/.profile` && f.files.size === 0, `${out.state} · removed ${f.removals.join()}`)
    }
    {
      const f = made('/bin/zsh')
      f.files.set(zshrc, `${f.files.get(zshrc) ?? ''}export EDITOR=vi\n`)
      const out = removeBinDirFromPath(roots, f.io)
      check('a file install made that holds anything else is kept: the line goes, the rest stays', out.state === 'removed' && f.files.get(zshrc) === 'export EDITOR=vi\n' && f.removals.length === 0, `${out.state} · removed ${f.removals.join()}`)
    }
    {
      const f = made('/bin/zsh')
      f.files.set(zshrc, `\n${f.files.get(zshrc) ?? ''}\n`)
      const out = removeBinDirFromPath(roots, f.io)
      check('blank lines are nothing else: the file install made is removed', out.state === 'removed' && !f.files.has(zshrc) && f.removals.join() === zshrc, `${out.state} · removed ${f.removals.join()}`)
    }
    {
      const f = made('/bin/zsh', { files: { [zshrc]: '' } })
      check('an empty file the user had gets the plain line: install did not make it', f.files.get(zshrc) === P_GUARD, f.files.get(zshrc))
      const out = removeBinDirFromPath(roots, f.io)
      check('… and is never removed: the line goes and the file stays, empty as it was', out.state === 'removed' && f.files.get(zshrc) === '' && f.removals.length === 0, `${out.state} · removed ${f.removals.join()}`)
    }
    {
      const f = made('/bin/zsh', { failRemove: '.zshrc' })
      const out = removeBinDirFromPath(roots, f.io)
      check('a file install made that cannot be removed loses its line as before: the file is written without it', out.state === 'removed' && out.targets.join() === zshrc && f.files.get(zshrc) === '' && f.fileWrites.join() === zshrc, `${out.state === 'refused' ? out.reason : out.state} · written ${f.fileWrites.join()}`)
      check('… and the removal line reads as it did', describePathRemoval(out, false, HOME_P) === 'removed: the PATH line in ~/.zshrc')
    }
    {
      const f = made('/bin/zsh', { failRemove: '.zshrc', failFileWrite: '.zshrc' })
      const out = removeBinDirFromPath(roots, f.io)
      check('… and one that can be neither removed nor written ⇒ refused in the words of a failed write', out.state === 'refused' && out.reason.includes('could not write ~/.zshrc') && out.reason.includes('EACCES'), out.state === 'refused' ? out.reason : out.state)
    }
    {
      const f = made('/bin/zsh', { links: [zshrc] })
      const out = removeBinDirFromPath(roots, f.io)
      check('a file install made that is a link by now is the user\'s: never removed, the line goes out through it', out.state === 'removed' && f.files.get(zshrc) === '' && f.removals.length === 0 && f.fileWrites.join() === zshrc, `${out.state} · removed ${f.removals.join()} · written ${f.fileWrites.join()}`)
    }
  }
}

section('§2 the win32 decision through the seam — the law of the empty value')
{
  const STOCK = '%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps'
  const W_LINE = manualPathLine(winRoots, { env: {}, home: 'C:\\Users\\Sam' })
  check('the win32 by-hand line is the settings route, never a shell line that can wipe', W_LINE.startsWith('Settings › ') && W_LINE.endsWith(`Path › New: ${WIN_BIN}`))
  {
    const f = fakeIo({ home: 'C:\\Users\\Sam', userPath: { state: 'failed', note: 'boom' } })
    const out = ensureBinDirOnPath(winRoots, f.io)
    check('a FAILED read ⇒ refused, no write, the note carried', out.state === 'refused' && out.reason.includes('could not be read (boom)') && f.writes.length === 0)
    check('the refusal names the settings route', describePathOutcome(out, true) === `note: ${WIN_BIN} is not on your PATH — ${out.reason}; add it yourself: ${W_LINE}`)
  }
  {
    const f = fakeIo({ home: 'C:\\Users\\Sam', userPath: { state: 'absent' } })
    const out = ensureBinDirOnPath(winRoots, f.io)
    check('an ABSENT value ⇒ refused, no write', out.state === 'refused' && out.reason.includes('no value') && f.writes.length === 0)
  }
  for (const empty of ['', '   ', ';;', ' ; ']) {
    const f = fakeIo({ home: 'C:\\Users\\Sam', userPath: { state: 'ok', value: empty, kind: 'ExpandString' } })
    const out = ensureBinDirOnPath(winRoots, f.io)
    check(`an EMPTY value (${JSON.stringify(empty)}) ⇒ refused, no write — never written over`, out.state === 'refused' && out.reason.includes('empty') && f.writes.length === 0)
  }
  {
    const f = fakeIo({ home: 'C:\\Users\\Sam', env: { PATH: 'C:\\Windows\\System32;C:\\Windows' }, userPath: { state: 'ok', value: STOCK, kind: 'ExpandString' } })
    const out = ensureBinDirOnPath(winRoots, f.io)
    check('a real value ⇒ written: appended once at the end, the %VAR% spelling kept, the kind kept, compare-and-swap on the read', out.state === 'written' && out.targets.join() === WIN32_USER_PATH_STORE && f.writes.length === 1 && f.writes[0]!.expected === STOCK && f.writes[0]!.value === `${STOCK};${WIN_BIN}` && f.writes[0]!.kind === 'ExpandString')
    check('the rest of this run sees the folder at the end of PATH (the Windows order)', f.io.env.PATH === `C:\\Windows\\System32;C:\\Windows;${WIN_BIN}`)
    check('the written line reads as one sentence', describePathOutcome(out, true) === `PATH: added ${WIN_BIN} to your user PATH — open a new terminal`)
  }
  {
    const f = fakeIo({ home: 'C:\\Users\\Sam', userPath: { state: 'ok', value: 'C:\\Tools;', kind: 'String' } })
    ensureBinDirOnPath(winRoots, f.io)
    check('a trailing ; is trimmed before the append, and REG_SZ stays REG_SZ', f.writes[0]?.value === `C:\\Tools;${WIN_BIN}` && f.writes[0]?.kind === 'String')
  }
  {
    const env = { LOCALAPPDATA: 'C:\\Users\\Sam\\AppData\\Local' }
    const f = fakeIo({ home: 'C:\\Users\\Sam', env, userPath: { state: 'ok', value: `${STOCK};%LOCALAPPDATA%\\Mercury\\bin`, kind: 'ExpandString' } })
    const out = ensureBinDirOnPath(winRoots, f.io)
    check('a value that lists the folder as %LOCALAPPDATA%\\… ⇒ present, no write', out.state === 'present' && f.writes.length === 0)
    check('the present line on a first install says the user PATH lists it and points at a new terminal', describePathOutcome(out, true) === `PATH: your user PATH already lists ${WIN_BIN} — open a new terminal`)
    check('the present line on a repeat install says the folder is already on PATH and gives no advice', describePathOutcome(out, true, undefined, true) === `PATH: ${WIN_BIN} is already on your PATH — your user PATH lists it`)
    const g = fakeIo({ home: 'C:\\Users\\Sam', userPath: { state: 'ok', value: `${STOCK};c:\\users\\sam\\appdata\\local\\mercury\\BIN\\`, kind: 'ExpandString' } })
    check('a value that lists it in another case with a trailing backslash ⇒ present', ensureBinDirOnPath(winRoots, g.io).state === 'present' && g.writes.length === 0)
    check('userPathListsDir ignores empty entries and unknown %VARS%', !userPathListsDir(';%NOPE%\\x;', WIN_BIN, {}) && userPathListsDir(`x;${WIN_BIN}`, WIN_BIN, {}))
  }
  {
    const quoted = `${STOCK};"${WIN_BIN}"`
    const f = fakeIo({ home: 'C:\\Users\\Sam', userPath: { state: 'ok', value: quoted, kind: 'ExpandString' } })
    const out = ensureBinDirOnPath(winRoots, f.io)
    check('f14: a value that lists the folder in quotes ⇒ present, no second copy written', out.state === 'present' && f.writes.length === 0)
    check('f14: userPathListsDir reads quotes as spelling — plain, quoted, quoted with a trailing backslash, quoted %VAR%', userPathListsDir(`"${WIN_BIN}"`, WIN_BIN, {}) && userPathListsDir(`"${WIN_BIN}\\"`, WIN_BIN, {}) && userPathListsDir('"%LOCALAPPDATA%\\Mercury\\bin"', WIN_BIN, { LOCALAPPDATA: 'C:\\Users\\Sam\\AppData\\Local' }) && !userPathListsDir('"C:\\Other\\bin"', WIN_BIN, {}))
  }
  {
    const value = `${STOCK};${WIN_BIN};C:\\Tools;"${WIN_BIN}\\";%LOCALAPPDATA%\\Mercury\\bin`
    const f = fakeIo({ home: 'C:\\Users\\Sam', env: { LOCALAPPDATA: 'C:\\Users\\Sam\\AppData\\Local' }, userPath: { state: 'ok', value, kind: 'String' } })
    const out = removeBinDirFromPath(winRoots, f.io)
    check('f05 win32: every spelling of the folder leaves the user PATH, the other entries and the kind stay, compare-and-swap on the read', out.state === 'removed' && out.targets.join() === WIN32_USER_PATH_STORE && f.writes.length === 1 && f.writes[0]!.expected === value && f.writes[0]!.value === `${STOCK};C:\\Tools` && f.writes[0]!.kind === 'String')
    check('the removal line reads as one sentence', describePathRemoval(out, true) === `removed: ${WIN_BIN} from your user PATH`)
    const g = fakeIo({ home: 'C:\\Users\\Sam', userPath: { state: 'ok', value: STOCK, kind: 'ExpandString' } })
    check('a user PATH without the folder ⇒ absent, no write', removeBinDirFromPath(winRoots, g.io).state === 'absent' && g.writes.length === 0)
    const only = fakeIo({ home: 'C:\\Users\\Sam', userPath: { state: 'ok', value: WIN_BIN, kind: 'ExpandString' } })
    const refused = removeBinDirFromPath(winRoots, only.io)
    check('the folder as the only entry ⇒ refused (a PATH that would become empty is never written)', refused.state === 'refused' && refused.reason.includes('never written') && only.writes.length === 0)
    const failed = fakeIo({ home: 'C:\\Users\\Sam', userPath: { state: 'failed', note: 'boom' } })
    check('a failed read ⇒ refused with the note', (() => { const r = removeBinDirFromPath(winRoots, failed.io); return r.state === 'refused' && r.reason.includes('boom') })())
  }
  {
    const f = fakeIo({ home: 'C:\\Users\\Sam', userPath: { state: 'ok', value: STOCK, kind: 'ExpandString' }, failWrite: 'the user PATH changed since it was read; nothing was written' })
    const out = ensureBinDirOnPath(winRoots, f.io)
    check('a store that moved between read and write ⇒ refused with the store\'s own words', out.state === 'refused' && out.reason === 'the user PATH changed since it was read; nothing was written')
  }
  {
    const store = join(scratch, 'user-path.json')
    process.env.MERCURY_USER_PATH_FILE = store
    const io = (): PathEntryIo => ({ ...realPathEntryIo(), env: { PATH: '/usr/bin:/bin' }, home: 'C:\\Users\\Sam', resolveCommand: () => null })
    const absent = ensureBinDirOnPath(winRoots, io())
    check('the file store: no file ⇒ absent ⇒ refused, no file created', absent.state === 'refused' && !existsSync(store))
    writeFileSync(store, `${JSON.stringify({ kind: 'ExpandString', value: STOCK })}\n`)
    const written = ensureBinDirOnPath(winRoots, io())
    const after = JSON.parse(readFileSync(store, 'utf8')) as { kind: string; value: string }
    check('the file store: seeded ⇒ written in place, kind and spelling kept', written.state === 'written' && after.kind === 'ExpandString' && after.value === `${STOCK};${WIN_BIN}`)
    check('the file store: a second run ⇒ present', ensureBinDirOnPath(winRoots, io()).state === 'present')
    let moved = ''
    try {
      io().writeUserPath('stale', 'stale;x', 'ExpandString')
    } catch (e) {
      moved = e instanceof Error ? e.message : String(e)
    }
    check('the file store refuses a write whose read went stale', moved.includes('changed since it was read'))
    let empty = ''
    try {
      io().writeUserPath(after.value, '', 'ExpandString')
    } catch (e) {
      empty = e instanceof Error ? e.message : String(e)
    }
    check('the file store refuses an empty write outright', empty.includes('empty'))
    writeFileSync(store, 'not json\n')
    check('the file store: a malformed record ⇒ failed read ⇒ refused', ensureBinDirOnPath(winRoots, io()).state === 'refused')
    delete process.env.MERCURY_USER_PATH_FILE
  }
  {
    const read = WIN32_READ_USER_PATH_PS1
    const write = WIN32_WRITE_USER_PATH_PS1
    check('the reader opens HKCU\\Environment read-only and reads Path UNEXPANDED', read.includes("OpenSubKey('Environment', $false)") && read.includes('DoNotExpandEnvironmentNames'))
    check('the reader answers ABSENT / FAILED / KIND + VALUE on separate first lines', read.includes("Write-Output 'ABSENT'") && read.includes("'FAILED ") && read.includes("'KIND ' + $kind.ToString()") && read.includes("'VALUE ' + [string]$raw"))
    check('the writer takes value, expected and kind from the ENVIRONMENT, never the command text', write.includes('$env:MERCURY_PATH_EXPECTED') && write.includes('$env:MERCURY_PATH_VALUE') && write.includes('$env:MERCURY_PATH_KIND') && !write.includes('${'))
    check('the writer refuses an empty value and a moved value (case-sensitive compare) before touching the key', write.indexOf("'EMPTY ") >= 0 && write.indexOf("'EMPTY ") < write.indexOf('SetValue') && write.includes('-cne $expected') && write.indexOf("'MOVED ") >= 0 && write.indexOf("'MOVED ") < write.indexOf('SetValue'))
    check('the writer keeps the kind (ExpandString by default, String when read so)', write.includes("$key.SetValue('Path', $value, $kind)") && write.includes('RegistryValueKind]::ExpandString') && write.includes("if ($kindName -eq 'String')"))
    check('the writer broadcasts WM_SETTINGCHANGE (SendMessageTimeout, 0x1A, Environment) to every top-level window, crash-swallowed', write.includes('SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, \'Environment\'') && /try \{\n\s*Add-Type[\s\S]*?\} catch \{ \}/.test(write))
    check('the here-string closes at the start of a line', /\n'@\n/.test(write))
    check('neither block uses the $_ automatic variable ($PSItem stands in — a pasted block survives markdown)', !read.includes('$_') && !write.includes('$_'))
    check('parse: ABSENT', parseUserPathReadOutput('ABSENT\r\n').state === 'absent')
    const failed = parseUserPathReadOutput('FAILED boom\r\n')
    check('parse: FAILED carries the note', failed.state === 'failed' && failed.note === 'boom')
    const ok = parseUserPathReadOutput('KIND ExpandString\r\nVALUE %A%;B \r\n')
    check('parse: KIND + VALUE, the value byte-exact (trailing space kept, CR stripped)', ok.state === 'ok' && ok.kind === 'ExpandString' && ok.value === '%A%;B ')
    check('parse: another kind ⇒ failed (only REG_EXPAND_SZ / REG_SZ are written)', parseUserPathReadOutput('KIND Binary\r\nVALUE x\r\n').state === 'failed')
    check('parse: garbage ⇒ failed', parseUserPathReadOutput('').state === 'failed' && parseUserPathReadOutput('hello').state === 'failed')
    if (has('pwsh')) {
      const parseScript = [
        '$errs = $null',
        '$tokens = $null',
        '[System.Management.Automation.Language.Parser]::ParseFile($env:MERCURY_PS1_FILE, [ref]$tokens, [ref]$errs) | Out-Null',
        'Write-Output $errs.Count',
      ].join('\n')
      for (const [name, text] of [['reader', read], ['writer', write]] as const) {
        const file = join(scratch, `${name}.ps1`)
        writeFileSync(file, text)
        const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', parseScript], { encoding: 'utf8', env: { ...process.env, MERCURY_PS1_FILE: file }, timeout: 60_000 })
        check(`pwsh parses the ${name} block with zero errors`, r.status === 0 && r.stdout.trim() === '0', (r.stdout + r.stderr).slice(0, 200))
      }
      if (!IS_WIN) {
        const io: PathEntryIo = { ...realPathEntryIo({ powershell: () => 'pwsh' }), env: { PATH: '/usr/bin:/bin' }, home: 'C:\\Users\\Sam', resolveCommand: () => null }
        const out = ensureBinDirOnPath(winRoots, io)
        check('a real pwsh run on a host without a registry ⇒ the read fails ⇒ refused, nothing written', out.state === 'refused' && out.reason.includes('could not be read'), out.state === 'refused' ? out.reason : out.state)
      }
    } else {
      console.log('  [SKIP] pwsh is not installed here — the blocks are pinned by text only')
    }
  }
}

section('§3 the REAL bundle through the REAL launcher: a new terminal finds mercury')
if (IS_WIN) {
  console.log('  [SKIP] §3/§4 drive the POSIX launcher and POSIX shells — the cmd launcher rides windows-launcher.yml on a real ConPTY')
} else {
  const DIST = join(ROOT, 'dist')
  const unsignedPayload =
    !existsSync(join(DIST, 'manifest.json')) ||
    (JSON.parse(readFileSync(join(DIST, 'manifest.json'), 'utf8')) as { signing?: unknown }).signing === undefined
  if (!existsSync(join(DIST, 'mercury.mjs'))) {
    console.log('  [FAIL] dist/mercury.mjs absent — run bun run build.ts first')
    failures++
  } else {
    const payload = join(scratch, 'payload', 'mercury')
    mkdirSync(payload, { recursive: true })
    for (const member of ['mercury.mjs', 'manifest.json', 'splash.mjs', 'splash-core.mjs', 'verify-artifact.mjs', ...readDistCliChunks(DIST)]) cpSync(join(DIST, member), join(payload, member))
    cpSync(join(DIST, 'vendor', 'ripgrep'), join(payload, 'vendor', 'ripgrep'), { recursive: true })
    for (const pack of ['node', 'python']) {
      if (existsSync(join(DIST, 'vendor', pack))) symlinkSync(join(DIST, 'vendor', pack), join(payload, 'vendor', pack))
    }
    writeFileSync(join(payload, 'mercury'), posixLauncher(NODE_POLICY))
    writeFileSync(join(payload, 'install.sh'), '#!/bin/sh\n# fixture installer stub\n')
    for (const f of ['mercury', 'install.sh']) chmodSync(join(payload, f), 0o755)
    for (const doc of ['README-FIRST.md', 'INSTALLING.md', 'UPDATING.md', 'RELEASE-NOTES.md', 'NOTICES.md']) writeFileSync(join(payload, doc), `# fixture ${doc}\n`)
    writeFileSync(join(payload, 'mercury-vscode.vsix'), 'fixture-vsix\n')
    const manifest = JSON.parse(readFileSync(join(payload, 'manifest.json'), 'utf8')) as Record<string, unknown>
    const TARGET = process.platform === 'darwin' ? 'macos-arm64' : 'linux-x64'
    manifest.releaseLayout = releaseLayoutSection(payload, TARGET, readCompatFloor())
    writeFileSync(join(payload, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    const launcher = join(payload, 'mercury')

    const nodeBin = nodeBinPath()
    const nodeDir = join(scratch, 'nodebin')
    mkdirSync(nodeDir)
    symlinkSync(nodeBin, join(nodeDir, 'node'))
    const HERMETIC_PATH = `${nodeDir}:/usr/bin:/bin`
    const baseEnv = (home: string, shell: string, extra: Record<string, string> = {}): Record<string, string> => ({
      PATH: HERMETIC_PATH,
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: join(home, 'AppData', 'Local'),
      APPDATA: join(home, 'AppData', 'Roaming'),
      XDG_CONFIG_HOME: join(home, '.config'),
      MERCURY_CONFIG_DIR: join(home, '.mercury'),
      MERCURY_VERSIONS_DIR: join(home, '.mercury', 'versions'),
      SHELL: shell,
      CI: '1',
      TERM: 'dumb',
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_SPLASH: 'off',
      ...extra,
    })
    const run = (args: string[], home: string, shell: string, extra: Record<string, string> = {}, cmd = launcher) => {
      const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 180_000, env: baseEnv(home, shell, extra) })
      return { code: r.status ?? -1, stdout: r.stdout ?? '', stderr: r.stderr ?? '', all: `${r.stdout ?? ''}${r.stderr ?? ''}` }
    }
    const newShellRun = (shell: string, flags: string, home: string, command: string) =>
      spawnSync(shell, [flags, '-c', command], { encoding: 'utf8', timeout: 60_000, env: { HOME: home, PATH: HERMETIC_PATH, TERM: 'dumb', MERCURY_NODE: nodeBin, MERCURY_LOCAL_PROBE_TARGETS: 'none' } })
    const newShell = (shell: string, flags: string, home: string, command = 'command -v mercury'): string =>
      (newShellRun(shell, flags, home, command).stdout ?? '').trim().split('\n').pop() ?? ''
    const home = (name: string): string => {
      const h = join(scratch, `home-${name}`)
      mkdirSync(h, { recursive: true })
      return h
    }

    if (unsignedPayload) {
      console.log(`  [SKIP] §3/§4 install-activation need a signed payload — this build has no manifest signing block (the hosted build is unsigned by design; the release job signs). The product unsigned-payload refusal stays the product's own contract and is unchanged.`)
    } else {
    {
      const h = home('zsh')
      const bin = join(h, '.local', 'bin')
      const r = run(['install'], h, '/bin/zsh')
      check('install from the archive launcher exits 0', r.code === 0, r.all.slice(0, 400))
      check('install says it added the folder in ~/.zshrc and names the current-shell line', r.stdout.includes(`PATH: added ${bin} in ~/.zshrc — open a new terminal, or run: ${P_LINE}`), r.stdout)
      check('the old moot note is gone', !r.stdout.includes('to your PATH to use'))
      const zshrc = existsSync(join(h, '.zshrc')) ? readFileSync(join(h, '.zshrc'), 'utf8') : ''
      check('~/.zshrc holds exactly the one guarded line', zshrc === P_MADE)
      check('the line names the stable folder, never a version directory', zshrc.includes('$HOME/.local/bin') && !zshrc.includes('versions'))
      if (has('zsh')) {
        check('a NEW interactive login zsh finds mercury (the stable command)', newShell('zsh', '-il', h) === join(bin, 'mercury'), newShell('zsh', '-il', h))
        const v = newShellRun('zsh', '-il', h, 'mercury --version')
        check('… and it answers --version through the shim', (v.stdout ?? '').includes(VERSION), `exit ${v.status}: ${(v.stdout ?? '') + (v.stderr ?? '')}`.slice(0, 400))
      } else console.log('  [SKIP] zsh is not installed here')
      const again = run(['install'], h, '/bin/zsh')
      check('the second install writes nothing and says the folder is already on PATH (~/.zshrc names it)', again.code === 0 && again.stdout.includes(`PATH: ${bin} is already on your PATH — ~/.zshrc names it`) && readFileSync(join(h, '.zshrc'), 'utf8') === zshrc, again.stdout)
      check('the second install gives no new-terminal advice', !again.stdout.includes('open a new terminal'), again.stdout)
    }
    {
      const h = home('bash')
      const bin = join(h, '.local', 'bin')
      const r = run(['install'], h, '/bin/bash')
      check('bash: install writes ~/.bashrc and ~/.profile', r.code === 0 && r.stdout.includes(`PATH: added ${bin} in ~/.bashrc and ~/.profile`), r.stdout)
      check('each carries the line once', count(readFileSync(join(h, '.bashrc'), 'utf8'), PATH_SENTINEL) === 1 && count(readFileSync(join(h, '.profile'), 'utf8'), PATH_SENTINEL) === 1)
      check('a NEW interactive login bash finds mercury (via the profile)', newShell('bash', '-il', h) === join(bin, 'mercury'), newShell('bash', '-il', h))
      check('a NEW interactive non-login bash finds mercury (via ~/.bashrc)', newShell('bash', '-i', h) === join(bin, 'mercury'), newShell('bash', '-i', h))
    }
    if (has('fish')) {
      const h = home('fish')
      const bin = join(h, '.local', 'bin')
      const r = run(['install'], h, '/usr/bin/fish')
      check('fish: install writes its conf.d file', r.code === 0 && r.stdout.includes('conf.d/mercury.fish'), r.stdout)
      check('a NEW login fish finds mercury', newShell('fish', '-l', h) === join(bin, 'mercury'), newShell('fish', '-l', h))
    } else console.log('  [SKIP] fish is not installed here — the fish file is pinned through the seam (§1)')
    {
      const h = home('dry')
      const bin = join(h, '.local', 'bin')
      const r = run(['install', '--dry-run'], h, '/bin/zsh')
      check('--dry-run names the PATH act it would perform and writes nothing', r.code === 0 && r.stdout.includes(`PATH: would add ${bin} in ~/.zshrc`) && !existsSync(join(h, '.zshrc')), r.stdout)
      const j = run(['install', '--json'], h, '/bin/zsh')
      const parsed = JSON.parse(j.stdout) as { path?: PathEntryOutcome; binDirOnPath?: boolean }
      check('--json carries the outcome (state, dir, targets, line) and the untouched binDirOnPath observation', j.code === 0 && parsed.path?.state === 'written' && parsed.path.dir === bin && parsed.path.targets.join() === join(h, '.zshrc') && parsed.path.line === P_LINE && parsed.binDirOnPath === false, j.stdout.slice(0, 300))
    }
    {
      const h = home('tcsh')
      const bin = join(h, '.local', 'bin')
      const r = run(['install'], h, '/bin/tcsh')
      check('an unknown shell: the note names the folder, the reason and the exact line; nothing written', r.code === 0 && r.stdout.includes(`note: ${bin} is not on your PATH — your shell (tcsh) has no startup file this installer knows; add it yourself: ${P_LINE}`) && !existsSync(join(h, '.profile')) && !existsSync(join(h, '.zshrc')), r.stdout)
    }
    {
      const h = home('onpath')
      const bin = join(h, '.local', 'bin')
      mkdirSync(bin, { recursive: true })
      const r = run(['install'], h, '/bin/zsh', { PATH: `${bin}:${HERMETIC_PATH}` })
      check('a folder already on PATH ⇒ "already on your PATH", no startup file touched', r.code === 0 && r.stdout.includes(`PATH: ${bin} is already on your PATH`) && !existsSync(join(h, '.zshrc')), r.stdout)
    }
    {
      const h = home('reach')
      const other = join(scratch, 'otherbin')
      mkdirSync(other, { recursive: true })
      writeFileSync(join(other, 'mercury'), '#!/bin/sh\necho other\n')
      chmodSync(join(other, 'mercury'), 0o755)
      const r = run(['install'], h, '/bin/zsh', { PATH: `${other}:${HERMETIC_PATH}` })
      check('a `mercury` that already resolves (another launcher\'s hand-over) ⇒ PATH unchanged, no note, nothing written', r.code === 0 && r.stdout.includes(`PATH: unchanged — a \`mercury\` command already runs from ${join(other, 'mercury')}`) && !r.stdout.includes('note: ') && !existsSync(join(h, '.zshrc')), r.stdout)
    }
    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
      const h = home('readonly')
      writeFileSync(join(h, '.zshrc'), '# locked\n')
      chmodSync(join(h, '.zshrc'), 0o444)
      const r = run(['install'], h, '/bin/zsh')
      check('an unwritable ~/.zshrc ⇒ the note names the file, the error and the line; the install itself succeeds', r.code === 0 && r.stdout.includes('note: ') && r.stdout.includes('could not write ~/.zshrc') && r.stdout.includes('EACCES') && r.stdout.includes(`add it yourself: ${P_LINE}`) && r.stdout.includes('installed: '), r.stdout)
      check('the locked file is byte-identical', readFileSync(join(h, '.zshrc'), 'utf8') === '# locked\n')
      chmodSync(join(h, '.zshrc'), 0o644)
    } else console.log('  [SKIP] running as root — a read-only file is writable, the permission arm is pinned through the seam (§1)')

    section('§4 the launchers: ONE provenance line per session, and the terminal reaches the runtime')
    if (!has('python3')) {
      console.log('  [SKIP] python3 is not installed here — the PTY legs need it; the gate is pinned by text below')
    } else {
      const PTY_PY = [
        'import os, pty, select, sys',
        'argv = sys.argv[1:]',
        'pid, fd = pty.fork()',
        'if pid == 0:',
        '    os.execvp(argv[0], argv)',
        'out = b""',
        'while True:',
        '    ready, _, _ = select.select([fd], [], [], 120)',
        '    if fd not in ready:',
        '        out += b"[pty] timed out"',
        '        break',
        '    try:',
        '        data = os.read(fd, 65536)',
        '    except OSError:',
        '        break',
        '    if not data:',
        '        break',
        '    out += data',
        '_, status = os.waitpid(pid, 0)',
        'sys.stdout.buffer.write(out)',
        'sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128)',
      ].join('\n')
      const ptyRun = (argv: string[], env: Record<string, string>): { out: string; code: number } => {
        const r = spawnSync('python3', ['-c', PTY_PY, ...argv], { encoding: 'utf8', timeout: 180_000, env: { ...env, PYTHONIOENCODING: 'utf8' } })
        return { out: `${r.stdout ?? ''}${r.stderr ?? ''}`, code: r.status ?? -1 }
      }
      const PROVENANCE = 'mercury: provenance'
      {
        const h = home('pty')
        const bin = join(h, '.local', 'bin')
        const installed = ptyRun([launcher, 'install'], baseEnv(h, '/bin/zsh'))
        check('a real `install` under a PTY prints NO provenance line (it printed one per launcher boot before)', installed.code === 0 && installed.out.includes('installed: ') && count(installed.out, PROVENANCE) === 0, installed.out.slice(0, 300))
        const version = ptyRun([join(bin, 'mercury'), '--version'], baseEnv(h, '/bin/zsh'))
        check('the stable command answering --version under a PTY prints NO provenance line (a first run read it twice before)', version.code === 0 && version.out.includes(VERSION) && count(version.out, PROVENANCE) === 0, version.out.slice(0, 300))
      }
      {
        const fake = join(scratch, 'fake-node')
        const log = join(scratch, 'fake-node.log')
        writeFileSync(fake, ['#!/bin/sh', `case "$1" in -p) exec "${nodeBin}" "$@" ;; esac`, `if [ -t 0 ] && [ -t 1 ] && [ -t 2 ]; then t=tty; else t=notty; fi`, `printf '%s|%s\\n' "$t" "$*" >> "${log}"`, 'exit 0', ''].join('\n'))
        chmodSync(fake, 0o755)
        const h = home('fake')
        const drive = (args: string[], pty: boolean): string[] => {
          writeFileSync(log, '')
          const env = baseEnv(h, '/bin/zsh', { MERCURY_NODE: fake })
          if (pty) ptyRun([launcher, ...args], env)
          else spawnSync(launcher, args, { encoding: 'utf8', timeout: 60_000, env })
          return readFileSync(log, 'utf8').split('\n').filter(l => l !== '')
        }
        const bare = drive([], true)
        const verifyLines = bare.filter(l => l.includes('verify-artifact.mjs --launcher'))
        const bootLine = bare.find(l => l.includes('mercury.mjs'))
        check('a bare interactive boot runs the provenance verify exactly ONCE, before the boot line', verifyLines.length === 1 && bootLine !== undefined && bare.indexOf(verifyLines[0]!) < bare.indexOf(bootLine), bare.join(' / '))
        check('the boot line inherits the terminal (stdin, stdout and stderr are the PTY)', bootLine?.startsWith('tty|') === true, bootLine)
        check('a prompt argument (a takeover) keeps the line', drive(['fix it'], true).filter(l => l.includes('verify-artifact.mjs')).length === 1)
        for (const [label, args] of [['a verb (health)', ['health']], ['a verb (update --check)', ['update', '--check']], ['a dash-first flag (--continue)', ['--continue']], ['--version', ['--version']], ['run', ['run', 'hi']]] as const) {
          const lines = drive([...args], true)
          check(`${label} under a PTY runs no provenance verify`, lines.filter(l => l.includes('verify-artifact.mjs')).length === 0 && lines.some(l => l.includes('mercury.mjs')), lines.join(' / '))
        }
        const piped = drive([], false)
        check('a piped bare boot runs no provenance verify (byte-clean automation)', piped.filter(l => l.includes('verify-artifact.mjs')).length === 0 && piped.some(l => l.startsWith('notty|') && l.includes('mercury.mjs')), piped.join(' / '))
      }
    }
    {
      const posix = posixLauncher(NODE_POLICY)
      const cmd = cmdLauncher(NODE_POLICY)
      const ps1 = ps1Launcher(NODE_POLICY)
      check('POSIX: the bare-boot decision is computed BEFORE the verify and gates it', posix.indexOf('MERCURY_TAKEOVER=1') !== -1 && posix.indexOf('MERCURY_TAKEOVER=1') < posix.indexOf('verify-artifact.mjs" --launcher') && posix.includes('[ "$MERCURY_TAKEOVER" = "1" ] && [ -t 0 ] && [ -t 2 ] && [ -f "$dir/verify-artifact.mjs" ]'))
      check('POSIX: the decision is computed once (one assignment, one verb case)', count(posix, 'MERCURY_TAKEOVER=1') === 1 && count(posix, '-*) MERCURY_TAKEOVER=0 ;;') === 1)
      check('cmd: the bare-boot decision precedes and gates the verify', cmd.indexOf('set "MERCURY_TAKEOVER=1"') >= 0 && cmd.indexOf('set "MERCURY_TAKEOVER=1"') < cmd.indexOf('verify-artifact.mjs" --launcher') && cmd.includes('if "%MERCURY_TAKEOVER%"=="1" if exist "%DIR%verify-artifact.mjs"') && count(cmd, 'set "MERCURY_TAKEOVER=1"') === 1)
      check('PS1: the takeover verdict gates the verify', ps1.indexOf('$takeover = $true') >= 0 && ps1.indexOf('$takeover = $true') < ps1.indexOf("'verify-artifact.mjs') --launcher") && ps1.includes("if ($takeover -and $interactive -and (Test-Path (Join-Path $dir 'verify-artifact.mjs')))"))
      check('the boot line forwards the terminal untouched (no redirection on the runtime line)', posix.includes('exec "$node_bin" "$dir/mercury.mjs" "$@"\n') && cmd.includes('"%NODEBIN%" "%DIR%mercury.mjs" %*\r\n') && ps1.includes("& $nodeBin (Join-Path $dir 'mercury.mjs') @args\n"))
      check('POSIX execs the runtime (one process: a signal to the launcher pid reaches the run, ctrl+z hands the terminal back)', posix.includes('exec "$node_bin" "$dir/mercury.mjs" "$@"\n') && !posix.includes('"$node_bin" "$dir/mercury.mjs" "$@"\nrt=$?'))
    }
    }

    section('§3b f01 · f05: the zsh startup file under ZDOTDIR, and uninstall takes the PATH line back (the real bundle, --allow-unsigned)')
    {
      const h = home('zdot')
      const bin = join(h, '.local', 'bin')
      const zdot = join(h, '.config', 'zsh')
      mkdirSync(zdot, { recursive: true })
      writeFileSync(join(h, '.zshenv'), `ZDOTDIR=${JSON.stringify(zdot)}\n`)
      const r = run(['install', '--allow-unsigned'], h, '/bin/zsh')
      check('f01: with ZDOTDIR set in ~/.zshenv (not exported), install writes $ZDOTDIR/.zshrc and names it', r.code === 0 && r.stdout.includes(`PATH: added ${bin} in ~/.config/zsh/.zshrc`) && existsSync(join(zdot, '.zshrc')) && !existsSync(join(h, '.zshrc')), r.stdout.slice(0, 600))
      check('f01: $ZDOTDIR/.zshrc holds exactly the one guarded line', readFileSync(join(zdot, '.zshrc'), 'utf8') === P_MADE)
      if (has('zsh')) check('f01: a NEW interactive login zsh (reading ~/.zshenv) finds mercury', newShell('zsh', '-il', h) === join(bin, 'mercury'), newShell('zsh', '-il', h))
      const exported = home('zdot-exported')
      const exportedDot = join(exported, 'dotfiles', 'zsh')
      const e = run(['install', '--allow-unsigned'], exported, '/bin/zsh', { ZDOTDIR: exportedDot })
      check('f01: an exported ZDOTDIR is the startup folder, created when absent', e.code === 0 && e.stdout.includes(`PATH: added ${join(exported, '.local', 'bin')} in ~/dotfiles/zsh/.zshrc`) && readFileSync(join(exportedDot, '.zshrc'), 'utf8') === P_MADE, e.stdout.slice(0, 600))
      const un = run(['install', '--uninstall'], h, '/bin/zsh', {}, join(bin, 'mercury'))
      check('f05: uninstall removes the PATH line it wrote, and with it the file install had made, and says so', un.code === 0 && un.stdout.includes('removed: the PATH line in ~/.config/zsh/.zshrc') && !existsSync(join(zdot, '.zshrc')), un.stdout)
      check('f05: the stable command and the versions are gone with it', !existsSync(join(bin, 'mercury')) && !existsSync(join(h, '.mercury', 'versions')))
      const again = run(['install', '--uninstall'], h, '/bin/zsh')
      check('f05: a second uninstall has no PATH line to remove and says nothing about PATH', again.code === 0 && !again.stdout.includes('PATH'), again.stdout)
    }
    {
      const h = home('bash-uninstall')
      const bin = join(h, '.local', 'bin')
      writeFileSync(join(h, '.profile'), '# mine\nexport EDITOR=vi\n')
      const r = run(['install', '--allow-unsigned'], h, '/bin/bash')
      check('bash: install writes ~/.bashrc and the existing ~/.profile', r.code === 0 && r.stdout.includes(`PATH: added ${bin} in ~/.bashrc and ~/.profile`), r.stdout.slice(0, 400))
      const un = run(['install', '--uninstall'], h, '/bin/bash', {}, join(bin, 'mercury'))
      check('f05: uninstall takes the line out of both files, keeps the user\'s own lines and removes the ~/.bashrc install had made', un.code === 0 && un.stdout.includes('removed: the PATH line in ~/.bashrc and ~/.profile') && readFileSync(join(h, '.profile'), 'utf8') === '# mine\nexport EDITOR=vi\n' && !existsSync(join(h, '.bashrc')), un.stdout)
    }
    {
      const h = home('stock-ubuntu')
      const bin = join(h, '.local', 'bin')
      writeFileSync(join(h, '.profile'), STOCK_PROFILE)
      writeFileSync(join(h, '.bashrc'), STOCK_BASHRC)
      const r = run(['install', '--allow-unsigned'], h, '/bin/bash')
      check('the stock Ubuntu and Debian files: install writes ~/.bashrc alone and names it', r.code === 0 && r.stdout.includes(`PATH: added ${bin} in ~/.bashrc — open a new terminal, or run: ${P_LINE}`) && readFileSync(join(h, '.bashrc'), 'utf8') === `${STOCK_BASHRC}${P_GUARD}` && readFileSync(join(h, '.profile'), 'utf8') === STOCK_PROFILE, r.stdout.slice(0, 600))
      check('a NEW terminal of the same session (a non-login interactive bash, the PATH the install ran on) finds mercury', newShell('bash', '-i', h) === join(bin, 'mercury'), newShell('bash', '-i', h))
      const un = run(['install', '--uninstall'], h, '/bin/bash', {}, join(bin, 'mercury'))
      check('uninstall: both files read as before the install', un.code === 0 && un.stdout.includes('removed: the PATH line in ~/.bashrc') && readFileSync(join(h, '.bashrc'), 'utf8') === STOCK_BASHRC && readFileSync(join(h, '.profile'), 'utf8') === STOCK_PROFILE, un.stdout)
    }
    {
      const h = home('login-bash')
      const bin = join(h, '.local', 'bin')
      const named = `${STOCK_BASHRC}${P_LINE}\n`
      writeFileSync(join(h, '.bashrc'), named)
      writeFileSync(join(h, '.bash_profile'), 'export EDITOR=vi\n')
      const r = run(['install', '--allow-unsigned'], h, '/bin/bash')
      check('~/.bashrc names the folder and ~/.bash_profile does not read it: install writes ~/.bash_profile alone and names it', r.code === 0 && r.stdout.includes(`PATH: added ${bin} in ~/.bash_profile — open a new terminal, or run: ${P_LINE}`) && readFileSync(join(h, '.bash_profile'), 'utf8') === `export EDITOR=vi\n${P_GUARD}` && readFileSync(join(h, '.bashrc'), 'utf8') === named, r.stdout.slice(0, 600))
      check('a NEW login bash (what Terminal and iTerm open on macOS) finds mercury', newShell('bash', '-il', h) === join(bin, 'mercury'), newShell('bash', '-il', h))
    }
    {
      const h = home('made-zshrc')
      const bin = join(h, '.local', 'bin')
      const r = run(['install', '--allow-unsigned'], h, '/bin/zsh')
      check('a home with no ~/.zshrc: install makes one holding its line', r.code === 0 && readFileSync(join(h, '.zshrc'), 'utf8') === P_MADE, r.stdout.slice(0, 400))
      const un = run(['install', '--uninstall'], h, '/bin/zsh', {}, join(bin, 'mercury'))
      check('… and the uninstall removes the file with the line: the home has no ~/.zshrc again', un.code === 0 && un.stdout.includes('removed: the PATH line in ~/.zshrc') && !existsSync(join(h, '.zshrc')), un.stdout)
    }
    {
      const h = home('linked-zshrc')
      const bin = join(h, '.local', 'bin')
      const kept = join(h, 'dotfiles', 'zshrc')
      const r = run(['install', '--allow-unsigned'], h, '/bin/zsh')
      mkdirSync(join(h, 'dotfiles'))
      renameSync(join(h, '.zshrc'), kept)
      symlinkSync(kept, join(h, '.zshrc'))
      const un = run(['install', '--uninstall'], h, '/bin/zsh', {}, join(bin, 'mercury'))
      const linked = existsSync(kept) && lstatSync(join(h, '.zshrc'), { throwIfNoEntry: false })?.isSymbolicLink() === true
      check('a ~/.zshrc the user has since made a link to their own file is never removed: the line goes out of that file and the link stays', r.code === 0 && un.code === 0 && linked && readFileSync(kept, 'utf8') === '', un.stdout)
    }
  }
}

console.log(`\n${failures === 0 ? '✅' : '❌'} prove-install-path: ${failures === 0 ? 'all checks passed' : `${failures} check(s) FAILED`}`)
if (statSync(scratch).isDirectory() && failures === 0) {
  removeScratch(scratch)
}
process.exit(failures === 0 ? 0 : 1)
