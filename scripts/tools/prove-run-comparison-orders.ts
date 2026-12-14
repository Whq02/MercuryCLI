#!/usr/bin/env bun
import type { TestCaseResult, TestRunRecord } from '../../src/integrations/ide/pythonTests.ts'
import { compareRuns, comparisonWords, pickBaseline, type RunComparison } from '../../src/integrations/ide/runComparison.ts'

const WHERE = 'compareRuns and pickBaseline in src/integrations/ide/runComparison.ts pair two recorded runs by case id and name what the pair does not show'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}

function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

type Source = 'bug' | 'other' | 'fixed' | 'broken'
type Form = 'strict' | 'weak' | 'skipping'
type Lane = 'unittest' | 'node-test'
type Outcome = 'passed' | 'failed' | 'errored' | 'skipped' | 'absent'
type Truth = { record: TestRunRecord; lane: Lane; source: Source; form: Form; version: number; pinned: boolean; tree: string | null; reproducer: Outcome; bystander: boolean; noted: boolean }
type Subject = { compareRuns: typeof compareRuns; pickBaseline: typeof pickBaseline }

const met = new Map<string, number>()
function meet(what: string): void {
  met.set(what, (met.get(what) ?? 0) + 1)
}

const ROOT = '/work/project'
const FILE = { unittest: 'tests/test_slug.py', 'node-test': 'test/slug.test.mjs' } as const
const CASE = { unittest: 'tests.test_slug.Slug.test_slug', 'node-test': 'test/slug.test.mjs::slug regression' } as const
const BYSTANDER = { unittest: 'tests.test_slug.Slug.test_kept', 'node-test': 'test/slug.test.mjs::kept' } as const
const NOTE = 'exit 3 with no recorded failure — inspect the output artifact'

function reproducerOutcome(lane: Lane, source: Source, form: Form, selected: boolean): Outcome {
  if (!selected) return 'absent'
  if (form === 'skipping') return lane === 'unittest' ? 'skipped' : 'absent'
  if (form === 'weak' || source === 'fixed') return 'passed'
  return source === 'broken' && lane === 'unittest' ? 'errored' : 'failed'
}

function failureText(lane: Lane, source: Source): string {
  if (source === 'broken') return lane === 'unittest' ? "Traceback (most recent call last):\n    call = importlib.import_module(\"slug\").slugify\nAttributeError: module 'slug' has no attribute 'slugify'" : 'slugify is not a function exported by ../src/slug.js'
  const token = `reproducer:${source === 'bug' ? 'reported' : 'other'}-behaviour returned "${source === 'bug' ? 'Hello-World' : 'HELLO'}"`
  return lane === 'unittest' ? `Traceback (most recent call last):\n    self.fail(f"reproducer:{kind}-behaviour {seen[0]} {seen[1][:200]}")\nAssertionError: ${token}` : token
}

function recordOf(index: number, lane: Lane, source: Source, form: Form, version: number, git: boolean, pinned: boolean, selected: boolean, bystander: boolean, noted: boolean): Truth {
  const reproducer = reproducerOutcome(lane, source, form, selected)
  const bare = (id: string): string => (lane === 'node-test' ? id.slice(id.indexOf('::') + 2) : id)
  const rows: TestCaseResult[] = []
  const passed: string[] = []
  const failed: string[] = []
  if (bystander) {
    passed.push(BYSTANDER[lane])
    if (lane === 'unittest') rows.push({ id: BYSTANDER[lane], outcome: 'passed' })
  }
  if (reproducer === 'passed') {
    passed.push(CASE[lane])
    if (lane === 'unittest') rows.push({ id: CASE[lane], outcome: 'passed' })
  }
  if (reproducer === 'failed' || reproducer === 'errored') {
    failed.push(CASE[lane])
    rows.push({ id: bare(CASE[lane]), outcome: reproducer, message: failureText(lane, source), ...(lane === 'node-test' ? { file: FILE[lane] } : {}) })
  }
  if (reproducer === 'skipped') rows.push({ id: CASE[lane], outcome: 'skipped' })
  const tree = git ? `tree-${source}-${form}-${version}` : null
  const record: TestRunRecord = {
    schema: 1,
    id: `run-${index}`,
    framework: lane,
    selection: pinned ? `file:${FILE[lane]}` : 'all',
    command: [lane],
    cwd: ROOT,
    interpreter: lane,
    startedAt: 1000 + index,
    durationMs: 1,
    counts: { passed: passed.length, failed: reproducer === 'failed' ? 1 : 0, skipped: reproducer === 'skipped' ? 1 : 0, errored: reproducer === 'errored' ? 1 : 0 },
    cases: rows,
    failures: failed,
    outputTail: [],
    exitCode: failed.length > 0 ? 1 : 0,
    tree,
    ...(noted ? { verdictNote: NOTE } : {}),
    ...(pinned ? { sources: { [FILE[lane]]: `sha-${form}-${version}` } } : {}),
    identities: { passed, failed },
  }
  return { record, lane, source, form, version, pinned, tree, reproducer, bystander, noted }
}

function idsOf(truth: Truth): string[] {
  return [...(truth.bystander ? [BYSTANDER[truth.lane]] : []), ...(truth.reproducer === 'absent' ? [] : [CASE[truth.lane]])]
}

function expectedTransition(earlier: Truth, later: Truth): string {
  const before = earlier.reproducer
  const after = later.reproducer
  if (before === 'absent' || after === 'absent' || before === 'skipped' || after === 'skipped') return 'not-compared'
  const bad = (outcome: Outcome): boolean => outcome === 'failed' || outcome === 'errored'
  if (!bad(before)) return bad(after) ? 'now-failing' : 'passing'
  if (!bad(after)) return 'now-passing'
  return before === after && failureText(earlier.lane, earlier.source) === failureText(later.lane, later.source) ? 'same-failure' : 'other-failure'
}

function judge(subject: Subject, one: Truth, other: Truth): string | null {
  const forward = subject.compareRuns(one.record, other.record)
  if (JSON.stringify(forward) !== JSON.stringify(subject.compareRuns(other.record, one.record))) return 'the answer depends on which run is named first'
  const [earlier, later] = one.record.startedAt <= other.record.startedAt ? [one, other] : [other, one]
  const shared = earlier.lane === later.lane && idsOf(earlier).some(id => idsOf(later).includes(id))
  if (one.record.id === other.record.id || !shared) return forward.state === 'incomparable' ? null : `compared two runs that share no test: ${JSON.stringify(forward).slice(0, 300)}`
  if (forward.state !== 'compared') return `refused a pair that shares a test: ${forward.reason}`
  for (const line of forward.unshown) meet(`not shown: ${line.slice(0, line.indexOf(':')).replace(/run-\d+/, 'a run')}`)
  const words = comparisonWords(forward)
  const sameTree = earlier.tree !== null && later.tree !== null && earlier.tree === later.tree
  const unknownTree = earlier.tree === null || later.tree === null
  const said = (part: string): boolean => forward.unshown.some(line => line.includes(part))
  if (said('saw the same tree') !== sameTree) return `same tree ${sameTree}, said ${said('saw the same tree')}`
  if (said('recorded no tree') !== unknownTree) return `unknown tree ${unknownTree}, said ${said('recorded no tree')}`
  const unpinned = !earlier.pinned || !later.pinned
  const edited = !unpinned && (earlier.form !== later.form || earlier.version !== later.version)
  if (said('pinned no test file') !== unpinned) return `unpinned ${unpinned}, said ${said('pinned no test file')}`
  if (said('changed between the runs') !== edited) return `test edited ${edited}, said ${said('changed between the runs')}`
  if ((forward.pinned !== null) !== (!unpinned && !edited)) return `pinned line ${forward.pinned}, unpinned ${unpinned}, edited ${edited}`
  for (const truth of [earlier, later]) {
    if (said(`that ${truth.record.id} ran cleanly: ${NOTE}`) !== truth.noted) return `run ${truth.record.id} ${truth.noted ? 'carries' : 'carries no'} note of its lane and the comparison says ${JSON.stringify(forward.unshown)}`
  }
  if (forward.unshown.length !== Number(sameTree || unknownTree) + Number(unpinned || edited) + Number(earlier.noted) + Number(later.noted)) return `not-shown lines ${JSON.stringify(forward.unshown)}`
  const item = forward.cases.find(row => row.id === CASE[earlier.lane])
  const both = earlier.reproducer !== 'absent' || later.reproducer !== 'absent'
  if ((item !== undefined) !== both) return `the reproducer case is ${item === undefined ? 'missing from' : 'invented in'} the comparison`
  if (item !== undefined) {
    if (item.transition !== expectedTransition(earlier, later)) return `transition ${item.transition}, expected ${expectedTransition(earlier, later)} for ${earlier.reproducer} → ${later.reproducer}`
    meet(item.transition)
    const skipped = earlier.reproducer === 'skipped' || later.reproducer === 'skipped'
    if (item.transition === 'not-compared' && (item.note ?? '').startsWith('skipped') !== (skipped && earlier.reproducer !== 'absent' && later.reproducer !== 'absent')) return `note '${item.note}' for ${earlier.reproducer} → ${later.reproducer}`
    for (const [truth, seen] of [[earlier, item.earlier], [later, item.later]] as const) {
      const reported = truth.reproducer === 'failed' && truth.source === 'bug'
      if ((seen?.reproducer?.saw === 'reported') !== reported) return `run ${truth.record.id} ${reported ? 'saw' : 'did not see'} the reported behaviour and the comparison says ${seen?.reproducer?.saw}`
      if ((seen?.reproducer !== undefined) !== (truth.reproducer === 'failed' && truth.source !== 'broken')) return `run ${truth.record.id} (${truth.source}, ${truth.reproducer}) carries reproducer words ${JSON.stringify(seen?.reproducer)}`
    }
    if (item.transition === 'now-passing' && forward.unshown.length === 0 && item.earlier?.reproducer?.saw === 'reported') {
      const sound = earlier.source === 'bug' && earlier.form === 'strict' && later.form === 'strict' && later.version === earlier.version && later.source === 'fixed' && earlier.tree !== later.tree && !earlier.noted && !later.noted
      if (!sound) return `a clean reported → passing pair that the history does not hold: ${JSON.stringify({ earlier: [earlier.source, earlier.form, earlier.version], later: [later.source, later.form, later.version] })}`
      if (!words.includes("earlier failure: the example's reported behaviour") || words.includes('not shown:')) return `the words of a clean pair: ${words}`
      meet('clean reported → passing')
    }
  }
  const kept = forward.cases.find(row => row.id === BYSTANDER[earlier.lane])
  if ((kept?.transition ?? null) !== (earlier.bystander && later.bystander ? 'passing' : earlier.bystander || later.bystander ? 'not-compared' : null)) return `the passing bystander is ${kept?.transition}`
  if (forward.cases.length !== new Set([...idsOf(earlier), ...idsOf(later)]).size) return `cases ${forward.cases.map(row => row.id).join(', ')}`
  return null
}

function judgeBaseline(subject: Subject, later: Truth, history: readonly Truth[]): string | Truth | null {
  const answer = subject.pickBaseline(later.record, history.map(truth => truth.record))
  const earlier = history
    .filter(truth => truth.record.id !== later.record.id && truth.record.startedAt <= later.record.startedAt && truth.lane === later.lane && idsOf(truth).some(id => idsOf(later).includes(id)))
    .sort((a, b) => b.record.startedAt - a.record.startedAt)
  const wanted = idsOf(later).length === 0
    ? undefined
    : (earlier.find(truth => truth.tree !== null && later.tree !== null && truth.tree !== later.tree) ?? earlier.find(truth => truth.tree === null || later.tree === null))
  const got = 'baseline' in answer ? answer.baseline.id : null
  meet(got === null ? 'no baseline' : 'a baseline')
  return got === (wanted?.record.id ?? null) ? (wanted ?? null) : `baseline ${got}, expected ${wanted?.record.id ?? null} for ${later.record.id} among ${earlier.map(truth => `${truth.record.id}:${truth.tree}`).join(' ')}`
}

function schedule(subject: Subject, seed: number, events: number): string | null {
  const next = random(seed)
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!
  const git = next() < 0.85
  const lane = pick<Lane>(['unittest', 'node-test'])
  const world = { source: pick<Source>(['bug', 'bug', 'bug', 'other', 'broken']), form: 'strict' as Form, version: 1 }
  const history: Truth[] = []
  for (let step = 0; step < events; step++) {
    const roll = next()
    if (roll < 0.2) world.source = pick<Source>(['bug', 'bug', 'fixed', 'fixed', 'fixed', 'other', 'broken'])
    else if (roll < 0.27) {
      world.form = pick<Form>(['strict', 'strict', 'weak', 'skipping'])
      world.version += next() < 0.5 ? 1 : 0
    } else if (roll < 0.62) {
      const selected = next() < 0.9
      history.push(recordOf(history.length, next() < 0.85 ? lane : pick<Lane>(['unittest', 'node-test']), world.source, world.form, world.version, git && next() < 0.95, next() < 0.85, selected, !selected || next() < 0.5, next() < 0.08))
    } else if (history.length > 0) {
      const later = next() < 0.5 ? history.at(-1)! : pick(history)
      const paired = next() < 0.4 ? pick(history) : judgeBaseline(subject, later, history)
      const fault = typeof paired === 'string' ? paired : paired === null ? null : judge(subject, paired, later)
      if (fault !== null) return `seed ${seed}, step ${step}: ${fault}`
    }
  }
  return null
}

function sweep(subject: Subject): string | null {
  for (let seed = 1; seed <= 400; seed++) {
    const fault = schedule(subject, seed, 60)
    if (fault !== null) return fault
  }
  return null
}

const real: Subject = { compareRuns, pickBaseline }
const held = sweep(real)
check('400 histories of 60 events (two lanes; the code, the test file and its form change between runs; runs pinned or not, in a repository or not, flagged by their lane or not): every comparison and every default baseline equals the history', held === null, held ?? '')
const kinds = ['now-passing', 'now-failing', 'same-failure', 'other-failure', 'passing', 'not-compared', 'clean reported → passing', 'not shown: an effect of a change', 'not shown: that the code differs between the runs', 'not shown: that the tests are the same', 'not shown: that a run ran cleanly', 'a baseline', 'no baseline']
check(`those histories met every kind of answer at least 20 times (${kinds.map(kind => `${kind} ${met.get(kind) ?? 0}`).join(' · ')})`, kinds.every(kind => (met.get(kind) ?? 0) >= 20))

const rewritten = (record: TestRunRecord, change: (text: string) => string): TestRunRecord => ({ ...record, cases: record.cases.map(row => (row.message === undefined ? row : { ...row, message: change(row.message) })) })
const unnoted = (record: TestRunRecord): TestRunRecord => {
  const copy = { ...record }
  delete copy.verdictNote
  return copy
}
const planted: Array<[string, Subject]> = [
  ['the test pin is not compared', { ...real, compareRuns: (a, b) => compareRuns(a, b.sources !== undefined && a.sources !== undefined ? { ...b, sources: a.sources } : b) }],
  ['a run without a pin counts as pinned', { ...real, compareRuns: (a, b) => compareRuns({ ...a, sources: a.sources ?? { [FILE[a.framework as Lane]]: 'sha' } }, { ...b, sources: b.sources ?? { [FILE[b.framework as Lane]]: 'sha' } }) }],
  ['the same tree is not noticed', { ...real, compareRuns: (a, b) => compareRuns(a, a.tree && a.tree === b.tree ? { ...b, tree: `${b.tree}-later` } : b) }],
  ['an unknown tree is taken as a different one', { ...real, compareRuns: (a, b) => compareRuns({ ...a, tree: a.tree ?? `guess-${a.id}` }, { ...b, tree: b.tree ?? `guess-${b.id}` }) }],
  ['any reproducer failure is called the reported behaviour', { ...real, compareRuns: (a, b) => compareRuns(rewritten(a, text => text.replaceAll('other-behaviour', 'reported-behaviour')), rewritten(b, text => text.replaceAll('other-behaviour', 'reported-behaviour'))) }],
  ['a failure outside the assertion is called the reported behaviour', { ...real, compareRuns: (a, b) => compareRuns(rewritten(a, text => `${text}\nreproducer:reported-behaviour`), rewritten(b, text => `${text}\nreproducer:reported-behaviour`)) }],
  ['a skipped test is dropped', { ...real, compareRuns: (a, b) => compareRuns({ ...a, cases: a.cases.filter(row => row.outcome !== 'skipped') }, { ...b, cases: b.cases.filter(row => row.outcome !== 'skipped') }) }],
  ['the argument order decides which run is earlier', { ...real, compareRuns: (a, b) => compareRuns({ ...a, startedAt: 0 }, { ...b, startedAt: 1 }) }],
  ['the note a lane left on a run is dropped', { ...real, compareRuns: (a, b) => compareRuns(unnoted(a), unnoted(b)) }],
  ['the default baseline is the newest earlier run, whatever its tree', { ...real, pickBaseline: (later, recorded) => pickBaseline({ ...later, tree: `only-${later.id}` }, recorded) }],
  ['the default baseline may share no test', { ...real, pickBaseline: (later, recorded) => pickBaseline(later, recorded.map(record => ({ ...record, identities: { passed: [...(record.identities?.passed ?? []), ...(later.identities?.passed ?? []), ...(later.identities?.failed ?? [])], failed: record.identities?.failed ?? [] } }))) }],
]
for (const [fault, subject] of planted) check(`planted fault, ${fault}: the same histories turn red`, sweep(subject) !== null)

const lone = recordOf(0, 'node-test', 'bug', 'strict', 1, true, true, true, false, false).record
const ninth: TestRunRecord = { ...lone, id: 'run-9', startedAt: 9000 }
const unnamed = (extra: Partial<TestRunRecord> = {}): TestRunRecord => {
  const record = { ...lone, ...extra }
  delete record.identities
  return record
}
const answers: Array<[string, RunComparison, string]> = [
  ['a run against itself', compareRuns(lone, lone), 'a run is not compared with itself'],
  ['a run recorded without case names', compareRuns(unnamed(), ninth), 'run-0 was recorded without case names'],
  ['a run that matched no test', compareRuns(unnamed({ verdict: 'no-match' }), ninth), 'run-0 matched no test'],
  ['a run of more cases than a record names', compareRuns(unnamed({ counts: { passed: 300, failed: 1, skipped: 0, errored: 0 } }), ninth), 'run-0 ran 301 cases and a record names at most 200'],
  ['runs of two project roots', compareRuns(lone, { ...ninth, cwd: '/work/other' }), 'run-0 ran in /work/project and run-9 in /work/other'],
  ['runs of two frameworks', compareRuns(lone, { ...ninth, framework: 'unittest' }), 'run-0 ran node-test and run-9 ran unittest'],
  ['runs that share no test', compareRuns(lone, { ...ninth, identities: { passed: ['test/other.test.mjs::other'], failed: [] }, cases: [] }), 'run-0 and run-9 ran no test in common'],
]
for (const [label, answer, reason] of answers) check(`${label} is not compared, and the reason is said`, answer.state === 'incomparable' && answer.reason.includes(reason) && comparisonWords(answer).startsWith('not comparable: '), JSON.stringify(answer))

console.log(`run comparison over event orders: ${failures} failed`)
process.exit(failures ? 1 : 0)
