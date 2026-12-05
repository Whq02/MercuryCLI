#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const SELECTOR = join(ROOT, 'scripts/gate/suites-for-diff.ts')
const HINT = 'change proofsReaching in scripts/verify/watchGraph.ts (the roads from a changed file back to the proofs) or scripts/gate/suites-for-diff.ts (the diff, the stored screens, the counts)'
let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${cond ? '' : ` — ${detail}; ${HINT}`}`)
  if (!cond) failures++
}
const section = (t: string): void => console.log(`\n${'─'.repeat(76)}\n${t}`)

const repo = mkdtempSync(join(tmpdir(), 'suites-for-diff-repo-'))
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
w('src/rules/engine.ts', "export const decide = (): string => 'ask'\n")
w('src/rules/entry.ts', "import { decide } from './engine.ts'\nexport const entry = decide\n")
w('src/view/View.tsx', "export function View(): string {\n  return 'row'\n}\nexport async function later(): Promise<unknown> {\n  return import('../rules/engine.ts')\n}\n")
w('src/boot/main.tsx', "import { View } from '../view/View.tsx'\nconsole.log(View())\n")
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
const proofEdit = step(() => w('scripts/permissions/prove-engine.ts', "import { entry } from '../../src/rules/entry.ts'\nconsole.log(entry(), 2)\n"))
const viewEdit = step(() => w('src/view/View.tsx', "export function View(): string {\n  return 'row two'\n}\nexport async function later(): Promise<unknown> {\n  return import('../rules/engine.ts')\n}\n"))
const fixtureGone = step(() => rmSync(join(repo, 'scripts/ui/fixtures/old.txt')))
const docEdit = step(() => w('docs/note.md', 'a second note\n'))
const runnerEdit = step(() => w('scripts/quiet/run-all.sh', `${runner('pure')}exit 0\n`))

type Named = { suite: string; class: string; proofs: Array<{ proof: string; road: Array<{ how: string; file: string }> }>; stored: Array<{ assets: string[]; from: string }> }
type Answer = { changed: string[]; suites: Named[]; unreached: string[]; of: { suites: number; drives: number } }
const ask = (at: number): Answer => {
  const run = spawnSync(process.execPath, [SELECTOR, commits[at - 1]!, commits[at]!, '--json'], { cwd: repo, env: { ...process.env, TMPDIR: scratch }, encoding: 'utf8' })
  if (run.status !== 0) {
    check(`the selector answers for step ${at}`, false, `exit ${run.status}: ${run.stderr.trim().slice(0, 400)}`)
    return { changed: [], suites: [], unreached: [], of: { suites: 0, drives: 0 } }
  }
  return JSON.parse(run.stdout) as Answer
}
const said = (a: Answer, suite: string, proof: string): string | null => {
  const hit = a.suites.find(s => s.suite === suite)?.proofs.find(p => p.proof === proof)
  return hit ? hit.road.map(s => `${s.how} ${s.file}`).join(' › ') : null
}
const names = (a: Answer): string => a.suites.map(s => s.suite).join(' ')

section('§1 a shell function moved into a file a sourced script runs, and the copy of that script into a scratch estate')
{
  const a = ask(doorEdit)
  check('a proof that runs the unit, which sources the changed file, is named with its road', said(a, 'gate', 'scripts/gate/prove-run.ts') === 'run scripts/gate/run-suite.sh › run scripts/lib/door.sh', `gate: ${said(a, 'gate', 'scripts/gate/prove-run.ts')}`)
  check('suites whose proofs reach none of it stay out', !names(a).includes('quiet') && !names(a).includes('verify'), names(a))
  const b = ask(unitEdit)
  check('a proof that copies the changed unit into its estate is named', said(b, 'verify', 'scripts/verify/prove-copy.ts') === 'text scripts/gate/run-suite.sh', `verify: ${said(b, 'verify', 'scripts/verify/prove-copy.ts')}`)
}

section('§2 a source module deep under an import chain, and a census that walks the source tree')
{
  const a = ask(engineEdit)
  check('a proof importing the module through another one is named with the whole chain', said(a, 'permissions', 'scripts/permissions/prove-engine.ts') === 'import src/rules/entry.ts › import src/rules/engine.ts', `permissions: ${said(a, 'permissions', 'scripts/permissions/prove-engine.ts')}`)
  check('a proof that walks src is named', said(a, 'gate', 'scripts/gate/prove-patterns.ts') === 'walk src/rules/engine.ts', `gate: ${said(a, 'gate', 'scripts/gate/prove-patterns.ts')}`)
  check('a proof that runs the built product is named through the bundle, lazy imports included', said(a, 'built', 'scripts/built/prove-built.ts') === 'product dist/mercury.mjs › bundle src/boot/main.tsx › import src/view/View.tsx › lazy src/rules/engine.ts', `built: ${said(a, 'built', 'scripts/built/prove-built.ts')}`)
  check('a module a source function loads only when called does not wake a proof that imports the caller', said(a, 'connector', 'scripts/connector/prove-rows.ts') === null, `connector: ${said(a, 'connector', 'scripts/connector/prove-rows.ts')}`)
  check('the counts say how many suites a whole run takes, the drives apart', a.of.suites === 6 && a.of.drives === 1, JSON.stringify(a.of))
}

section('§3 a proof edited: a census that lists the proofs is named beside the proof itself')
{
  const a = ask(proofEdit)
  check('the census walking scripts is named', said(a, 'ui', 'scripts/ui/prove-scratch.ts') === 'walk scripts/permissions/prove-engine.ts', `ui: ${said(a, 'ui', 'scripts/ui/prove-scratch.ts')}`)
  check('the edited proof is named as changed', said(a, 'permissions', 'scripts/permissions/prove-engine.ts') === '', `permissions: ${said(a, 'permissions', 'scripts/permissions/prove-engine.ts')}`)
}

section('§4 a renderer that draws stored screens')
{
  const a = ask(viewEdit)
  check('the proof importing the renderer is named', said(a, 'connector', 'scripts/connector/prove-rows.ts') === 'import src/view/View.tsx', `connector: ${said(a, 'connector', 'scripts/connector/prove-rows.ts')}`)
  const stored = a.suites.find(s => s.suite === 'connector')?.stored ?? []
  check('its stored screens are named, drawn from the renderer', stored.some(s => s.assets.includes('scripts/connector/fixtures/rows/*.txt') && s.from === 'src/view/View.tsx'), JSON.stringify(stored))
}

section('§5 a deleted file, a document, a runner')
{
  const a = ask(fixtureGone)
  check('a proof that reads a file the diff deletes is named', said(a, 'ui', 'scripts/ui/prove-fixture.ts') === 'text scripts/ui/fixtures/old.txt', `ui: ${said(a, 'ui', 'scripts/ui/prove-fixture.ts')}`)
  const b = ask(docEdit)
  check('a document no proof reads names no suite and is listed as reached by none', b.suites.length === 0 && b.unreached.join() === 'docs/note.md', `${names(b)} · ${b.unreached.join()}`)
  const c = ask(runnerEdit)
  check('a changed runner names every proof it runs (read in place: the head is the checkout)', said(c, 'quiet', 'scripts/quiet/prove-quiet.ts') === 'runner scripts/quiet/run-all.sh', `quiet: ${said(c, 'quiet', 'scripts/quiet/prove-quiet.ts')}`)
  check('no tree the selector unpacked is left behind', readdirSync(scratch).length === 0, readdirSync(scratch).join(' '))
}

removeScratch(repo)
removeScratch(scratch)
console.log(failures === 0 ? '\n  ALL PASS' : `\n  ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
