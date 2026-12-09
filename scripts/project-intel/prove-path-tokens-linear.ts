import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { hostRunner, scratchHome } from '../lib/runnerHost.ts'

const NAMED = /- ([^\s\\]+) — [^;\\]+; named exactly in the task/g

async function workingSet(task: (workspace: string) => string): Promise<{ named: string[]; ms: number; status: unknown }> {
  const made = scratchHome('path-tokens-linear-')
  for (const dir of ['src', 'test', '@scope', 'docs']) mkdirSync(join(made.cwd, dir))
  for (const file of ['README.md', 'src/input.ts', 'test/input.test.ts', '@scope/file.ts', 'docs/LICENSE']) writeFileSync(join(made.cwd, file), 'fixture\n')
  const api = await startFixtureApi([{ kind: 'text', text: 'Noted.' }, { kind: 'text', text: 'Noted.' }])
  const runner = hostRunner({ dist: builtDist(), node: nodeBinPath(), cwd: made.cwd, home: made.home, env: { ...made.env, ANTHROPIC_API_KEY: 'fixture-key-000', ANTHROPIC_BASE_URL: api.url, MERCURY_CREDENTIAL_STORE: 'file' }, report: () => {} })
  try {
    await runner.initialize()
    const started = performance.now()
    await runner.prompt(task(made.cwd))
    const outcome = await runner.waitFor('the turn ends', row => row.type === 'outcome', 60_000)
    const ms = performance.now() - started
    const sent = api.messageRequests().filter(request => !request.path.includes('count_tokens')).map(request => request.raw).join('\n')
    return { named: [...new Set([...sent.matchAll(NAMED)].map(match => match[1]!))].sort(), ms, status: outcome.status }
  } finally {
    await runner.stop()
    await api.close()
    removeScratch(made.home)
    removeScratch(made.cwd)
  }
}

const semantics: Array<[(workspace: string) => string, string[]]> = [
  [() => 'plain words ZZZ a. / .', []],
  [() => '"src/input.ts", ./README.md... `test/input.test.ts` missing.ts', ['README.md', 'src/input.ts', 'test/input.test.ts']],
  [() => 'src/input.ts src/input.ts README.md', ['README.md', 'src/input.ts']],
  [workspace => `look at ${workspace}/src/input.ts ${workspace}/README.md`, ['README.md', 'src/input.ts']],
  [() => '../README.md /outside/README.md src/../../README.md', []],
  [() => 'src/./input.ts src/../README.md @scope/file.ts docs/LICENSE', ['@scope/file.ts', 'README.md', 'docs/LICENSE', 'src/input.ts']],
  [() => 'src/input.ts!README.md?test/input.test.ts;docs/LICENSE', ['README.md', 'docs/LICENSE', 'src/input.ts', 'test/input.test.ts']],
]
const LONG = 400_000
const shapes: Array<[string, string]> = [
  ['single-token', 'Z'.repeat(LONG)],
  ['trailing-dot', 'Z'.repeat(LONG) + '.'],
  ['leading-dot', '.' + 'Z'.repeat(LONG)],
  ['punctuation-run', '.'.repeat(LONG) + 'Z'],
  ['trailing-punctuation', 'src/input.ts' + '.'.repeat(LONG)],
]

const [semantic, long] = await Promise.all([
  Promise.all(semantics.map(([task]) => workingSet(task))),
  Promise.all(shapes.map(([, prefix]) => workingSet(() => `${prefix} README.md src/input.ts`))),
])
for (const [index, [task, expected]] of semantics.entries()) {
  const seen = semantic[index]!
  assert.equal(seen.status, 'completed', `the turn for ${JSON.stringify(task('<workspace>'))} must complete; it ended ${String(seen.status)}`)
  assert.deepEqual(seen.named, expected, `${task('<workspace>')} | the working set sent to the model must name exactly the workspace files the task names, deduplicated and sorted | to fix: pathTokens in src/sessions/project-intel/capsule.ts`)
}
console.log(JSON.stringify({ kind: 'semantics', checks: semantics.length }))
for (const [index, [shape, prefix]] of shapes.entries()) {
  const seen = long[index]!
  const size = prefix.length + ' README.md src/input.ts'.length
  const budgetMs = 2000 + size / 200
  console.log(JSON.stringify({ kind: 'timing', size, shape, turnMs: Math.round(seen.ms), budgetMs }))
  assert.equal(seen.status, 'completed', `${shape}: the turn on a ${size}-character line must complete; it ended ${String(seen.status)}`)
  assert.deepEqual(seen.named, ['README.md', 'src/input.ts'], `${shape}: the files after the entire long token must reach the working set | to fix: pathTokens in src/sessions/project-intel/capsule.ts must keep the files that follow a very long token`)
  assert.ok(seen.ms <= budgetMs, `${shape}: the turn on ${size} characters took ${seen.ms.toFixed(1)}ms; budget ${budgetMs}ms | to fix: pathTokens in src/sessions/project-intel/capsule.ts must scan this input shape in linear time`)
}
console.log('PASS: the working set the built product sends names the files a task names, and a turn on a long single line is answered within a linear budget')
