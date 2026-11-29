#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { gitSubcommandArgv } from '../lib/git.ts'
import { mountOffscreen, pinScratchHome, releaseScratchHome, settle, waitFor } from '../lib/settingsPopupHarness.js'

const realNow = Date.now.bind(Date)
let skew = 0
Date.now = () => realNow() + skew

const home = pinScratchHome('activity-panel-git-fresh')
delete process.env.MERCURY_HOME
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC = '1'
process.env.MERCURY_BOOT_PREFLIGHT = '0'
process.env.HOME = home
process.env.XDG_CONFIG_HOME = home
process.env.GIT_CONFIG_GLOBAL = '/dev/null'
process.env.GIT_CONFIG_SYSTEM = '/dev/null'
const REAL_GIT = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
const REPO = join(home, 'repo')
const NON_REPO = join(home, 'not-a-repo')
const SHIM_DIR = join(home, 'git-shim')
const SHIM_LOG = join(SHIM_DIR, 'log')
for (const dir of [REPO, NON_REPO, SHIM_DIR, join(SHIM_DIR, 'ord'), join(SHIM_DIR, 'pair')]) {
  mkdirSync(dir, { recursive: true })
}
writeFileSync(SHIM_LOG, '')
writeFileSync(
  join(SHIM_DIR, 'git'),
  `#!/usr/bin/perl
use strict; use Time::HiRes qw(time sleep);
my $dir = '${SHIM_DIR}'; my $real = '${REAL_GIT}'; my $log = "$dir/log";
my $args = join(' ', @ARGV);
my $kind = $args =~ /(?:^| )status --porcelain/ ? 'status' : $args =~ /(?:^| )rev-list --count/ ? 'revlist' : 'other';
sub note { open(my $fh, '>>', $log); printf $fh "%.3f %d %s\\n", time, $$, $_[0]; close $fh; }
sub first_line { open(my $s, '<', $_[0]) or return 0; my $v = <$s>; close $s; return $v + 0; }
my $ord = 0;
if ($kind eq 'status') { $ord = 1; $ord++ while !mkdir("$dir/ord/$ord"); }
my $nap = 0;
$nap = first_line("$dir/slow-status") if $kind eq 'status' && -e "$dir/slow-status";
$nap = first_line("$dir/slow-revlist") if $kind eq 'revlist' && -e "$dir/slow-revlist";
if ($kind eq 'status' && -e "$dir/pair-mode") {
  open(my $p, '>', "$dir/pair/$$"); close $p;
  sleep(0.25);
  opendir(my $d, "$dir/pair"); my @pids = sort { $a <=> $b } grep { /^\\d+$/ } readdir($d); closedir $d;
  open(my $s, '<', "$dir/pair-mode"); my ($long, $short) = split(' ', <$s>); close $s;
  $nap = ($pids[0] == $$) ? $long : $short;
}
note("start $kind#$ord nap=$nap $args");
if ($kind eq 'status' && -e "$dir/kill-status-once") {
  my $hold = first_line("$dir/kill-status-once");
  if (unlink("$dir/kill-status-once")) {
    sleep($hold) if $hold > 0;
    note("end $kind#$ord killed");
    kill 'KILL', $$;
  }
}
if ($kind eq 'status' && -e "$dir/kill-status") {
  note("end $kind#$ord killed");
  kill 'KILL', $$;
}
my $rc = system { $real } 'git', @ARGV; $rc = $rc >> 8;
sleep($nap) if $nap > 0;
note("end $kind#$ord rc=$rc");
exit $rc;
`,
)
chmodSync(join(SHIM_DIR, 'git'), 0o755)

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(REAL_GIT, ['-c', 'user.email=prover@example.invalid', '-c', 'user.name=prover', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

const APP_FILE = join(REPO, 'app.txt')
git(REPO, 'init', '-q', '-b', 'master')
writeFileSync(APP_FILE, 'alpha\nbeta\n')
git(REPO, 'add', 'app.txt')
git(REPO, 'commit', '-qm', 'seed')

process.env.PATH = `${SHIM_DIR}${delimiter}${process.env.PATH ?? ''}`
process.chdir(REPO)

type LogRow = { t: number; pid: number; ev: string; tag: string; rest: string }
function logRows(): LogRow[] {
  return readFileSync(SHIM_LOG, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const [t, pid, ev, tag, ...rest] = line.split(' ')
      return { t: Number(t), pid: Number(pid), ev: ev!, tag: tag!, rest: rest.join(' ') }
    })
}
const markLog = (): number => logRows().length
function sinceMark(m: number): { started: number; status: number; running: number; maxStatus: number } {
  const part = logRows().slice(m)
  const starts = part.filter(row => row.ev === 'start')
  const ends = part.filter(row => row.ev === 'end')
  const events: Array<[number, number]> = []
  for (const s of starts) {
    if (!s.tag.startsWith('status')) continue
    const e = ends.find(row => row.pid === s.pid)
    events.push([s.t, 1], [e ? e.t : Number.POSITIVE_INFINITY, -1])
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  let cur = 0
  let maxStatus = 0
  for (const [, delta] of events) {
    cur += delta
    if (cur > maxStatus) maxStatus = cur
  }
  return {
    started: starts.length,
    status: starts.filter(row => gitSubcommandArgv(row.rest.replace(/^nap=\S+ /, '').split(' ')).join(' ').startsWith('status --porcelain')).length,
    running: starts.filter(s => !ends.some(e => e.pid === s.pid)).length,
    maxStatus,
  }
}
const waitIdle = (bound = 20_000): Promise<boolean> => waitFor(() => sinceMark(0).running === 0, bound)

const React = await import('react')
const { enableConfigs } = await import('../../src/platform/settings/config.js')
enableConfigs()
const bootstrap = await import('../../src/boot/process-state/processState.js')
bootstrap.setOriginalCwd(REPO)
bootstrap.setCwdState(REPO)
bootstrap.setProjectRoot(REPO)

const { App } = await import('../../src/boot/App.js')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.js')
const { CompactSessionOverview } = await import('../../src/screen/tasks/background-tasks/overview.js')
const { getVitals, pokeVitals, subscribeVitals } = await import('../../src/screen/app-state/vitalsBus.js')
const { _gitFactsForTesting, getGitState, gitProbeNote, markGitTreeSuspect, subscribeGitFacts } = await import('../../src/platform/git/git.js')
const { regroundGitWatch } = await import('../../src/platform/git/gitFilesystem.js')
const { NoSessionConnector } = await import('../../src/engine/connector/noSessionConnector.js')
const { setFocusedSessionConnector, releaseFocusedSessionConnector } = await import('../../src/engine/connector/focusedConnector.js')

class CounterConnector extends NoSessionConnector {
  private added = 0
  private removed = 0
  private readonly modelListeners = new Set<() => void>()

  override workspace() {
    return { ...super.workspace(), cwd: process.cwd(), projectRoot: process.cwd() }
  }

  override usage() {
    return { ...super.usage(), totalLinesAdded: this.added, totalLinesRemoved: this.removed }
  }

  override subscribeModel(listener?: () => void): () => void {
    if (listener === undefined) return () => {}
    this.modelListeners.add(listener)
    return () => {
      this.modelListeners.delete(listener)
    }
  }

  setFileCounters(added: number, removed: number): void {
    this.added = added
    this.removed = removed
    for (const listener of this.modelListeners) listener()
  }

  bumpCounter(): void {
    this.setFileCounters(this.added + 1, this.removed)
  }
}

let failures = 0
let checks = 0
function check(label: string, good: boolean, detail = ''): void {
  checks++
  if (!good) failures++
  console.log(`[${good ? 'PASS' : 'FAIL'}] ${label}${!good && detail ? ` — ${detail}` : ''}`)
}

const connector = new CounterConnector()
setFocusedSessionConnector(connector)
const unsubWindow = subscribeVitals(() => {}, true)

const h = React.createElement
const state = getDefaultAppState()
const mountPanel = () =>
  mountOffscreen(h(App, { initialState: state, getFpsMetrics: () => undefined, children: h(CompactSessionOverview) }), 80, 24)
const repoLineOf = (lines: string[]): string | undefined => lines.find(line => /^repository\s/.test(line))

try {
  const warmed = await waitFor(() => getVitals().git?.isClean === true, 5000)
  await waitIdle()
  check('window initial git probe caches clean', warmed, JSON.stringify(getVitals().git))

  const closedMark = markLog()
  writeFileSync(APP_FILE, 'alpha edited\nbeta\n')
  pokeVitals()
  await settle(350)
  const closedSeen = sinceMark(closedMark)
  check('panel closed: editing a tracked file spawns zero extra git probes', closedSeen.started === 0, `started=${closedSeen.started}`)
  check('panel closed: vitals cache stays clean while unopened', getVitals().git?.isClean === true, JSON.stringify(getVitals().git))

  {
    const m = markLog()
    const panel = await mountPanel()
    try {
      const changed = await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · changed · 0 unpushed'), 5000)
      await waitIdle()
      check('panel opened after tracked-file edit reads changed', changed, repoLineOf(panel.lines()) ?? panel.lines().join(' | '))
      const seen = sinceMark(m)
      check('opening the panel ran one fresh git status probe', seen.status === 1, `status=${seen.status}`)
    } finally {
      panel.unmount()
    }
  }

  git(REPO, 'add', 'app.txt')
  git(REPO, 'commit', '-qm', 'clean again')
  {
    const panel = await mountPanel()
    try {
      const clean = await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · clean · 0 unpushed'), 5000)
      await waitIdle()
      check('panel opened after commit reads clean', clean, repoLineOf(panel.lines()) ?? panel.lines().join(' | '))
      const idleMark = markLog()
      writeFileSync(APP_FILE, 'alpha edited\nbeta\ngamma\n')
      await settle(350)
      const idleSeen = sinceMark(idleMark)
      check('panel open and idle: no polling runs before file counters move', idleSeen.status === 0, `status=${idleSeen.status}`)
      const moveMark = markLog()
      connector.setFileCounters(3, 1)
      const flipped = await waitFor(
        () =>
          panel.lines().some(line => line.includes('+3 / -1 lines')) &&
          (repoLineOf(panel.lines()) ?? '').includes('master · changed · 0 unpushed'),
        5000,
      )
      await waitIdle()
      check('panel open: moving file counters re-reads git fresh and paints changed', flipped, panel.lines().join(' | '))
      const moveSeen = sinceMark(moveMark)
      check('moving file counters ran one fresh git status probe', moveSeen.status === 1, `status=${moveSeen.status}`)
    } finally {
      panel.unmount()
    }
  }

  git(REPO, 'add', 'app.txt')
  git(REPO, 'commit', '-qm', 'before untracked')
  {
    const panel = await mountPanel()
    try {
      await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · clean · 0 unpushed'), 5000)
      await waitIdle()
    } finally {
      panel.unmount()
    }
  }

  writeFileSync(join(REPO, 'untracked.txt'), 'new file\n')
  {
    const panel = await mountPanel()
    try {
      const changed = await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · changed · 0 unpushed'), 5000)
      await waitIdle()
      check('untracked new file only: panel opened reads changed', changed, repoLineOf(panel.lines()) ?? panel.lines().join(' | '))
    } finally {
      panel.unmount()
    }
  }

  git(REPO, 'add', 'untracked.txt')
  {
    const panel = await mountPanel()
    try {
      const changed = await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · changed · 0 unpushed'), 5000)
      await waitIdle()
      check('staged change inside floor window: panel opened reads changed', changed, repoLineOf(panel.lines()) ?? panel.lines().join(' | '))
    } finally {
      panel.unmount()
    }
  }

  git(REPO, 'commit', '-qm', 'committed untracked')
  {
    const panel = await mountPanel()
    try {
      const clean = await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · clean · 0 unpushed'), 5000)
      await waitIdle()
      check('committed tree inside floor window: panel opened reads clean', clean, repoLineOf(panel.lines()) ?? panel.lines().join(' | '))
    } finally {
      panel.unmount()
    }
  }

  await settle(2200)
  await waitIdle()
  skew += 61_000
  pokeVitals()
  await settle(300)
  await waitIdle()
  skew += 61_000
  {
    const panel = await mountPanel()
    try {
      const clean = await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · clean · 0 unpushed'), 5000)
      await waitIdle()
      await settle(1500)
      const began = realNow()
      spawnSync('/bin/sh', ['-c', `printf 'staged\\n' >> "$1" && "$2" -C "$3" add app.txt`, 'sh', APP_FILE, REAL_GIT, REPO])
      const landed = await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · changed · 0 unpushed'), 6000)
      const elapsedMs = realNow() - began
      await waitIdle()
      check('git add 1.5 s after panel open lands without waiting for the 60 s floor', clean && landed && elapsedMs < 6000, `landed=${landed} elapsed=${elapsedMs}ms row=${repoLineOf(panel.lines())}`)
    } finally {
      panel.unmount()
    }
  }

  git(REPO, 'commit', '-qm', 'clean before burst')
  await settle(2200)
  await waitIdle()
  skew += 61_000
  pokeVitals()
  await waitFor(() => getVitals().git?.isClean === true, 5000)
  await waitIdle()
  {
    const panel = await mountPanel()
    try {
      await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · clean · 0 unpushed'), 5000)
      await waitIdle()
      writeFileSync(join(SHIM_DIR, 'slow-status'), '2\n')
      const m = markLog()
      let footerMs = -1
      for (let i = 0; i < 10; i++) {
        writeFileSync(APP_FILE, `burst-${i}\n`)
        connector.bumpCounter()
        await settle(80)
        if (i === 4) {
          const asked = realNow()
          await getGitState({ untrackedFiles: 'normal' })
          footerMs = realNow() - asked
        }
      }
      const changed = await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · changed · 0 unpushed'), 15_000)
      await waitIdle()
      await settle(300)
      const seen = sinceMark(m)
      check('burst of 10 counter moves over held status spawns at most 2 status probes and never more than 1 alive', seen.status <= 2 && seen.maxStatus <= 1, `status=${seen.status} maxStatus=${seen.maxStatus}`)
      check('burst ends on the latest truth (changed)', changed && (repoLineOf(panel.lines()) ?? '').includes('master · changed · 0 unpushed'), repoLineOf(panel.lines()))
      check('footer non-fresh read during panel burst returns immediately without waiting behind slow status', footerMs >= 0 && footerMs < 300, `footerMs=${footerMs}`)
    } finally {
      rmSync(join(SHIM_DIR, 'slow-status'), { force: true })
      panel.unmount()
    }
  }

  git(REPO, 'add', '-A')
  git(REPO, 'commit', '-qm', 'clean before order')
  await settle(2200)
  await waitIdle()
  skew += 61_000
  pokeVitals()
  await waitFor(() => getVitals().git?.isClean === true, 5000)
  await waitIdle()
  {
    const panel = await mountPanel()
    try {
      await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · clean · 0 unpushed'), 5000)
      await waitIdle()
      for (const name of readdirSync(join(SHIM_DIR, 'pair'))) rmSync(join(SHIM_DIR, 'pair', name))
      writeFileSync(join(SHIM_DIR, 'slow-status'), '1.0\n')
      writeFileSync(APP_FILE, 'older-edit\n')
      connector.bumpCounter()
      await settle(250)
      writeFileSync(join(SHIM_DIR, 'pair-mode'), '3.5 0.2\n')
      connector.bumpCounter()
      await settle(150)
      connector.bumpCounter()
      const sawChanged = await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · changed · 0 unpushed'), 5000)
      rmSync(join(SHIM_DIR, 'pair-mode'), { force: true })
      rmSync(join(SHIM_DIR, 'slow-status'), { force: true })
      await settle(600)
      spawnSync('/bin/sh', ['-c', `"$1" -C "$2" show HEAD:app.txt > "$3"`, 'sh', REAL_GIT, REPO, APP_FILE])
      connector.bumpCounter()
      await waitIdle()
      await settle(300)
      pokeVitals()
      await settle(500)
      const finalRow = repoLineOf(panel.lines()) ?? ''
      check('older probe never lands over a newer clean read after restore', sawChanged && finalRow.includes('master · clean · 0 unpushed') && getVitals().git?.isClean === true, `sawChanged=${sawChanged} row=${finalRow} vitals=${JSON.stringify(getVitals().git)}`)
    } finally {
      rmSync(join(SHIM_DIR, 'pair-mode'), { force: true })
      rmSync(join(SHIM_DIR, 'slow-status'), { force: true })
      panel.unmount()
    }
  }

  git(REPO, 'add', '-A')
  if (git(REPO, 'status', '--porcelain') !== '') git(REPO, 'commit', '-qm', 'clean before fault')
  await settle(2200)
  await waitIdle()
  skew += 61_000
  await getGitState({ untrackedFiles: 'normal' })
  await waitIdle()
  {
    const floorBefore = _gitFactsForTesting().entries.clean.notBefore
    markGitTreeSuspect('tree')
    writeFileSync(join(SHIM_DIR, 'kill-status'), '1\n')
    const panel = await mountPanel()
    try {
      await settle(600)
      await waitIdle()
    } finally {
      rmSync(join(SHIM_DIR, 'kill-status'), { force: true })
      panel.unmount()
    }
    const after = _gitFactsForTesting().entries.clean
    check(
      'faulted panel status leaves shared failures, floor, probe note, and stale mark intact',
      after.failures === 0 && after.notBefore === floorBefore && gitProbeNote() === null && after.dirty === true,
      `failures=${after.failures} notBeforeDelta=${after.notBefore - floorBefore} note=${gitProbeNote()} dirty=${after.dirty}`,
    )
  }

  await settle(2200)
  await waitIdle()
  skew += 61_000
  await getGitState({ untrackedFiles: 'normal' })
  await waitIdle()
  skew += 61_000
  {
    let told = 0
    const untell = subscribeGitFacts(() => { told++ })
    try {
      writeFileSync(APP_FILE, 'staged-steal\n')
      git(REPO, 'add', 'app.txt')
      const panel = await mountPanel()
      panel.unmount()
      const updated = await waitFor(() => getVitals().git?.isClean === false && told >= 1, 4000)
      await waitIdle()
      check('panel opened and closed at once over staged change tells facts listeners and updates footer promptly', updated, `isClean=${getVitals().git?.isClean} told=${told}`)
    } finally {
      untell()
    }
  }

  git(REPO, 'commit', '-qm', 'clean before reground')
  await settle(2200)
  await waitIdle()
  skew += 61_000
  await getGitState({ untrackedFiles: 'normal' })
  await waitIdle()
  {
    writeFileSync(join(SHIM_DIR, 'slow-status'), '0.8\n')
    try {
      const p1 = getGitState({ untrackedFiles: 'normal', fresh: true, keepFloor: true })
      await settle(100)
      const p2 = getGitState({ untrackedFiles: 'normal', fresh: true, keepFloor: true })
      await settle(100)
      regroundGitWatch()
      const f = getGitState({ untrackedFiles: 'normal' })
      const [, , footerAfter] = await Promise.all([p1, p2, f])
      await waitIdle()
      check('reground during overlapping panel reads leaves footer answering clean on a clean tree', footerAfter?.isClean === true, JSON.stringify(footerAfter))
    } finally {
      rmSync(join(SHIM_DIR, 'slow-status'), { force: true })
    }
  }

  {
    const mercuryDir = join(REPO, '.mercury')
    mkdirSync(mercuryDir, { recursive: true })
    writeFileSync(join(mercuryDir, 'settings.local.json'), '{}\n')
    const panel = await mountPanel()
    try {
      await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · clean · 0 unpushed'), 5000)
      await waitIdle()
      writeFileSync(join(SHIM_DIR, 'slow-revlist'), '1.5\n')
      const healthRead = getGitState({ fresh: true })
      await settle(350)
      connector.bumpCounter()
      const health = await healthRead
      await waitIdle()
      check('health fresh all-mode read still reports changed over untracked .mercury/ during panel normal read', health?.isClean === false, JSON.stringify(health))
    } finally {
      rmSync(join(SHIM_DIR, 'slow-revlist'), { force: true })
      rmSync(mercuryDir, { recursive: true, force: true })
      panel.unmount()
    }
  }

  git(REPO, 'add', '-A')
  if (git(REPO, 'status', '--porcelain') !== '') git(REPO, 'commit', '-qm', 'clean before swallow')
  await settle(2200)
  await waitIdle()
  skew += 61_000
  await getGitState({ untrackedFiles: 'normal' })
  await waitIdle()
  await waitFor(() => _gitFactsForTesting().entries.clean.dirty === false, 4000)
  await settle(300)
  skew += 61_000
  {
    let told = 0
    const untell = subscribeGitFacts(() => { told++ })
    try {
      writeFileSync(APP_FILE, 'swallow-staged\n')
      git(REPO, 'add', 'app.txt')
      const marked = await waitFor(() => _gitFactsForTesting().entries.clean.dirty === true, 4000)
      writeFileSync(join(SHIM_DIR, 'kill-status-once'), '0.9\n')
      const m = markLog()
      const panel = await mountPanel()
      try {
        await waitFor(() => logRows().slice(m).some(row => row.ev === 'end' && row.rest.includes('killed')), 5000)
        await settle(100)
      } finally {
        panel.unmount()
      }
      const landed = await waitFor(() => getVitals().git?.isClean === false && told >= 1, 4000)
      await waitIdle()
      check('panel read faulting inside settle window re-arms recompute and notifies listeners promptly', marked && landed, `marked=${marked} isClean=${getVitals().git?.isClean} told=${told}`)
    } finally {
      rmSync(join(SHIM_DIR, 'kill-status-once'), { force: true })
      untell()
    }
  }

  git(REPO, 'commit', '-qm', 'clean before reground-health')
  await settle(2200)
  await waitIdle()
  skew += 61_000
  await getGitState({ untrackedFiles: 'normal' })
  await waitIdle()
  {
    writeFileSync(APP_FILE, 'edited-across-reground\n')
    writeFileSync(join(SHIM_DIR, 'slow-status'), '0.8\n')
    try {
      const healthRead = getGitState({ fresh: true })
      await settle(200)
      regroundGitWatch()
      const health = await healthRead
      await waitIdle()
      check('fresh read in flight across a reground answers its own probe over the replaced entry', health?.isClean === false, JSON.stringify(health))
    } finally {
      rmSync(join(SHIM_DIR, 'slow-status'), { force: true })
    }
  }

  process.chdir(NON_REPO)
  bootstrap.setCwdState(NON_REPO)
  bootstrap.setProjectRoot(NON_REPO)
  regroundGitWatch()
  await settle(200)
  await waitIdle()
  {
    const m = markLog()
    const panel = await mountPanel()
    try {
      const painted = await waitFor(() => panel.lines().some(line => line.includes('Session statistics')) && repoLineOf(panel.lines()) === undefined, 5000)
      await settle(300)
      const openSeen = sinceMark(m)
      check('folder that is no repository: panel paints no repository row', painted && repoLineOf(panel.lines()) === undefined, panel.lines().join(' | '))
      check('folder that is no repository: opening panel spawns zero git processes', openSeen.started === 0, `started=${openSeen.started}`)
      const moveMark = markLog()
      for (let i = 0; i < 3; i++) {
        connector.bumpCounter()
        await settle(150)
      }
      await waitIdle()
      const moveSeen = sinceMark(moveMark)
      check('folder that is no repository: counter moves spawn zero git processes', moveSeen.started === 0, `started=${moveSeen.started}`)
    } finally {
      panel.unmount()
    }
  }
} finally {
  Date.now = realNow
  unsubWindow()
  releaseFocusedSessionConnector()
  await waitIdle(10_000)
  await releaseScratchHome(home)
}

console.log(`\nactivity-panel-git-fresh: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
