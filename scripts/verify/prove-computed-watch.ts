#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { loadImpactManifest, selectImpact } from './impactManifest.ts'
import { computedWatch } from './watchGraph.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const STORE = '.mercury/gate/computed-watch.json'
const WATCH_GRAPH_HINT = 'change computedRead in scripts/verify/watchGraph.ts (its read of the proofs, the list of files it could not read, and its store under .mercury/gate)'
let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ' — ' + detail : ''}`)
  if (!cond) failures++
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)

section("§1 the tree: every file a suite's proofs touch wakes the suite, and no file loses a claimant")
{
  const computed = computedWatch(ROOT)
  const files = [...new Set(Object.values(computed).flat())].sort()
  const byHand = selectImpact(loadImpactManifest(ROOT), files).perPath
  const byBoth = selectImpact(loadImpactManifest(ROOT, computed), files).perPath
  let pairs = 0
  let unclaimed = 0
  const missed: string[] = []
  for (const [suite, touched] of Object.entries(computed)) {
    for (const file of touched) {
      pairs++
      if (!(byHand[file] ?? []).includes(suite)) unclaimed++
      if (!(byBoth[file] ?? []).includes(suite)) missed.push(`${suite} ${file}`)
    }
  }
  const lost = files.flatMap(file => (byHand[file] ?? []).filter(suite => !suite.startsWith('(') && !(byBoth[file] ?? []).includes(suite)).map(suite => `${suite} ${file}`))
  console.log(`  ${Object.keys(computed).length} suites · ${pairs} suite-and-file pairs a suite's proofs touch, over ${files.length} files · ${unclaimed} of them no header claims`)
  check('with the computed list in the manifest every one of those pairs is claimed', missed.length === 0, `${missed.length} are not: ${missed.slice(0, 8).join(' · ')} — the planner reads the list through selectImpact in scripts/verify/impactManifest.ts`)
  check('no file loses a suite the hand map gave it', lost.length === 0, `${lost.length} lost: ${lost.slice(0, 8).join(' · ')} — ${WATCH_GRAPH_HINT}, or the hand map read by loadImpactManifest in scripts/verify/impactManifest.ts`)
  check('the list is kept for this tree: a second read gives the same lists', JSON.stringify(computedWatch(ROOT)) === JSON.stringify(computed), `a second computedWatch read returned other lists; ${WATCH_GRAPH_HINT}`)
}

const seeded = (ignored: boolean): string => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'computed-watch-repo-')))
  const w = (rel: string, body: string): void => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true })
    writeFileSync(join(repo, rel), body)
  }
  w('src/a.ts', 'export const a = 1\n')
  w('src/b.ts', 'export const b = 2\n')
  w('src/c.ts', 'export const c = 3\n')
  w('scripts/one/run-all.sh', '#!/usr/bin/env bash\n# gate-class: pure\nfor f in "$(dirname "$0")"/prove-*.ts; do bun run "$f"; done\n')
  w('scripts/one/prove-one.ts', "import { a } from '../../src/a.ts'\nconsole.log(a)\n")
  w('scripts/two/run-all.sh', '#!/usr/bin/env bash\n# gate-class: pure\n# gate-watch: src/c.ts\nbun run "$(dirname "$0")/prove-two.ts"\n')
  w('scripts/two/prove-two.ts', 'console.log(2)\n')
  if (ignored) w('.gitignore', '.mercury/\n')
  return repo
}
const gitIn =
  (repo: string) =>
  (...args: string[]): string =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@invalid', GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@invalid' } })

section('§2 the store: kept under the digest of the work tree, read again while the tree stands, computed again when it moves')
{
  const repo = seeded(true)
  const g = gitIn(repo)
  g('init', '-q')
  g('add', '-A')
  g('commit', '-q', '-m', 'seed')
  const store = join(repo, STORE)
  const first = computedWatch(repo)
  check('the first read computes the lists and keeps them in the ignored project store', first.one?.join(' ') === 'scripts/one/prove-one.ts src/a.ts' && existsSync(store), `${JSON.stringify(first)} · store ${existsSync(store)}; ${WATCH_GRAPH_HINT}`)
  const kept = existsSync(store) ? (JSON.parse(readFileSync(store, 'utf8')) as { tree: string; unread?: unknown; deep?: Record<string, unknown>; built?: unknown }) : { tree: '' }
  check(
    "the store keeps, beside the lists, the files the reader could not read, the deep edges and build.ts's own reads, all empty here",
    Array.isArray(kept.unread) && kept.unread.length === 0 && Object.keys(kept.deep ?? {}).sort().join() === 'one,two' && Object.values(kept.deep ?? {}).every(list => Array.isArray(list) && list.length === 0) && Array.isArray(kept.built) && kept.built.length === 0,
    `${JSON.stringify({ unread: kept.unread, deep: kept.deep, built: kept.built })}; ${WATCH_GRAPH_HINT}`,
  )
  writeFileSync(store, JSON.stringify({ tree: kept.tree, watch: { one: ['kept'] } }))
  check('a store without them is no hit: the lists are computed again', computedWatch(repo).one?.join(' ') === 'scripts/one/prove-one.ts src/a.ts', `a store with no unread list was read back; ${WATCH_GRAPH_HINT}`)
  writeFileSync(store, JSON.stringify({ tree: kept.tree, watch: { one: ['kept'] }, unread: [], deep: {}, built: [] }))
  check('while the tree stands the lists come from the store', computedWatch(repo).one?.join() === 'kept', `the store was not read back while the tree stood; ${WATCH_GRAPH_HINT}`)
  writeFileSync(join(repo, 'scripts/one/prove-one.ts'), "import { b } from '../../src/b.ts'\nconsole.log(b)\n")
  const edited = computedWatch(repo)
  const after = JSON.parse(readFileSync(store, 'utf8')) as { tree: string }
  check('a changed file gives another digest and the lists are computed again', edited.one?.join(' ') === 'scripts/one/prove-one.ts src/b.ts' && after.tree !== kept.tree, `${JSON.stringify(edited.one)} · ${after.tree === kept.tree ? 'the same digest' : 'another digest'}; ${WATCH_GRAPH_HINT}`)
  g('add', '-A')
  check('staging the change moves nothing', computedWatch(repo).one?.join(' ') === 'scripts/one/prove-one.ts src/b.ts', `the lists moved after git add; ${WATCH_GRAPH_HINT}`)
  writeFileSync(join(repo, 'scripts/one/prove-new.ts'), "import { c } from '../../src/c.ts'\nconsole.log(c)\n")
  check('a proof git does not track yet is read', computedWatch(repo).one?.join(' ') === 'scripts/one/prove-new.ts scripts/one/prove-one.ts src/b.ts src/c.ts', `${JSON.stringify(computedWatch(repo).one)}; ${WATCH_GRAPH_HINT}`)
  check('the store is no changed path of the repository', !g('status', '--porcelain').includes('.mercury'), `${g('status', '--porcelain')}; ${WATCH_GRAPH_HINT}`)

  const bun = process.execPath
  const impact = (path: string): { suite: string; reason: string }[] => {
    const ran = spawnSync(bun, [join(ROOT, 'scripts/verify/impact.ts'), '--paths', path, '--json'], { cwd: repo, env: { ...process.env, MERCURY_SLICE_ROOT: repo }, encoding: 'utf8' })
    return ran.status === 0 ? (JSON.parse(ran.stdout) as { suites: { suite: string; reason: string }[] }).suites : []
  }
  const reasons = (path: string): string => impact(path).map(row => `${row.suite} ${row.reason}`).join(' · ')
  check('the planner says which map woke a suite: computed for a file its proof touches, gate-watch for a header line', reasons('src/b.ts') === 'one computed' && reasons('src/c.ts') === 'one computed · two gate-watch' && reasons('src/a.ts') === '', `${reasons('src/b.ts')} | ${reasons('src/c.ts')} | ${reasons('src/a.ts')} — the planner is scripts/verify/impact.ts (the reason column) over selectImpact in scripts/verify/impactManifest.ts`)
  rmSync(repo, { recursive: true, force: true })

  const bare = seeded(false)
  const gb = gitIn(bare)
  gb('init', '-q')
  gb('add', '-A')
  gb('commit', '-q', '-m', 'seed')
  const unkept = computedWatch(bare)
  check('where git does not ignore the store nothing is kept, so the store never shows as a changed path', unkept.one?.join(' ') === 'scripts/one/prove-one.ts src/a.ts' && !existsSync(join(bare, '.mercury')) && gb('status', '--porcelain') === '', `${gb('status', '--porcelain')}; ${WATCH_GRAPH_HINT}`)
  rmSync(bare, { recursive: true, force: true })
}

section('§3 the reach of a diff: scripts/gate/suites-for-diff.ts names every proof a change reaches, with its road')
{
  const REACH_HINT = 'change proofsReaching in scripts/verify/watchGraph.ts (the roads from a changed file back to the proofs) or scripts/gate/suites-for-diff.ts (the diff, the stored screens, the counts)'
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'suites-for-diff-repo-')))
  const scratch = mkdtempSync(join(tmpdir(), 'suites-for-diff-tmp-'))
  const w = (rel: string, body: string): void => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true })
    writeFileSync(join(repo, rel), body)
  }
  const env = { ...process.env, GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@invalid', GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@invalid' }
  const git = (...args: string[]): string => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo, env, encoding: 'utf8' }).trim()
  const runner = (cls: string): string => `#!/usr/bin/env bash\n# gate-class: ${cls}\nfor f in "$(dirname "$0")"/prove-*.ts; do bun run "$f"; done\n`
  const ROOTED = "import { join } from 'node:path'\nconst ROOT = join(import.meta.dir, '..', '..')\n"
  const WALK = "import { readdirSync, statSync } from 'node:fs'\nconst walk = (dir: string): string[] => readdirSync(dir).flatMap(name => (statSync(join(dir, name)).isDirectory() ? walk(join(dir, name)) : [name]))\n"
  w('tsconfig.json', '{ "compilerOptions": {} }\n')
  w('.gitignore', '.mercury/\n')
  w('docs/note.md', 'a note\n')
  w('build.ts', "import { stamp } from './scripts/build/stamp.ts'\nconsole.log(stamp)\n")
  w('scripts/build/stamp.ts', "export const stamp = 'one'\n")
  w('src/rules/engine.ts', "export const decide = (): string => 'ask'\n")
  w('src/rules/entry.ts', "import { decide } from './engine.ts'\nexport const entry = decide\n")
  w('src/view/View.tsx', "export function View(): string {\n  return 'row'\n}\nexport async function later(): Promise<unknown> {\n  return import('../rules/engine.ts')\n}\n")
  w('src/boot/entrypoints/cli.tsx', "import { View } from '../../view/View.tsx'\nconsole.log(View())\n")
  w('src/other.ts', 'export const other = 1\n')
  w('scripts/lib/door.sh', 'door() { echo door; }\n')
  w('scripts/gate/run-suite.sh', '#!/usr/bin/env bash\n. "$(dirname "$0")/../lib/door.sh"\ndoor\n')
  w('scripts/gate/run-all.sh', runner('pure'))
  w('scripts/gate/prove-run.ts', `import { spawnSync } from 'node:child_process'\n${ROOTED}spawnSync('bash', [join(ROOT, 'scripts/gate/run-suite.sh')])\n`)
  w('scripts/gate/prove-patterns.ts', `${ROOTED}import { readdirSync, statSync } from 'node:fs'\nconst walk = (rel: string): string[] => readdirSync(join(ROOT, rel)).flatMap(name => (statSync(join(ROOT, rel, name)).isDirectory() ? walk(rel + '/' + name) : [name]))\nconsole.log(walk('src').length)\n`)
  w('scripts/gate/generated-assets.tsv', 'scripts/connector/fixtures/rows/*.txt\tbun scripts/connector/prove-rows.ts --write\tbun scripts/connector/prove-rows.ts\tsrc/view/View.tsx\n')
  w('scripts/verify/run-all.sh', runner('pure'))
  w('scripts/verify/prove-copy.ts', `import { cpSync, mkdtempSync } from 'node:fs'\nimport { tmpdir } from 'node:os'\n${ROOTED}cpSync(join(ROOT, 'scripts/gate/run-suite.sh'), join(mkdtempSync(join(tmpdir(), 'estate-')), 'run-suite.sh'))\n`)
  w('scripts/permissions/run-all.sh', runner('pure'))
  w('scripts/permissions/prove-engine.ts', "import { entry } from '../../src/rules/entry.ts'\nconsole.log(entry())\n")
  w('scripts/ui/run-all.sh', runner('cpu'))
  w('scripts/ui/prove-scratch.ts', `${ROOTED}${WALK}console.log(walk(join(ROOT, 'scripts')).length)\n`)
  w('scripts/ui/prove-fixture.ts', `import { readFileSync } from 'node:fs'\n${ROOTED}console.log(readFileSync(join(ROOT, 'scripts/ui/fixtures/old.txt'), 'utf8'))\n`)
  w('scripts/ui/fixtures/old.txt', 'old\n')
  w('scripts/connector/run-all.sh', runner('cpu'))
  w('scripts/connector/prove-rows.ts', "import { View } from '../../src/view/View.tsx'\nconsole.log(View())\n")
  w('scripts/connector/fixtures/rows/row.txt', 'row\n')
  w('scripts/quiet/run-all.sh', runner('pure'))
  w('scripts/quiet/prove-quiet.ts', "import { other } from '../../src/other.ts'\nconsole.log(other)\n")
  w('scripts/built/run-all.sh', runner('pty'))
  w('scripts/built/prove-built.ts', `import { spawnSync } from 'node:child_process'\n${ROOTED}spawnSync('node', [join(ROOT, 'dist/mercury.mjs'), '--version'])\n`)
  git('init', '-q')
  git('add', '-A')
  git('commit', '-q', '-m', 'seed')
  const commits: string[] = [git('rev-parse', 'HEAD')]
  const step = (change: () => void): number => {
    change()
    git('add', '-A')
    git('commit', '-q', '-m', 'step')
    commits.push(git('rev-parse', 'HEAD'))
    return commits.length - 1
  }
  const doorEdit = step(() => w('scripts/lib/door.sh', 'door() { echo door two; }\n'))
  const unitEdit = step(() => w('scripts/gate/run-suite.sh', '#!/usr/bin/env bash\n. "$(dirname "$0")/../lib/door.sh"\ndoor\nexit 0\n'))
  const engineEdit = step(() => w('src/rules/engine.ts', "export const decide = (): string => 'deny'\n"))
  const stampEdit = step(() => w('scripts/build/stamp.ts', "export const stamp = 'two'\n"))
  const proofEdit = step(() => w('scripts/permissions/prove-engine.ts', "import { entry } from '../../src/rules/entry.ts'\nconsole.log(entry(), 2)\n"))
  const viewEdit = step(() => w('src/view/View.tsx', "export function View(): string {\n  return 'row two'\n}\nexport async function later(): Promise<unknown> {\n  return import('../rules/engine.ts')\n}\n"))
  const fixtureGone = step(() => rmSync(join(repo, 'scripts/ui/fixtures/old.txt')))
  const docEdit = step(() => w('docs/note.md', 'a second note\n'))
  const runnerEdit = step(() => w('scripts/quiet/run-all.sh', `${runner('pure')}exit 0\n`))
  type Named = { suite: string; class: string; proofs: Array<{ proof: string; road: Array<{ how: string; file: string }> }>; stored: Array<{ assets: string[]; from: string }> }
  type Answer = { changed: string[]; suites: Named[]; unreached: string[]; of: { suites: number; drives: number } }
  const ask = (at: number): Answer => {
    const run = spawnSync(process.execPath, [join(ROOT, 'scripts/gate/suites-for-diff.ts'), commits[at - 1]!, commits[at]!, '--json'], { cwd: repo, env: { ...process.env, TMPDIR: scratch }, encoding: 'utf8' })
    if (run.status !== 0) {
      check(`the selector answers for step ${at}`, false, `exit ${run.status}: ${run.stderr.trim().slice(0, 400)}; ${REACH_HINT}`)
      return { changed: [], suites: [], unreached: [], of: { suites: 0, drives: 0 } }
    }
    return JSON.parse(run.stdout) as Answer
  }
  const said = (a: Answer, suite: string, proof: string): string | null => {
    const hit = a.suites.find(s => s.suite === suite)?.proofs.find(p => p.proof === proof)
    return hit ? hit.road.map(s => `${s.how} ${s.file}`).join(' › ') : null
  }
  const names = (a: Answer): string => a.suites.map(s => s.suite).join(' ')
  const reach = (label: string, a: Answer, suite: string, proof: string, road: string | null): void => check(label, said(a, suite, proof) === road, `${suite}: ${said(a, suite, proof)}; ${REACH_HINT}`)

  const door = ask(doorEdit)
  reach('a proof that runs the unit, which sources the changed file, is named with its road', door, 'gate', 'scripts/gate/prove-run.ts', 'run scripts/gate/run-suite.sh › run scripts/lib/door.sh')
  check('suites whose proofs reach none of it stay out', !names(door).includes('quiet') && !names(door).includes('verify'), `${names(door)}; ${REACH_HINT}`)
  reach('a proof that copies the changed unit into its estate is named', ask(unitEdit), 'verify', 'scripts/verify/prove-copy.ts', 'text scripts/gate/run-suite.sh')
  const engine = ask(engineEdit)
  reach('a proof importing the module through another one is named with the whole chain', engine, 'permissions', 'scripts/permissions/prove-engine.ts', 'import src/rules/entry.ts › import src/rules/engine.ts')
  reach('a proof that walks src is named', engine, 'gate', 'scripts/gate/prove-patterns.ts', 'walk src/rules/engine.ts')
  reach('a proof that runs the built product is named through the entry build.ts hands the bundler, lazy imports included', engine, 'built', 'scripts/built/prove-built.ts', 'product dist/mercury.mjs › bundle src/boot/entrypoints/cli.tsx › import src/view/View.tsx › lazy src/rules/engine.ts')
  reach('a module a source function loads only when called does not wake a proof that imports the caller', engine, 'connector', 'scripts/connector/prove-rows.ts', null)
  check('the counts say how many suites a whole run takes, the drives apart', engine.of.suites === 6 && engine.of.drives === 1, `${JSON.stringify(engine.of)}; ${REACH_HINT}`)
  reach('a file build.ts imports reaches every proof that runs the built product', ask(stampEdit), 'built', 'scripts/built/prove-built.ts', 'product dist/mercury.mjs › bundle build.ts › import scripts/build/stamp.ts')
  const proof = ask(proofEdit)
  reach('a census that walks scripts is named beside an edited proof', proof, 'ui', 'scripts/ui/prove-scratch.ts', 'walk scripts/permissions/prove-engine.ts')
  reach('the edited proof is named as changed', proof, 'permissions', 'scripts/permissions/prove-engine.ts', '')
  const view = ask(viewEdit)
  reach('the proof importing a renderer is named', view, 'connector', 'scripts/connector/prove-rows.ts', 'import src/view/View.tsx')
  const stored = view.suites.find(s => s.suite === 'connector')?.stored ?? []
  check('the stored screens the renderer draws are named', stored.some(s => s.assets.includes('scripts/connector/fixtures/rows/*.txt') && s.from === 'src/view/View.tsx'), `${JSON.stringify(stored)}; ${REACH_HINT}`)
  reach('a proof that reads a file the diff deletes is named', ask(fixtureGone), 'ui', 'scripts/ui/prove-fixture.ts', 'text scripts/ui/fixtures/old.txt')
  const doc = ask(docEdit)
  check('a document no proof reads names no suite and is listed as reached by none', doc.suites.length === 0 && doc.unreached.join() === 'docs/note.md', `${names(doc)} · ${doc.unreached.join()}; ${REACH_HINT}`)
  reach('a changed runner names every proof it runs (read in place: the head is the checkout)', ask(runnerEdit), 'quiet', 'scripts/quiet/prove-quiet.ts', 'runner scripts/quiet/run-all.sh')
  check('no tree the selector unpacked is left behind', readdirSync(scratch).length === 0, `${readdirSync(scratch).join(' ')}; ${REACH_HINT}`)
  rmSync(repo, { recursive: true, force: true })
  rmSync(scratch, { recursive: true, force: true })
}
console.log('\n' + '─'.repeat(76))
console.log(failures === 0 ? '  ALL PASS' : `  ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
