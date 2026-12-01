#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { findVerdict, openFoldWorld, type Driven, type MergeVerdict } from './foldWorld.ts'

const TARGET = 'working'
const VERIFY = 'sh verify.sh'
const RED_EXIT = 43
const WHERE = `fix: ExitWorktree action "merge" (src/tools/exit-worktree/ExitWorktreeTool.ts) hands the lane to the FoldQueue under src/crew/fold/, which captures it on mercury/lane/<laneId>, runs fold.verifyCmd on the merged tree, moves ${TARGET} by compare-and-swap only when that exits 0, and answers with a merge_verdict payload in the tool result`

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the fold proof ran past 240s: a fold or its verify command never returned. ${WHERE}`)
  process.exit(1)
}, 240_000)
watchdog.unref?.()

writeFileSync(join(proofHome, 'settings.json'), JSON.stringify({ fold: { verifyCmd: VERIFY } }))
const world = await openFoldWorld('crew-fold-rollback', TARGET, {
  'app.txt': 'base\n',
  'verify.sh': `#!/bin/sh\nif [ -f planted-red ]; then\n  echo "verify: planted-red is in the merged tree"\n  exit ${RED_EXIT}\nfi\nexit 0\n`,
})
const git = (...args: string[]): string => world.git(world.root, ...args)
const laneBranches = (): string[] => git('for-each-ref', '--format=%(refname:short)', 'refs/heads/mercury/lane/').split('\n').filter(Boolean)
const authoredStatus = (): string => git('status', '--porcelain').split('\n').filter(line => line !== '' && !line.slice(3).startsWith('.mercury/')).join('\n')
const mentionsExit = (value: unknown, code: number): boolean => {
  if (typeof value === 'string') return new RegExp(`exit\\D{0,24}${code}\\b`, 'i').test(value)
  if (typeof value !== 'object' || value === null) return false
  return Object.entries(value).some(([key, inner]) => (inner === code && /exit|code|status/i.test(key)) || mentionsExit(inner, code))
}

async function enterLane(name: string): Promise<string> {
  const entered = await world.call('EnterWorktree', { name })
  const path = typeof entered.data?.worktreePath === 'string' ? entered.data.worktreePath : ''
  check(`${name}: EnterWorktree cuts the lane's worktree`, !entered.isError && path !== '' && existsSync(path), entered.text)
  return path
}
async function mergeLane(): Promise<Driven> {
  const merged = await world.call('ExitWorktree', { action: 'merge' })
  await world.call('ExitWorktree', { action: 'keep' })
  return merged
}

try {
  const base = git('rev-parse', `refs/heads/${TARGET}`)

  console.log('\n── a green lane folds ──')
  const greenPath = await enterLane('green-lane')
  world.put(greenPath, 'lanes/green.txt', 'committed by the green lane\n')
  world.git(greenPath, 'add', '--all')
  world.git(greenPath, 'commit', '--quiet', '-m', 'green lane work')
  world.put(greenPath, 'lanes/green-loose.txt', 'left uncommitted by the green lane\n')
  const green = await mergeLane()
  const greenVerdict: MergeVerdict | null = findVerdict(green)
  const landed = git('rev-parse', `refs/heads/${TARGET}`)
  check('ExitWorktree accepts action "merge"', !green.isError, green.text)
  check(`${TARGET} moved to a new commit that descends from the old one`, landed !== base && world.gitOk(world.root, 'merge-base', '--is-ancestor', base, landed), `${TARGET} is at ${landed}, the base was ${base}`)
  check(`${TARGET} holds the lane's committed change and its uncommitted delta`, world.gitOk(world.root, 'cat-file', '-e', `${landed}:lanes/green.txt`) && world.gitOk(world.root, 'cat-file', '-e', `${landed}:lanes/green-loose.txt`), `tree of ${landed}: ${git('ls-tree', '-r', '--name-only', landed).replaceAll('\n', ' ')}`)
  check('the lane branch mercury/lane/<laneId> is gone', laneBranches().length === 0, `still present: ${laneBranches().join(', ')}`)
  check(`the ${TARGET} checkout matches its ref: HEAD on ${TARGET}, the files on disk, a clean status`, git('symbolic-ref', '--short', 'HEAD') === TARGET && existsSync(join(world.root, 'lanes/green.txt')) && existsSync(join(world.root, 'lanes/green-loose.txt')) && authoredStatus() === '', `status: ${JSON.stringify(authoredStatus())}; lanes/green.txt on disk: ${existsSync(join(world.root, 'lanes/green.txt'))}`)
  check('the tool result carries a merge_verdict (schema 1) naming the lane and the landed commit', greenVerdict !== null && greenVerdict.schema === 1 && typeof greenVerdict.laneId === 'string' && greenVerdict.laneId !== '' && greenVerdict.commitSha === landed, `verdict: ${JSON.stringify(greenVerdict)}; result: ${green.text}`)

  console.log('\n── a planted red lane rolls back ──')
  const redPath = await enterLane('red-lane')
  world.put(redPath, 'lanes/red.txt', 'first commit of the red lane\n')
  world.git(redPath, 'add', '--all')
  world.git(redPath, 'commit', '--quiet', '-m', 'red lane work')
  const firstCommit = world.git(redPath, 'rev-parse', 'HEAD')
  world.put(redPath, 'planted-red', 'this file makes the verify command fail\n')
  world.git(redPath, 'add', '--all')
  world.git(redPath, 'commit', '--quiet', '-m', 'red lane plants the failure')
  const secondCommit = world.git(redPath, 'rev-parse', 'HEAD')
  world.put(redPath, 'lanes/red-loose.txt', 'left uncommitted by the red lane\n')
  const before = world.checkoutState()
  const red = await mergeLane()
  const after = world.checkoutState()
  const redVerdict: MergeVerdict | null = findVerdict(red)
  const changedFiles = [...new Set([...before.files.keys(), ...after.files.keys()])].filter(name => before.files.get(name) !== after.files.get(name))
  check(`the ${TARGET} ref is where it was`, after.head === before.head && before.head === landed, `${TARGET} moved from ${before.head} to ${after.head}`)
  check(`the ${TARGET} checkout's index is byte-identical`, after.index.equals(before.index), 'the index file changed: run git in the target checkout with GIT_OPTIONAL_LOCKS=0 and touch its index only when a fold lands')
  check(`the ${TARGET} checkout's files are byte-identical`, changedFiles.length === 0, `changed: ${changedFiles.join(', ')}`)
  check('the tool result carries a merge_verdict (schema 1) naming the lane', redVerdict !== null && redVerdict.schema === 1 && typeof redVerdict.laneId === 'string' && redVerdict.laneId !== '', `verdict: ${JSON.stringify(redVerdict)}; result: ${red.text}`)
  const rescue = `mercury/lane/${String(redVerdict?.laneId ?? '')}`
  check('mercury/lane/<laneId> is kept as the rescue branch, and it is the only lane branch', laneBranches().length === 1 && laneBranches()[0] === rescue, `lane branches: ${laneBranches().join(', ') || 'none'}; the verdict names ${rescue}`)
  check('every lane commit is reachable from the rescue branch', world.gitOk(world.root, 'merge-base', '--is-ancestor', firstCommit, rescue) && world.gitOk(world.root, 'merge-base', '--is-ancestor', secondCommit, rescue), `commits ${firstCommit} and ${secondCommit} must be ancestors of ${rescue}`)
  check('the uncommitted delta was captured on the rescue branch too', world.gitOk(world.root, 'cat-file', '-e', `${rescue}:lanes/red-loose.txt`), `lanes/red-loose.txt is absent from ${rescue}`)
  check('the verdict does not say landed: its status differs from the green lane\'s and it names no landed commit', redVerdict !== null && redVerdict.status !== greenVerdict?.status && redVerdict.commitSha !== landed && redVerdict.commitSha !== after.head, `red: ${JSON.stringify(redVerdict)}; green: ${JSON.stringify(greenVerdict)}`)
  check(`the verdict says why: the verify command (${VERIFY}) and its exit ${RED_EXIT}`, redVerdict !== null && JSON.stringify(redVerdict).includes('verify.sh') && mentionsExit(redVerdict, RED_EXIT), `verdict: ${JSON.stringify(redVerdict)}`)
  check('nothing the red lane wrote reached the target tree', !world.gitOk(world.root, 'cat-file', '-e', `${after.head}:planted-red`) && !existsSync(join(world.root, 'planted-red')) && readFileSync(join(world.root, 'app.txt'), 'utf8') === 'base\n', `tree of ${after.head}: ${git('ls-tree', '-r', '--name-only', after.head).replaceAll('\n', ' ')}`)
} finally {
  removeScratch(world.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
