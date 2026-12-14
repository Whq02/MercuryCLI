import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { scratchHome } from '../lib/runnerHost.ts'
import { toolVerdicts, type ToolCall } from '../lib/toolVerdicts.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const world = scratchHome('check-coverage-')
const cwd = realpathSync(world.cwd)
const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const unit = join(cwd, 'unit.cjs')
const read = { name: 'Read', input: { file_path: unit } }
const edit = (from: string, to: string) => ({ name: 'Edit', input: { file_path: unit, old_string: from, new_string: to } })
const shell = (command: string) => ({ name: 'Bash', input: { command } })
const test = (path?: string) => ({ name: 'Test', input: { op: 'run', ...(path ? { path } : {}) } })
const owner = { name: 'Inspect', input: { ref: 'mercury://owner' } }
const run = { name: 'Inspect', input: { ref: 'mercury://run' } }
const status = { name: 'Transaction', input: { op: 'status' } }
const finish = { name: 'Transaction', input: { op: 'finish', verdict: 'completed' } }
const load = { name: 'ToolSearch', input: { query: 'select:Transaction,Test,Inspect' } }
const options = { cwd, world, argv: ['--sovereign'], env: { MERCURY_COMMIT_GATE: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.org', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.org' } }

try {
  git('init', '-q')
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }))
  writeFileSync(unit, 'module.exports = true\n')
  writeFileSync(join(cwd, 'left.test.cjs'), "require('node:test').test('left', () => require('node:assert').ok(require('./unit.cjs')))\n")
  writeFileSync(join(cwd, 'right.test.cjs'), "require('node:test').test('right', () => {})\n")
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'initial')
  const drive = (...rounds: ToolCall[][]) => toolVerdicts(rounds.map(calls => ({ calls })), options)
  const wide = shell('node --test')
  const narrow = shell('node --test right.test.cjs')
  const [ , , , [bare], [failed], [green], [scope, session, held], [commit], [all], [one], [both], [premature]] = await drive(
    [load, read], [edit('true', 'false')], [shell('git add unit.cjs')], [shell('git commit -m before')],
    [wide], [narrow], [owner, run, status], [shell('git commit -m selected')],
    [test()], [test('right.test.cjs')], [owner], [finish],
  )
  assert.ok(bare.refused && bare.said.includes('Commit gate:'), bare.said)
  assert.ok(failed.refused && !green.refused, failed.said)
  for (const view of [scope, session]) {
    assert.match(view.said, /partial — latest: node --test right.test.cjs passed .*1 unresolved: node --test/)
    assert.doesNotMatch(view.said, /tree unmeasured/)
  }
  assert.match(held.said, /failed: node --test — the same command must pass/)
  assert.ok(!commit.refused && git('log', '-1', '--format=%s') === 'selected', commit.said)
  const projects = join(world.home, '.mercury', 'projects')
  assert.ok(readdirSync(projects, { recursive: true, encoding: 'utf8' }).some(name => name.endsWith('.jsonl') &&
    /Commit receipt covers one command.*1 unresolved: node --test/.test(readFileSync(join(projects, name), 'utf8'))))
  console.log('PASS: selected shell green is partial in owner and run; the commit uses its scoped receipt while the transaction stays open')
  assert.match(all.said, /1 passed · 1 failed/)
  assert.match(one.said, /1 passed · 0 failed/)
  assert.match(both.said, /partial — latest: Test .*selected tests only · 2 unresolved/)
  assert.ok(premature.refused && premature.said.includes('left.test.cjs::left'), premature.said)
  const [ , [prior, pending], , , [passed], [remaining], [equal], [resolved, final], [landed]] = await drive(
    [load], [owner, status], [read], [edit('false', 'true')], [test()], [owner], [wide], [owner, run], [finish],
  )
  assert.match(prior.said, /2 unresolved/)
  assert.match(pending.said, /failed .*left.test.cjs::left/)
  assert.match(passed.said, /2 passed · 0 failed/)
  assert.match(remaining.said, /resolved 1 earlier failure · 1 unresolved: node --test/)
  assert.ok(!equal.refused, equal.said)
  for (const view of [resolved, final]) {
    assert.match(view.said, /verified — latest: node --test passed .*resolved 1 earlier failure/)
    assert.doesNotMatch(view.said, /unresolved: node --test/)
  }
  assert.match(landed.said, /Finished tx-.* as completed/)
  assert.match(landed.said, /resolved 1 earlier failure/)
  console.log('PASS: both failures survive restart; the suite then the same shell command resolve one each and finish still lands')
} finally {
  removeScratch(world.home)
  removeScratch(world.cwd)
}
