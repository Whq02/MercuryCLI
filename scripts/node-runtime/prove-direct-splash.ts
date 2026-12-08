#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve, dirname } from 'node:path'
// @ts-ignore -- untyped .mjs module
import { parseEnginesNode, posixLauncher } from '../release/launcherTemplates.mjs'
import { copyDistCli } from '../lib/copyDistChunks.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
process.chdir(ROOT)

const { resolveProofHome } = await import('../lib/proofHome.ts')
const { vshotBudgetMs } = await import('../lib/captureDriver.ts')
const { vendoredNodeIn } = await import('../lib/vendoredNode.ts')
const {
  applySplashExit,
  decideDirectSplash,
  resolveSplashAsset,
  SPLASH_ABNORMAL_HEAL,
  SPLASH_CORE,
  SPLASH_DRIVER,
  SPLASH_EXIT,
  shellExitCodeOf,
} = await import('../../src/platform/substrate/directSplash.ts')

let failures = 0
let sectionFailHint = ''
const check = (name: string, cond: boolean, detail = ''): void => {
  if (cond) console.log(`  [PASS] ${name}`)
  else {
    failures++
    const hintText = sectionFailHint ? `fix: ${sectionFailHint}` : ''
    const tail = [detail, hintText].filter(s => s !== '').join(' · ')
    console.log(`  [FAIL] ${name}${tail ? ` — ${tail}` : ''}`)
  }
}
const section = (s: string): void => console.log(`\n── ${s} ──`)

const BIN = join(ROOT, 'dist', 'mercury.mjs')
const BLOCK = join(ROOT, 'assets', 'splash', 'launcher-action-block.sh')

section('§1 the takeover gate — the bare line on two TTYs, nothing else')
sectionFailHint = 'change decideDirectSplash in src/platform/substrate/directSplash.ts so the skip reason matches this line'
{
  const tty = { stdinTTY: true, stdoutTTY: true }
  const env = {}
  check('bare + both TTYs ⇒ run', decideDirectSplash({ args: [], delegated: false, ...tty, env }).run === true)
  const skip = (args: string[], e: Record<string, string>, t = tty, delegated = false): string => {
    const d = decideDirectSplash({ args, delegated, ...t, env: e })
    return d.run ? 'run' : d.reason
  }
  check('a positional prompt is a journey ⇒ argv', skip(['fix the tests'], {}) === 'argv')
  check('--continue is a journey ⇒ argv', skip(['--continue'], {}) === 'argv')
  check('--resume is a journey ⇒ argv', skip(['--resume'], {}) === 'argv')
  check('a verb is a journey ⇒ argv', skip(['health'], {}) === 'argv')
  check('run ⇒ argv', skip(['run', 'hi'], {}) === 'argv')
  check('--help / --version ⇒ argv', skip(['--help'], {}) === 'argv' && skip(['--version'], {}) === 'argv')
  check('any flag at all ⇒ argv (the dash law)', skip(['--chat'], {}) === 'argv' && skip(['--rollback'], {}) === 'argv')
  check('stdout not a TTY ⇒ not-a-tty', skip([], {}, { stdinTTY: true, stdoutTTY: false }) === 'not-a-tty')
  check('stdin not a TTY ⇒ not-a-tty', skip([], {}, { stdinTTY: false, stdoutTTY: true }) === 'not-a-tty')
  check('a launcher handoff marker ⇒ launcher-handed-over (never two splashes)', skip([], { MERCURY_SPLASH_HANDOFF: '1' }) === 'launcher-handed-over')
  check('a launcher hold marker alone ⇒ launcher-handed-over', skip([], { MERCURY_ALT_HELD: '1' }) === 'launcher-handed-over')
  check('MERCURY_SPLASH=off ⇒ splash-off', skip([], { MERCURY_SPLASH: 'off' }) === 'splash-off')
  check('MERCURY_SPLASH=static ⇒ splash-static (the launchers never run the asset in that mode)', skip([], { MERCURY_SPLASH: 'static' }) === 'splash-static')
  check('MERCURY_NO_BANNER=1 ⇒ no-banner', skip([], { MERCURY_NO_BANNER: '1' }) === 'no-banner')
  check('an unrelated MERCURY_SPLASH value still runs', skip([], { MERCURY_SPLASH: 'full' }) === 'run')
  check('a launcher delegation runs it even with a prompt argument (the launcher applied its own takeover law)', skip(['fix the tests'], {}, tty, true) === 'run')
  check('a delegation still needs both TTYs', skip([], {}, { stdinTTY: true, stdoutTTY: false }, true) === 'not-a-tty')
  check('a delegation never splashes twice (a handoff marker wins)', skip([], { MERCURY_SPLASH_HANDOFF: '1' }, tty, true) === 'launcher-handed-over')
  check('a delegation honors MERCURY_SPLASH=off · static and MERCURY_NO_BANNER=1', skip([], { MERCURY_SPLASH: 'off' }, tty, true) === 'splash-off' && skip([], { MERCURY_SPLASH: 'static' }, tty, true) === 'splash-static' && skip([], { MERCURY_NO_BANNER: '1' }, tty, true) === 'no-banner')
}

section('§2 asset resolution — payload · home · source, a torn pair never answers')
sectionFailHint = 'change resolveSplashAsset in src/platform/substrate/directSplash.ts so the rung order and the torn-pair rule match this line'
{
  const present = new Set<string>()
  const exists = (p: string): boolean => present.has(p)
  const bundleDir = join('/opt', 'app', 'dist')
  const home = join('/home', 'op', '.mercury')
  const at = (dir: string, name: string): string => join(dir, name)
  const sourceDriver = join(bundleDir, '..', 'assets', 'splash', 'mercury-splash.mjs')
  const sourceCore = join(bundleDir, '..', 'assets', 'splash', SPLASH_CORE)
  check('nothing anywhere ⇒ null', resolveSplashAsset({ bundleDir, home, exists }) === null)
  present.add(at(bundleDir, SPLASH_DRIVER))
  check('a driver without its core beside the bundle is a torn pair ⇒ falls through to nothing', resolveSplashAsset({ bundleDir, home, exists }) === null)
  present.add(at(bundleDir, SPLASH_CORE))
  const payload = resolveSplashAsset({ bundleDir, home, exists })
  check('the pair beside the bundle answers first (payload)', payload?.rung === 'payload' && payload.driver === at(bundleDir, SPLASH_DRIVER))
  present.add(at(home, SPLASH_DRIVER))
  present.add(at(home, SPLASH_CORE))
  present.add(sourceDriver)
  present.add(sourceCore)
  check('…even when the home and the source tree carry it too', resolveSplashAsset({ bundleDir, home, exists })?.rung === 'payload')
  present.delete(at(bundleDir, SPLASH_DRIVER))
  present.delete(at(bundleDir, SPLASH_CORE))
  const homeHit = resolveSplashAsset({ bundleDir, home, exists })
  check('no pair beside the bundle ⇒ the config home (a deployed home)', homeHit?.rung === 'home' && homeHit.driver === at(home, SPLASH_DRIVER))
  present.delete(at(home, SPLASH_DRIVER))
  present.delete(at(home, SPLASH_CORE))
  const sourceHit = resolveSplashAsset({ bundleDir, home, exists })
  check('no deployed home ⇒ the source tree relative to the bundle (a source build)', sourceHit?.rung === 'source' && sourceHit.driver === sourceDriver)
  check('no home at all still resolves the source rung', resolveSplashAsset({ bundleDir, home: null, exists })?.rung === 'source')
  check('a source run with no bundle has no rung ⇒ null', resolveSplashAsset({ bundleDir: null, home, exists }) === null)
  present.delete(sourceCore)
  check('a torn source pair never answers', resolveSplashAsset({ bundleDir, home, exists }) === null)
}

section('§3 THE EXIT-CODE TABLE — the launcher block executed vs the in-process table')
sectionFailHint = 'make the block assets/splash/launcher-action-block.sh and SPLASH_EXIT, applySplashExit and shellExitCodeOf in src/platform/substrate/directSplash.ts agree; the launcher copy is scripts/ops/launcher-mercury.sh and the deploy legs run scripts/splash/deploy.sh'
{
  const block = readFileSync(BLOCK, 'utf8')
  const BEGIN = ': mercury-splash-action-begin'
  const END = ': mercury-splash-action-end'
  const linesOf = (text: string): string[] => text.trimEnd().split('\n')
  const withoutComments = (text: string): string => linesOf(text).filter(line => !line.trimStart().startsWith('#')).join('\n')
  const blockLines = linesOf(block)
  check('the block opens with the begin marker and closes with the end marker', blockLines[0] === BEGIN && blockLines[blockLines.length - 1] === END, blockLines[0])
  check('the markers are statements, not comments (the `:` no-op with one word)', /^: [a-z-]+$/.test(BEGIN) && /^: [a-z-]+$/.test(END))
  check('each marker appears once in the block', blockLines.filter(l => l === BEGIN).length === 1 && blockLines.filter(l => l === END).length === 1)
  const strippedBlock = withoutComments(block)
  const strippedLines = linesOf(strippedBlock)
  check('the comment-free block still opens and closes with the markers', strippedLines[0] === BEGIN && strippedLines[strippedLines.length - 1] === END)
  check('the comment-free block is shell lines only, and not empty (nothing the block needs lives in a comment)', strippedLines.length > 2 && strippedLines.every(l => l.trim() !== '' && !l.trimStart().startsWith('#')))
  check('the retired comment markers are gone from the block', !block.includes('# MERCURY-SPLASH-ACTION'))
  const launcher = readFileSync(join(ROOT, 'scripts', 'ops', 'launcher-mercury.sh'), 'utf8')
  const managedIn = (text: string): { begins: number; ends: number; span: string; next: string } => {
    const lines = linesOf(text)
    const begins = lines.flatMap((l, i) => (l === BEGIN ? [i] : []))
    const ends = lines.flatMap((l, i) => (l === END ? [i] : []))
    if (begins.length !== 1 || ends.length !== 1 || ends[0]! < begins[0]!) return { begins: begins.length, ends: ends.length, span: '', next: '' }
    return { begins: 1, ends: 1, span: lines.slice(begins[0], ends[0]! + 1).join('\n'), next: lines.slice(ends[0]! + 1).find(l => l.trim() !== '') ?? '' }
  }
  const inLauncher = managedIn(launcher)
  check('the launcher carries the block once, byte-for-byte, ahead of the args=() anchor', inLauncher.begins === 1 && inLauncher.ends === 1 && inLauncher.span === block.trimEnd() && inLauncher.next === 'args=()', `begin markers ${inLauncher.begins} · end markers ${inLauncher.ends} · next ${JSON.stringify(inLauncher.next)}`)
  const inStripped = managedIn(withoutComments(launcher))
  check('the comment-free launcher carries the comment-free block once, between the same markers, ahead of the anchor', inStripped.begins === 1 && inStripped.ends === 1 && inStripped.span === strippedBlock && inStripped.next === 'args=()')
  check('the retired comment markers are gone from the launcher', !launcher.includes('# MERCURY-SPLASH-ACTION'))
  const arena = mkdtempSync(join(tmpdir(), 'direct-splash-block-'))
  if (process.platform === 'win32') {
    console.log('not read on Windows: launcher-action-block.sh runs under POSIX sh')
  } else {
    const stub = join(arena, 'node-stub')
  writeFileSync(stub, '#!/bin/sh\nprintf \'%s\' "$2" > "$MERCURY_TEST_HEAL_OUT"\n')
  chmodSync(stub, 0o755)
  const strippedPath = join(arena, 'launcher-action-block.stripped.sh')
  writeFileSync(strippedPath, `${strippedBlock}\n`)
  type BlockForm = 'canonical' | 'stripped'
  const scripts: Record<BlockForm, string> = { canonical: join(arena, 'run.sh'), stripped: join(arena, 'run-stripped.sh') }
  const report = `printf 'HANDOFF=%s\\nHELD=%s\\n' "\${MERCURY_SPLASH_HANDOFF:-}" "\${MERCURY_ALT_HELD:-}"\n`
  writeFileSync(scripts.canonical, `. "${BLOCK}"\n${report}`)
  writeFileSync(scripts.stripped, `. "${strippedPath}"\n${report}`)
  const unescape = (js: string): string => js.replace(/\\x([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
  const runBlock = (code: number, fullscreen: string | undefined, form: BlockForm = 'canonical'): { stoodDown: boolean; handoff: string; held: string; heal: string | null; status: number | null } => {
    const healOut = join(arena, `heal-${form}-${code}-${fullscreen ?? 'unset'}.txt`)
    rmSync(healOut, { force: true })
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, MERCURY_SA_EXIT: String(code), MERCURY_NODE_BIN: stub, MERCURY_TEST_HEAL_OUT: healOut }
    if (fullscreen !== undefined) env.MERCURY_FULLSCREEN = fullscreen
    const r = spawnSync('sh', [scripts[form]], { encoding: 'utf8', env, timeout: 15_000 })
    const out = r.stdout ?? ''
    const handoff = /HANDOFF=(.*)/.exec(out)?.[1] ?? ''
    const held = /HELD=(.*)/.exec(out)?.[1] ?? ''
    let heal: string | null = null
    if (existsSync(healOut)) {
      const js = readFileSync(healOut, 'utf8')
      const lit = /process\.stdout\.write\("([^"]*)"\)/.exec(js)
      heal = lit ? unescape(lit[1]!) : js
    }
    return { stoodDown: !out.includes('HANDOFF='), handoff, held, heal, status: r.status }
  }
  const probe = runBlock(0, undefined)
  check('the block runs under sh (the probe leg reported its markers)', !probe.stoodDown && probe.status === 0, JSON.stringify(probe))
  check('the table names the block\'s three numbered codes (0 · 20 · 130)', SPLASH_EXIT.HANDOFF_HELD === 0 && SPLASH_EXIT.HANDOFF_RESTORED === 20 && SPLASH_EXIT.CANCEL === 130)
  for (const code of [0, 20, 130, 1, 7, 127, 255]) {
    for (const fullscreen of [undefined, '0', '1', 'false']) {
      const shell = runBlock(code, fullscreen)
      const stripped = runBlock(code, fullscreen, 'stripped')
      const env: Record<string, string | undefined> = fullscreen === undefined ? {} : { MERCURY_FULLSCREEN: fullscreen }
      let wrote = ''
      const verdict = applySplashExit(code, env, b => (wrote += b))
      const label = `code ${code} · MERCURY_FULLSCREEN ${fullscreen ?? 'unset'}`
      check(`${label}: the comment-free block agrees with the canonical block under sh`, stripped.stoodDown === shell.stoodDown && stripped.handoff === shell.handoff && stripped.held === shell.held && stripped.heal === shell.heal && stripped.status === shell.status, JSON.stringify({ canonical: shell, stripped }))
      check(`${label}: stand-down agrees`, (verdict === 'cancel') === shell.stoodDown, `table ${verdict} · block ${shell.stoodDown ? 'stood down' : 'booted'}`)
      if (verdict === 'cancel') {
        check(`${label}: a cancel touches no marker and heals nothing`, env.MERCURY_SPLASH_HANDOFF === undefined && env.MERCURY_ALT_HELD === undefined && wrote === '')
        continue
      }
      check(`${label}: MERCURY_SPLASH_HANDOFF agrees`, (env.MERCURY_SPLASH_HANDOFF ?? '') === shell.handoff, `table '${env.MERCURY_SPLASH_HANDOFF ?? ''}' · block '${shell.handoff}'`)
      check(`${label}: MERCURY_ALT_HELD agrees`, (env.MERCURY_ALT_HELD ?? '') === shell.held, `table '${env.MERCURY_ALT_HELD ?? ''}' · block '${shell.held}'`)
      check(`${label}: the heal agrees byte-for-byte`, wrote === (shell.heal ?? ''), `table ${JSON.stringify(wrote)} · block ${JSON.stringify(shell.heal ?? '')}`)
    }
  }
  check('the heal constant is the block\'s exact bytes', runBlock(7, undefined).heal === SPLASH_ABNORMAL_HEAL)
  }
  {
    const env: Record<string, string | undefined> = {}
    let wrote = ''
    const verdict = applySplashExit(null, env, b => (wrote += b))
    check('no exit code at all reads as abnormal (heal, no markers, boot)', verdict === 'boot' && wrote === SPLASH_ABNORMAL_HEAL && env.MERCURY_SPLASH_HANDOFF === undefined && env.MERCURY_ALT_HELD === undefined)
  }
  check('a normal exit passes through', shellExitCodeOf({ status: 20, signal: null }) === 20 && shellExitCodeOf({ status: 0, signal: null }) === 0)
  check('a splash killed by SIGINT reads 130 — the cancel, as a shell reports it', shellExitCodeOf({ status: null, signal: 'SIGINT' }) === SPLASH_EXIT.CANCEL)
  check('a splash killed by SIGTERM reads 143 — abnormal, as a shell reports it', shellExitCodeOf({ status: null, signal: 'SIGTERM' }) === 143)
  check('a spawn that never ran reads 127 — abnormal', shellExitCodeOf({ status: null, signal: null, error: new Error('ENOENT') }) === 127)
  check('no status and no signal reads 127 — abnormal, never a false handoff', shellExitCodeOf({ status: null, signal: null }) === 127)
  if (process.platform === 'win32') {
    console.log('not read on Windows: scripts/splash/deploy.sh requires POSIX bash')
  } else {
    const deployHome = join(arena, 'home')
    mkdirSync(deployHome, { recursive: true })
    const runDeploy = (text: string): { out: string; status: number | null; after: string } => {
      const launcherPath = join(arena, 'launcher.sh')
      writeFileSync(launcherPath, text)
      const r = spawnSync('bash', [join(ROOT, 'scripts', 'splash', 'deploy.sh')], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: arena, MERCURY_CONFIG_DIR: deployHome, MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_LAUNCHER: launcherPath }, timeout: 30_000 })
      return { out: `${r.stdout ?? ''}${r.stderr ?? ''}`, status: r.status, after: readFileSync(launcherPath, 'utf8') }
    }
    const captureLines = 'MERCURY_SA_EXIT=0\n"$MERCURY_NODE_BIN" "$MERCURY_HOME/splash.mjs" </dev/tty || MERCURY_SA_EXIT=$?\n'
    const tail = '\nargs=()\nexec node "$@"\n'
    const body = strippedLines.slice(1, -1).join('\n')
    const marked = `#!/usr/bin/env bash\n${captureLines}\n${block.trimEnd()}\n${tail}`
    const current = runDeploy(marked)
    check('deploy: a launcher already carrying the block is left byte-identical and reported current', current.status === 0 && current.after === marked && current.out.includes('already current'), current.out)
    const staleBody = body.replace('\\x1b[?2026l', '')
    const stale = `#!/usr/bin/env bash\n${captureLines}\n${BEGIN}\n${staleBody}\n${END}\n${tail}`
    const refreshed = runDeploy(stale)
    check('deploy: an older body between the markers is refreshed to the canonical block', staleBody !== body && refreshed.status === 0 && refreshed.after === marked && refreshed.out.includes('refreshed'), refreshed.out)
    const again = runDeploy(refreshed.after)
    check('deploy: the refreshed launcher is current on the next run (idempotent)', again.status === 0 && again.after === marked && again.out.includes('already current'), again.out)
    const oldMarked = `#!/usr/bin/env bash\n${captureLines}\n# MERCURY-SPLASH-ACTION-START (managed)\n${body}\n# MERCURY-SPLASH-ACTION-END\n${tail}`
    const fromOld = runDeploy(oldMarked)
    check('deploy: the retired comment markers migrate to one marked block', fromOld.status === 0 && fromOld.after === marked && fromOld.out.includes('migrated'), fromOld.out)
    const stacked = `#!/usr/bin/env bash\n${captureLines}\n${body}\n\n${body}\n\n${body}\n${tail}`
    const fromStack = runDeploy(stacked)
    check('deploy: three stacked marker-less bodies migrate to one marked block', fromStack.status === 0 && fromStack.after === marked && fromStack.out.includes('migrated'), fromStack.out)
    const foreign = '#!/usr/bin/env bash\necho not a launcher\n'
    const refused = runDeploy(foreign)
    check('deploy: an unrelated launcher is skipped untouched', refused.status === 0 && refused.after === foreign && refused.out.includes('skipped — not ours:'), refused.out)
    const stray = `#!/usr/bin/env bash\n${captureLines}\n${block.trimEnd()}\n\n${body}\n${tail}`
    const withStray = runDeploy(stray)
    check('deploy: a body outside the managed span is refused untouched, naming the launcher redeploy', withStray.status === 1 && withStray.after === stray && withStray.out.includes('REFUSED') && withStray.out.includes('deploy-launcher.sh'), withStray.out)
    const torn = `#!/usr/bin/env bash\n${captureLines}\n${BEGIN}\n${body}\n${tail}`
    const withTorn = runDeploy(torn)
    check('deploy: a torn marker pair (no end) is refused untouched', withTorn.status === 1 && withTorn.after === torn && withTorn.out.includes('REFUSED') && withTorn.out.includes('deploy-launcher.sh'), withTorn.out)
    const reversed = `#!/usr/bin/env bash\n${captureLines}\n${END}\n${body}\n${BEGIN}\n${tail}`
    const withReversed = runDeploy(reversed)
    check('deploy: an end marker above the begin marker is refused untouched', withReversed.status === 1 && withReversed.after === reversed && withReversed.out.includes('REFUSED'), withReversed.out)
    check('deploy: the deployed splash reads as current on every later run (no spurious previous-splash backup)', existsSync(join(deployHome, 'splash.mjs')) && !existsSync(join(deployHome, 'splash.mjs.crab-bak')))
  }
  rmSync(arena, { recursive: true, force: true })
}


section('§5 the ordinary build ships the pair beside the bundle')
sectionFailHint = 'rebuild with bun run build.ts so dist/ carries splash.mjs and splash-core.mjs copied from assets/splash, and its manifest.json records them'
if (!existsSync(BIN)) {
  console.log('  [SKIP] dist/mercury.mjs absent — the pooled gate prebuilds it')
} else {
  const driver = join(ROOT, 'dist', SPLASH_DRIVER)
  const core = join(ROOT, 'dist', SPLASH_CORE)
  check('dist/splash.mjs sits beside mercury.mjs', existsSync(driver))
  check('dist/splash-core.mjs sits beside it (the pair)', existsSync(core))
  if (existsSync(driver) && existsSync(core)) {
    check('the shipped driver is the canonical asset byte-for-byte', readFileSync(driver).equals(readFileSync(join(ROOT, 'assets', 'splash', 'mercury-splash.mjs'))))
    check('the shipped core is the canonical asset byte-for-byte', readFileSync(core).equals(readFileSync(join(ROOT, 'assets', 'splash', SPLASH_CORE))))
  }
  const manifestPath = join(ROOT, 'dist', 'manifest.json')
  const manifest = existsSync(manifestPath) ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as { splash?: { path?: string; core?: string } }) : null
  check('the manifest records the pair', manifest?.splash?.path === SPLASH_DRIVER && manifest?.splash?.core === SPLASH_CORE, JSON.stringify(manifest?.splash ?? null))
  const real = resolveSplashAsset({ bundleDir: join(ROOT, 'dist'), home: null })
  check('the runtime resolver answers the payload rung for this dist', real?.rung === 'payload' && real.driver === driver)
}

section('§6 the road on a real PTY')
sectionFailHint = 'rerun node dist/mercury.mjs on a TTY and compare with runDirectSplash in src/platform/substrate/directSplash.ts and the driver assets/splash/mercury-splash.mjs'
const PY = '/usr/bin/python3'
const pyProbe = spawnSync(PY, ['-c', 'import pty, pyte'], { encoding: 'utf8', timeout: 15_000 })
if (!existsSync(BIN)) {
  console.log('  [SKIP] dist/mercury.mjs absent — the pooled gate prebuilds it')
} else if (pyProbe.status !== 0) {
  console.log('  [SKIP] python3 pty + pyte unavailable — the PTY legs need the capture substrate')
} else {
  const COLS = 100
  const ROWS = 30
  const HOME = resolveProofHome([ROOT])
  const scratch = mkdtempSync(join(tmpdir(), 'direct-splash-pty-'))
  const baseline = JSON.parse(readFileSync(join(ROOT, 'scripts', 'visual-contract', 'baselines', `splash-lockup-${COLS}x${ROWS}.json`), 'utf8')) as { grid: Array<Array<{ c: string }>> }
  const baselineRows = baseline.grid.map(row => row.map(c => c.c).join('').trim())
  const WORDMARK = baselineRows.find(r => r.includes('█')) ?? ''
  check('the baseline carries a lockup wordmark row', WORDMARK.length > 0)
  const HOLD_HINT = 'starting…  (stuck? type: reset↵)'
  const FACE_ROW = 'New Session'

  const childEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      MERCURY_CONFIG_DIR: HOME,
      MERCURY_HOME: HOME,
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_OPERATOR: 'sam',
      TERM: 'xterm-256color',
      MERCURY_CRITTER_IDLE: '0',
      MERCURY_CRITTER_GAZE: '0',
      MERCURY_CRITTER_SLEEP: '0',
      MERCURY_LIVE_CLOCK: '0',
      MERCURY_LIVE_GLYPHS: '0',
      MERCURY_SPLASH_IDLE_MS: '20000',
      ...extra,
    }
    for (const k of ['MERCURY_SPLASH', 'MERCURY_NO_BANNER', 'MERCURY_FULLSCREEN', 'MERCURY_ALT_HELD', 'MERCURY_SPLASH_HANDOFF', 'MERCURY_LAUNCH_ID', 'MERCURY_SPLASH_CHAT', 'MERCURY_SPLASH_VIEW', 'MERCURY_SPLASH_ONESHOT', 'MERCURY_REDUCED_MOTION', 'MERCURY_LAUNCH_RIPPLE', 'NO_COLOR', 'MERCURY_TRUECOLOR']) {
      if (!(k in extra)) delete env[k]
    }
    return env
  }
  const resetHome = (): void => {
    for (const f of ['splash-action.json', 'splash-action.txt', 'boot-attempts.json']) rmSync(join(HOME, f), { force: true })
  }
  interface Capture {
    ok: boolean
    status: number | null
    stderr: string
    final: string[]
    marks: Record<string, string[]>
    raw: Buffer
    endReason: string
  }
  const capture = (tag: string, argv: string[], env: NodeJS.ProcessEnv, sends: unknown[], readyText: string | undefined, total: number): Capture => {
    const dir = join(scratch, tag)
    mkdirSync(dir, { recursive: true })
    const gridPath = join(dir, 'grid.json')
    const teePath = join(dir, 'tee.bin')
    const cfgPath = join(dir, 'cfg.json')
    writeFileSync(cfgPath, JSON.stringify({ argv, cols: COLS, rows: ROWS, total, out: gridPath, sends, ...(readyText ? { readyText, readySettleTicks: 3 } : {}) }))
    const r = spawnSync(PY, [join(ROOT, 'scripts', 'ui', 'vshot.py'), cfgPath], {
      encoding: 'utf8',
      env: { ...env, VSHOT_TEE: teePath },
      timeout: vshotBudgetMs(120_000),
    })
    const rowsOf = (grid: Array<Array<{ c?: string }>>): string[] => grid.map(row => row.map(c => c.c ?? ' ').join('').trimEnd())
    let final: string[] = []
    const marks: Record<string, string[]> = {}
    let endReason = ''
    try {
      const parsed = JSON.parse(readFileSync(gridPath, 'utf8')) as { grid: Array<Array<{ c?: string }>>; marks?: Array<{ label: string; grid: Array<Array<{ c?: string }>> }>; endReason?: string }
      final = rowsOf(parsed.grid)
      for (const m of parsed.marks ?? []) marks[m.label] = rowsOf(m.grid)
      endReason = parsed.endReason ?? ''
    } catch {
    }
    let raw = Buffer.alloc(0)
    try {
      const tee = readFileSync(teePath)
      const chunks: Buffer[] = []
      let off = 0
      while (off + 8 <= tee.length) {
        const len = tee.readUInt32BE(off + 4)
        chunks.push(tee.subarray(off + 8, off + 8 + len))
        off += 8 + len
      }
      raw = Buffer.concat(chunks)
    } catch {
    }
    return { ok: r.status === 0, status: r.status, stderr: (r.stderr ?? '').slice(-600), final, marks, raw, endReason }
  }
  const hasRow = (rows: string[], needle: string): boolean => rows.some(r => r.includes(needle))
  const rawHas = (raw: Buffer, needle: string): boolean => raw.includes(Buffer.from(needle, 'utf8'))

  resetHome()
  {
    const c = capture('bare', ['node', BIN], childEnv(), [{ awaitText: WORDMARK, atTick: 40, data: '', mark: 'lockup' }], FACE_ROW, 90)
    check('bare: the capture ran (the mark fired, the face became ready)', c.ok, `status ${c.status} · ${c.endReason} · ${c.stderr}`)
    const lockup = c.marks['lockup'] ?? []
    check('bare: the splash painted the lockup wordmark FIRST', hasRow(lockup, WORDMARK), lockup.slice(0, 8).join('\n'))
    check('bare: …with no Boot face card on that frame (the splash, not the face)', lockup.length > 0 && !hasRow(lockup, FACE_ROW))
    check('bare: the splash handed over through its hold frame (splash-only bytes in the stream)', rawHas(c.raw, HOLD_HINT))
    check('bare: the Boot face landed after the splash', hasRow(c.final, FACE_ROW), c.final.slice(0, 12).join('\n'))
    check('bare: the face shows the same wordmark (one scene across the seam)', hasRow(c.final, WORDMARK))
    check('bare: the hold frame is gone once the face painted', !hasRow(c.final, HOLD_HINT))
  }

  resetHome()
  {
    const c = capture('off', ['node', BIN], childEnv({ MERCURY_SPLASH: 'off' }), [{ awaitText: WORDMARK, atTick: 40, data: '', mark: 'first' }], FACE_ROW, 90)
    check('off: the capture ran', c.ok, `status ${c.status} · ${c.endReason} · ${c.stderr}`)
    check('off: no splash bytes in the stream', !rawHas(c.raw, HOLD_HINT))
    check('off: the wordmark appeared (the face paints it itself)', hasRow(c.marks['first'] ?? [], WORDMARK))
    check('off: the Boot face landed', hasRow(c.final, FACE_ROW))
  }

  resetHome()
  {
    const c = capture('handoff-preset', ['node', BIN], childEnv({ MERCURY_SPLASH_HANDOFF: '1' }), [], FACE_ROW, 90)
    check('handoff pre-set: the capture ran', c.ok, `status ${c.status} · ${c.endReason} · ${c.stderr}`)
    check('handoff pre-set: no second splash (no splash bytes in the stream)', !rawHas(c.raw, HOLD_HINT))
    check('handoff pre-set: the Boot face landed (the consumer ran on an empty receipt — a plain boot)', hasRow(c.final, FACE_ROW))
  }

  for (const [tag, extra] of [['prompt', ['say hello']], ['continue', ['--continue']]] as const) {
    resetHome()
    const c = capture(tag, ['node', BIN, ...extra], childEnv(), [], undefined, 25)
    check(`${tag}: something painted (the boot went on)`, c.raw.length > 0, `status ${c.status} · ${c.stderr}`)
    check(`${tag}: no splash (no splash bytes in the stream)`, !rawHas(c.raw, HOLD_HINT))
  }

  resetHome()
  {
    const moved = join(scratch, 'moved', 'dist')
    mkdirSync(moved, { recursive: true })
    copyDistCli(dirname(BIN), moved)
    copyFileSync(join(ROOT, 'dist', 'manifest.json'), join(moved, 'manifest.json'))
    const c = capture('moved', ['node', join(moved, 'mercury.mjs')], childEnv(), [], FACE_ROW, 90)
    check('moved: the capture ran', c.ok, `status ${c.status} · ${c.endReason} · ${c.stderr}`)
    check('moved: no splash (no rung carries the pair)', !rawHas(c.raw, HOLD_HINT))
    check('moved: the Boot face landed plain', hasRow(c.final, FACE_ROW))
    check('moved: no error surfaced', !rawHas(c.raw, 'Cannot find module') && !rawHas(c.raw, 'Mercury exited on an error'))
  }

  {
    const driver = join(scratch, 'cancel-driver.py')
    writeFileSync(
      driver,
      [
        'import json, os, pty, select, sys, time, fcntl, termios, struct',
        'import pyte',
        'cfg = json.load(open(sys.argv[1]))',
        'cols, rows = cfg["cols"], cfg["rows"]',
        'screen = pyte.Screen(cols, rows); stream = pyte.ByteStream(screen)',
        'pid, fd = pty.fork()',
        'if pid == 0:',
        '    os.environ["COLUMNS"], os.environ["LINES"] = str(cols), str(rows)',
        '    os.execvp(cfg["argv"][0], cfg["argv"])',
        'fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))',
        'needle = cfg["needle"]; on_repaint = cfg.get("onRepaint", False); settle = cfg.get("settleMs", 0) / 1000.0',
        'sent = False; seen_at = None; seen_text = None; before = bytearray(); after = bytearray()',
        't0 = time.monotonic(); deadline = t0 + cfg["budget"]; hold_seen_before_send = False',
        'def rows_text():',
        '    return ["".join(screen.buffer[y][x].data for x in range(cols)) for y in range(rows)]',
        'while time.monotonic() < deadline:',
        '    r, _, _ = select.select([fd], [], [], 0.02)',
        '    if fd in r:',
        '        try:',
        '            data = os.read(fd, 65536)',
        '        except OSError:',
        '            break',
        '        if not data:',
        '            break',
        '        (after if sent else before).extend(data)',
        '        stream.feed(data)',
        '    if sent:',
        '        continue',
        '    text = rows_text()',
        '    if seen_at is None and any(needle in t for t in text):',
        '        seen_at = time.monotonic(); seen_text = "\\n".join(text)',
        '        continue',
        '    if seen_at is None:',
        '        continue',
        '    if cfg["holdHint"].encode("utf-8") in before:',
        '        hold_seen_before_send = True',
        '    due = (time.monotonic() - seen_at) >= settle',
        '    if on_repaint:',
        '        due = due and ("\\n".join(text) != seen_text)',
        '    raw = not (termios.tcgetattr(fd)[3] & (termios.ICANON | termios.ISIG))',
        '    if due and raw:',
        '        os.write(fd, b"\\x03"); sent = True',
        'if time.monotonic() >= deadline:',
        '    os.kill(pid, 9)',
        '_, status = os.waitpid(pid, 0)',
        'code = os.waitstatus_to_exitcode(status)',
        'json.dump({"sent": sent, "code": code, "after": after.hex(), "before_len": len(before), "final": rows_text(), "holdSeenBeforeSend": hold_seen_before_send}, open(cfg["out"], "w"))',
      ].join('\n'),
    )
    const cancelLeg = (tag: string, env: NodeJS.ProcessEnv, opts: { onRepaint: boolean; settleMs: number }): void => {
      resetHome()
      const cfg = join(scratch, `${tag}-cfg.json`)
      const out = join(scratch, `${tag}-out.json`)
      writeFileSync(cfg, JSON.stringify({ argv: ['node', BIN], cols: COLS, rows: ROWS, needle: WORDMARK, holdHint: HOLD_HINT, budget: 40, out, ...opts }))
      const r = spawnSync(PY, [driver, cfg], { encoding: 'utf8', env, timeout: vshotBudgetMs(90_000) })
      check(`${tag}: the driver ran`, r.status === 0 && existsSync(out), `status ${r.status} · ${(r.stderr ?? '').slice(-400)}`)
      if (!existsSync(out)) return
      const res = JSON.parse(readFileSync(out, 'utf8')) as { sent: boolean; code: number; after: string; final: string[]; holdSeenBeforeSend: boolean }
      const after = Buffer.from(res.after, 'hex')
      check(`${tag}: Ctrl-C was sent while the splash held the screen`, res.sent && !res.holdSeenBeforeSend, res.sent ? 'the splash had already handed over' : 'the lockup never appeared')
      check(`${tag}: Mercury exited 0 (the launcher's stand-down, in-process)`, res.code === 0, `exit ${res.code}`)
      check(`${tag}: the screen was restored after the keystroke (alt screen closed, cursor shown — the tail)`, after.includes(Buffer.from('\x1b[?1049l')) && after.includes(Buffer.from('\x1b[?25h')))
      check(`${tag}: no handoff after the keystroke (no hold frame — the runtime never painted)`, !after.includes(Buffer.from(HOLD_HINT)))
      if (opts.onRepaint) {
        check(`${tag}: the Boot face never painted`, !res.final.some(row => row.includes(FACE_ROW)) && !after.includes(Buffer.from(FACE_ROW)))
      }
      const receiptPath = join(HOME, 'splash-action.json')
      let receipt: { action?: string } | null = null
      try {
        receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as { action?: string }
      } catch {
        receipt = null
      }
      check(`${tag}: the splash's cancel receipt is left for the next sweep (the consumer never ran)`, receipt?.action === 'cancel', existsSync(receiptPath) ? readFileSync(receiptPath, 'utf8').slice(0, 120) : 'no receipt')
    }
    cancelLeg('cancel-waiting', childEnv({ MERCURY_FULLSCREEN: '0' }), { onRepaint: false, settleMs: 300 })
    cancelLeg('cancel-cinematic', childEnv(), { onRepaint: true, settleMs: 0 })
  }
  resetHome()
  rmSync(scratch, { recursive: true, force: true })
}

section('§7 the splash beside the runtime — its exit code, signals and an early exit settle the handover')
sectionFailHint = 'change runSplashBeside in src/platform/substrate/directSplash.ts so the splash child settles the handover this way'
{
  const arena = mkdtempSync(join(tmpdir(), 'direct-splash-beside-'))
  const standIn = join(arena, 'stand-in.mjs')
  writeFileSync(
    standIn,
    [
      "import { appendFileSync, writeFileSync } from 'node:fs'",
      'const log = process.env.STAND_IN_LOG',
      "for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {",
      '  process.on(signal, () => {',
      "    appendFileSync(log, signal + '\\n')",
      "    if (signal !== 'SIGHUP') process.exit(130)",
      "    process.removeAllListeners('SIGHUP')",
      "    process.kill(process.pid, 'SIGHUP')",
      '  })',
      '}',
      'writeFileSync(process.env.STAND_IN_READY, String(process.pid))',
      'const mode = process.env.STAND_IN_MODE',
      "if (mode.startsWith('exit:')) setTimeout(() => process.exit(Number(mode.slice(5))), 100)",
      'else setTimeout(() => process.exit(0), 20_000)',
    ].join('\n'),
  )
  const driver = join(arena, 'driver.ts')
  writeFileSync(
    driver,
    [
      "import { existsSync } from 'node:fs'",
      `const { runSplashBeside } = await import(${JSON.stringify(join(ROOT, 'src', 'platform', 'substrate', 'directSplash.ts'))})`,
      "if (process.env.DRIVER_EXIT_EARLY === '1') setInterval(() => { if (existsSync(process.env.STAND_IN_READY)) process.exit(3) }, 10)",
      'const settled = await runSplashBeside(process.argv[2], false)',
      "process.stdout.write('\\n' + JSON.stringify({ settled, handoff: process.env.MERCURY_SPLASH_HANDOFF ?? '', held: process.env.MERCURY_ALT_HELD ?? '' }) + '\\n')",
    ].join('\n'),
  )
  interface Leg {
    code: number | null
    out: string
    result: { settled: { verdict: string; code?: number }; handoff: string; held: string } | null
    received: string[]
  }
  const runLeg = async (tag: string, mode: string, opts: { signal?: NodeJS.Signals; exitEarly?: boolean; fullscreen?: string } = {}): Promise<Leg> => {
    const log = join(arena, `${tag}.log`)
    const ready = join(arena, `${tag}.ready`)
    const env: NodeJS.ProcessEnv = { ...process.env, STAND_IN_LOG: log, STAND_IN_READY: ready, STAND_IN_MODE: mode }
    for (const k of ['MERCURY_SPLASH_HANDOFF', 'MERCURY_ALT_HELD', 'MERCURY_FULLSCREEN', 'DRIVER_EXIT_EARLY']) delete env[k]
    if (opts.exitEarly) env.DRIVER_EXIT_EARLY = '1'
    if (opts.fullscreen !== undefined) env.MERCURY_FULLSCREEN = opts.fullscreen
    const child = spawn(process.execPath, [driver, standIn], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')))
    child.stderr.on('data', (d: Buffer) => (out += d.toString('utf8')))
    const exited = new Promise<number | null>(res => child.once('exit', code => res(code)))
    if (opts.signal) {
      await untilAsync(() => existsSync(ready), vshotBudgetMs(15_000), 10)
      child.kill(opts.signal)
    }
    const watchdog = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(30_000))
    const code = await exited
    clearTimeout(watchdog)
    if (opts.exitEarly) await untilAsync(() => existsSync(log), vshotBudgetMs(5_000), 10)
    const line = out.split('\n').find(l => l.startsWith('{"settled"'))
    const received = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(l => l !== '') : []
    return { code, out, result: line ? (JSON.parse(line) as Leg['result']) : null, received }
  }
  const verdictOf = (leg: Leg): string => JSON.stringify(leg.result?.settled ?? null)
  const detail = (leg: Leg): string => `exit ${leg.code} · ${leg.out.slice(-300)}`

  const held = await runLeg('exit-0', 'exit:0')
  check('exit 0 hands over held: the handoff and the hold marker armed, nothing healed', verdictOf(held) === '{"verdict":"boot"}' && held.result?.handoff === '1' && held.result.held === '1' && !held.out.includes(SPLASH_ABNORMAL_HEAL), detail(held))
  const flat = await runLeg('exit-0-flat', 'exit:0', { fullscreen: '0' })
  check('exit 0 with MERCURY_FULLSCREEN=0 hands over without the hold marker', verdictOf(flat) === '{"verdict":"boot"}' && flat.result?.handoff === '1' && flat.result.held === '', detail(flat))
  const restored = await runLeg('exit-20', 'exit:20')
  check('exit 20 hands over restored: the handoff armed, no hold marker', verdictOf(restored) === '{"verdict":"boot"}' && restored.result?.handoff === '1' && restored.result.held === '', detail(restored))
  const cancel = await runLeg('exit-130', 'exit:130')
  check('exit 130 is the cancel: the boot stands down with 0, no marker, no heal', verdictOf(cancel) === '{"verdict":"cancel","code":0}' && cancel.result?.handoff === '' && cancel.result.held === '' && !cancel.out.includes(SPLASH_ABNORMAL_HEAL), detail(cancel))
  const died = await runLeg('exit-7', 'exit:7')
  check('any other exit heals the terminal in one write and boots plain, no marker', verdictOf(died) === '{"verdict":"boot"}' && died.result?.handoff === '' && died.result.held === '' && died.out.includes(SPLASH_ABNORMAL_HEAL), detail(died))
  const interrupted = await runLeg('sigint', 'wait', { signal: 'SIGINT' })
  check('SIGINT to the runtime reaches the splash, whose cancel stands the boot down with 0', interrupted.received.join(',') === 'SIGINT' && verdictOf(interrupted) === '{"verdict":"cancel","code":0}' && interrupted.code === 0, `${interrupted.received.join(',')} · ${detail(interrupted)}`)
  const terminated = await runLeg('sigterm', 'wait', { signal: 'SIGTERM' })
  check('SIGTERM to the runtime reaches the splash, and the runtime stands down with 143 once it has exited', terminated.received.join(',') === 'SIGTERM' && verdictOf(terminated) === '{"verdict":"cancel","code":143}', `${terminated.received.join(',')} · ${detail(terminated)}`)
  const hungUp = await runLeg('sighup', 'wait', { signal: 'SIGHUP' })
  check('SIGHUP to the runtime reaches the splash, and the runtime stands down with 129 once it has exited', hungUp.received.join(',') === 'SIGHUP' && verdictOf(hungUp) === '{"verdict":"cancel","code":129}', `${hungUp.received.join(',')} · ${detail(hungUp)}`)
  const early = await runLeg('early', 'wait', { exitEarly: true })
  check('a runtime that exits while the splash plays takes the splash down with it (SIGTERM, its cancel restores the screen)', early.code === 3 && early.received.join(',') === 'SIGTERM', `${early.received.join(',')} · ${detail(early)}`)
  rmSync(arena, { recursive: true, force: true })
}

section('§8 the launcher\'s enter screen plays beside the runtime\'s load (a real PTY)')
sectionFailHint = 'the POSIX launcher (posixLauncher in scripts/release/launcherTemplates.mjs) leaves the splash to the runtime, which starts it in startDirectSplash (src/platform/substrate/directSplash.ts) and loads the session code from src/boot/entrypoints/cli.tsx while the splash holds the terminal'
if (!existsSync(BIN)) {
  console.log('  [SKIP] dist/mercury.mjs absent — the pooled gate prebuilds it')
} else if (spawnSync(PY, ['-c', 'import pty, pyte'], { encoding: 'utf8', timeout: 15_000 }).status !== 0) {
  console.log('  [SKIP] python3 pty + pyte unavailable — the PTY legs need the capture substrate')
} else {
  const COLS = 100
  const ROWS = 30
  const HOME = resolveProofHome([ROOT])
  const scratch = mkdtempSync(join(tmpdir(), 'direct-splash-beside-pty-'))
  const app = join(scratch, 'app')
  mkdirSync(app)
  for (const name of ['mercury.mjs', SPLASH_DRIVER, SPLASH_CORE, 'manifest.json', 'vendor']) {
    if (existsSync(join(ROOT, 'dist', name))) symlinkSync(join(ROOT, 'dist', name), join(app, name))
  }
  const launcher = join(app, 'mercury')
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { engines?: { node?: string } }
  writeFileSync(launcher, posixLauncher(parseEnginesNode(pkg.engines?.node)))
  chmodSync(launcher, 0o755)
  const vendored = vendoredNodeIn(join(ROOT, 'dist'))
  const pathNode = (process.env.PATH ?? '').split(delimiter).filter(dir => dir !== '').map(dir => join(dir, 'node')).find(candidate => existsSync(candidate))
  const node = existsSync(vendored) ? vendored : pathNode
  check('a node runs the launcher (the vendored runtime when the build carries one, else the PATH node)', node !== undefined)
  const legEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      MERCURY_CONFIG_DIR: HOME,
      MERCURY_HOME: HOME,
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_OPERATOR: 'sam',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      MERCURY_CRITTER_IDLE: '0',
      MERCURY_CRITTER_GAZE: '0',
      MERCURY_CRITTER_SLEEP: '0',
      MERCURY_LIVE_CLOCK: '0',
      MERCURY_LIVE_GLYPHS: '0',
      ...(existsSync(vendored) || node === undefined ? {} : { MERCURY_NODE: node }),
      ...extra,
    }
    for (const k of ['MERCURY_SPLASH', 'MERCURY_NO_BANNER', 'MERCURY_FULLSCREEN', 'MERCURY_ALT_HELD', 'MERCURY_SPLASH_HANDOFF', 'MERCURY_SPLASH_DELEGATED', 'MERCURY_LAUNCH_ID', 'MERCURY_SPLASH_CHAT', 'MERCURY_SPLASH_VIEW', 'MERCURY_SPLASH_ONESHOT', 'MERCURY_REDUCED_MOTION', 'MERCURY_LAUNCH_RIPPLE', 'MERCURY_PROFILE_STARTUP', 'NO_COLOR', 'MERCURY_TRUECOLOR', 'NODE_COMPILE_CACHE']) {
      if (!(k in extra)) delete env[k]
    }
    return env
  }
  const driverPath = join(scratch, 'beside-driver.py')
  writeFileSync(driverPath, String.raw`import json, os, pty, re, select, struct, subprocess, sys, termios, fcntl, time
import pyte
cfg = json.load(open(sys.argv[1]))
cols, rows = cfg['cols'], cfg['rows']
pid, fd = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
    os.chdir(cfg['cwd'])
    os.execvp(cfg['argv'][0], cfg['argv'])


class Answering(pyte.Screen):
    def write_process_input(self, data):
        os.write(fd, data.encode())


screen = Answering(cols, rows)
stream = pyte.ByteStream(screen)
raw = bytearray()
state = {'alive': True, 'held': False, 'blank': 0}
t0 = time.monotonic()


def ms():
    return round((time.monotonic() - t0) * 1000, 1)


def ink():
    return sum(len(line.strip()) for line in screen.display)


def text():
    return '\n'.join(screen.display)


def pump(timeout):
    r, _, _ = select.select([fd], [], [], timeout)
    if fd not in r:
        return
    try:
        data = os.read(fd, 65536)
    except OSError:
        data = b''
    if not data:
        state['alive'] = False
        return
    raw.extend(data)
    stream.feed(data)
    if state['held'] and ink() < 20:
        state['blank'] += 1


def wait(cond, limit):
    end = time.monotonic() + limit
    while time.monotonic() < end and state['alive']:
        if cond():
            return ms()
        pump(0.01)
    return ms() if cond() else None


def idle(seconds):
    end = time.monotonic() + seconds
    while time.monotonic() < end and state['alive']:
        pump(0.01)


def send(s):
    os.write(fd, s.encode())


def composer():
    lines = [line for line in screen.display if line.lstrip().startswith('│❯')]
    return lines[-1].lstrip()[2:].strip(' │') if lines else ''


painted = lambda: b'\x1b[?1049h' in raw and ink() >= 20
held = lambda: 'starting…' in text()
face = lambda: 'New Session' in text() and re.search(r'>_\s*↵', text()) is not None
ready = lambda: 'for shortcuts' in text()


def leave():
    send('\x15')
    idle(0.2)
    send('/exit')
    wait(lambda: composer().startswith('/exit'), 5)
    idle(0.2)
    send('\r')


case = cfg['case']
if case == 'early-direct':
    send('\r')
elif case == 'early-in-reply':
    asked = bytearray()
    limit = time.monotonic() + 30
    while b'$qm' not in asked and time.monotonic() < limit:
        if fd in select.select([fd], [], [], 0.05)[0]:
            asked.extend(os.read(fd, 65536))
    os.write(fd, b'\r\x1bP1$r48;2;1;2;3m\x1b\\')
    raw.extend(asked)
    stream.feed(bytes(asked))
out = {'case': case, 'paint': wait(painted, 60)}
if case == 'beside':
    idle(0.4)
    table = {}
    for line in subprocess.run(['ps', '-axo', 'pid=,ppid=,command='], capture_output=True, text=True).stdout.splitlines():
        m = re.match(r'\s*(\d+)\s+(\d+)\s+(.*)', line)
        if m:
            table[int(m.group(1))] = (int(m.group(2)), m.group(3))
    splash = [p for p, (pp, cmd) in table.items() if cfg['splashDriver'] in cmd]
    out['splashParent'] = table.get(table[splash[0]][0], (0, ''))[1] if splash else None
    out['held'] = wait(held, 60)
    state['held'] = True
    out['face'] = wait(face, 60)
    out['faceAt'] = len(raw)
    out['blankAfterHeld'] = state['blank']
    send('\r')
    out['ready'] = wait(ready, 60)
    idle(0.5)
    leave()
elif case == 'skip':
    idle(0.3)
    send('abc')
    idle(0.3)
    enter = ms()
    send('\r')
    out['held'] = wait(held, 30)
    out['heldAfterEnter'] = None if out['held'] is None else round(out['held'] - enter, 1)
    out['face'] = wait(face, 60)
    send('\r')
    out['ready'] = wait(ready, 60)
    idle(0.5)
    out['composer'] = composer()
    leave()
elif case in ('early-direct', 'early-in-reply'):
    out['held'] = wait(held, 30)
    out['heldAfterPaint'] = None if out['held'] is None or out['paint'] is None else round(out['held'] - out['paint'], 1)
    out['face'] = wait(face, 60)
    send('\r')
    out['ready'] = wait(ready, 60)
    idle(0.5)
    leave()
elif case == 'cancel':
    idle(0.5)
    out['sentAt'] = len(raw)
    send('\x03')
elif case == 'typeahead':
    out['held'] = wait(held, 60)
    send('hello')
    out['face'] = wait(face, 60)
    send('\r')
    out['ready'] = wait(ready, 60)
    idle(0.5)
    out['composer'] = composer()
    leave()
end = time.monotonic() + 30
while state['alive'] and time.monotonic() < end:
    pump(0.05)
if state['alive']:
    os.kill(pid, 9)
_, status = os.waitpid(pid, 0)
out['code'] = os.waitstatus_to_exitcode(status)
open(cfg['rawOut'], 'wb').write(bytes(raw))
json.dump(out, open(cfg['out'], 'w'))
`)
  interface PtyLeg {
    out: { paint: number | null; held?: number | null; face?: number | null; faceAt?: number; ready?: number | null; splashParent?: string | null; blankAfterHeld?: number; heldAfterEnter?: number | null; heldAfterPaint?: number | null; composer?: string; sentAt?: number; code: number } | null
    raw: Buffer
    stderr: string
  }
  const runPty = (tag: string, argv: string[], env: NodeJS.ProcessEnv): PtyLeg => {
    for (const f of ['splash-action.json', 'splash-action.txt', 'boot-attempts.json']) rmSync(join(HOME, f), { force: true })
    const cfgPath = join(scratch, `${tag}-cfg.json`)
    const outPath = join(scratch, `${tag}-out.json`)
    const rawPath = join(scratch, `${tag}.raw`)
    writeFileSync(cfgPath, JSON.stringify({ case: tag, argv, cwd: ROOT, cols: COLS, rows: ROWS, splashDriver: join(app, SPLASH_DRIVER), out: outPath, rawOut: rawPath }))
    const r = spawnSync(PY, [driverPath, cfgPath], { encoding: 'utf8', env, timeout: vshotBudgetMs(180_000) })
    const out = existsSync(outPath) ? (JSON.parse(readFileSync(outPath, 'utf8')) as PtyLeg['out']) : null
    return { out, raw: existsSync(rawPath) ? readFileSync(rawPath) : Buffer.alloc(0), stderr: `status ${r.status} · ${(r.stderr ?? '').slice(-400)}` }
  }
  const ALT_ON = Buffer.from('\x1b[?1049h')
  const SYNC_OFF = Buffer.from('\x1b[?2026l')
  const HINT = Buffer.from('starting…', 'utf8')
  const splashSegment = (raw: Buffer): Buffer | null => {
    const from = raw.indexOf(ALT_ON)
    const hint = raw.indexOf(HINT)
    const to = hint === -1 ? -1 : raw.indexOf(SYNC_OFF, hint)
    return from === -1 || to === -1 ? null : raw.subarray(from, to + SYNC_OFF.length)
  }

  const alone = runPty('alone', [node ?? 'node', join(app, SPLASH_DRIVER)], legEnv({ MERCURY_SPLASH_DELEGATED: '1' }))
  const aloneSegment = splashSegment(alone.raw)
  check('alone: the splash played its ripple to the hold by itself', alone.out?.code === 0 && aloneSegment !== null, alone.stderr)

  const perfDir = join(HOME, 'startup-perf')
  rmSync(perfDir, { recursive: true, force: true })
  const beside = runPty('beside', [launcher], legEnv({ MERCURY_PROFILE_STARTUP: '1' }))
  const o = beside.out
  check('beside: the launcher started Mercury and the session ended with exit 0', o !== null && o.code === 0 && o.face !== null && o.ready !== null, `${JSON.stringify(o)} · ${beside.stderr}`)
  check('beside: while the ripple plays, the splash is the runtime\'s own child (the runtime is up, not waiting behind the launcher)', /mercury\.mjs/.test(o?.splashParent ?? ''), `parent: ${o?.splashParent ?? 'no splash process seen'}`)
  const profiles = existsSync(perfDir) ? readdirSync(perfDir).map(f => readFileSync(join(perfDir, f), 'utf8')) : []
  const uiProfile = profiles.find(text => text.includes('launch_chat_start')) ?? ''
  const markAt = (name: string): number => {
    const m = new RegExp(`\\[\\+([\\d.]+)ms\\] \\([^)]*\\) ${name}\\b`).exec(uiProfile)
    return m ? Number(m[1]) : NaN
  }
  check('beside: the session code loaded while the splash played (main_tsx_entry before cli_entry in the runtime\'s own startup profile)', markAt('main_tsx_entry') < markAt('cli_entry'), `main_tsx_entry ${markAt('main_tsx_entry')} ms · cli_entry ${markAt('cli_entry')} ms · ${profiles.length} profile(s)`)
  const besideSegment = splashSegment(beside.raw)
  check('beside: every byte from the splash\'s alternate-screen entry to its hold frame is the splash\'s own — byte-identical to the splash alone (the runtime wrote nothing meanwhile; the ripple is intact)', aloneSegment !== null && besideSegment !== null && besideSegment.equals(aloneSegment), `alone ${aloneSegment?.length ?? 'none'} bytes · beside ${besideSegment?.length ?? 'none'} bytes`)
  const holdEnd = besideSegment === null ? -1 : beside.raw.indexOf(besideSegment) + besideSegment.length
  const reentry = holdEnd === -1 ? -1 : beside.raw.indexOf(ALT_ON, holdEnd)
  check('beside: the face took the held screen over — no alternate-screen re-entry before it painted, no blank frame', holdEnd !== -1 && (reentry === -1 || reentry > (o?.faceAt ?? 0)) && o?.blankAfterHeld === 0, `re-entry at ${reentry} · face at ${o?.faceAt} · blank frames ${o?.blankAfterHeld}`)

  const skip = runPty('skip', [launcher], legEnv())
  check('skip: Enter during the ripple ends it at once (the hold frame within a second of the key)', skip.out?.heldAfterEnter !== null && skip.out?.heldAfterEnter !== undefined && skip.out.heldAfterEnter < 1000, `${JSON.stringify(skip.out)} · ${skip.stderr}`)
  check('skip: the keys typed during the ripple went to the splash, never to the session (an empty composer), exit 0', skip.out?.ready !== null && !(skip.out?.composer ?? 'abc').includes('abc') && skip.out?.code === 0, JSON.stringify(skip.out))

  const askingEnv = legEnv({ COLORTERM: '' })
  for (const k of ['FORCE_COLOR', 'TMUX', 'STY', 'TERM_PROGRAM', 'WT_SESSION', 'KITTY_WINDOW_ID']) delete askingEnv[k]
  const earlyLegs = [
    { variant: 'early-direct', env: legEnv(), typed: 'before the splash paints', inTrueColour: false },
    { variant: 'early-in-reply', env: askingEnv, typed: "in one read with the terminal's answer about its colour depth", inTrueColour: true },
  ]
  for (const leg of earlyLegs) {
    const early = runPty(leg.variant, [launcher], leg.env)
    const held = early.out?.heldAfterPaint
    check(
      `${leg.variant}: an Enter typed ${leg.typed} skips the ripple as one typed during it does (the hold frame within a second of the first frame${leg.inTrueColour ? ', in true colour' : ''}), and the session opens with exit 0`,
      held !== null && held !== undefined && held < 1000 && early.out?.ready !== null && early.out?.code === 0 && (!leg.inTrueColour || early.raw.includes(Buffer.from('\x1b[38;2;'))),
      `${JSON.stringify(early.out)} · ${early.stderr} · an Enter read before the ripple starts reaches handleKey in assets/splash/mercury-splash.mjs with inRipple still false`,
    )
  }

  const cancelled = runPty('cancel', [launcher], legEnv())
  const tail = cancelled.out?.sentAt === undefined ? Buffer.alloc(0) : cancelled.raw.subarray(cancelled.out.sentAt)
  check('cancel: Ctrl-C during the ripple stands the boot down with exit 0', cancelled.out?.code === 0, `${JSON.stringify(cancelled.out)} · ${cancelled.stderr}`)
  check('cancel: the screen was restored (alternate screen left, cursor shown) and the session never painted', tail.includes(Buffer.from('\x1b[?1049l')) && tail.includes(Buffer.from('\x1b[?25h')) && !tail.includes(Buffer.from('New Session')))

  const ahead = runPty('typeahead', [launcher], legEnv())
  check('type-ahead: keys typed once the hold frame shows land in the composer', ahead.out?.composer === 'hello' && ahead.out.code === 0, `${JSON.stringify(ahead.out)} · ${ahead.stderr}`)
  for (const f of ['splash-action.json', 'splash-action.txt', 'boot-attempts.json']) rmSync(join(HOME, f), { force: true })
  rmSync(perfDir, { recursive: true, force: true })
  rmSync(scratch, { recursive: true, force: true })
}

console.log('\n============================================================')
if (failures === 0) {
  console.log(' ✅ DIRECT-SPLASH PROOFS PASS')
  process.exit(0)
}
console.log(` ❌ ${failures} CHECK(S) FAILED`)
process.exit(1)
