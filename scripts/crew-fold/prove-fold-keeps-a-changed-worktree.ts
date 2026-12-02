#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { shPath } from './foldRig.ts'
import { findVerdict, openFoldWorld } from './foldWorld.ts'

const TARGET = 'working'
const VERIFY = 'sh verify.sh'
const VERIFY_LIMIT_MS = 30 * 60 * 1000
const REPO = realpathSync(join(import.meta.dir, '..', '..'))
const WHERE = 'fix: ExitWorktree action "merge" removes the session worktree only when foldLeftIn (src/crew/fold/door.ts, leftBeyond in src/crew/fold/capture.ts) finds nothing in it beyond what the fold captured; otherwise it keeps the worktree, stays in it and says what it holds (src/tools/exit-worktree/ExitWorktreeTool.ts)'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the kept-worktree proof ran past 240s: a fold or its verify command never returned. ${WHERE}`)
  process.exit(1)
}, 240_000)
watchdog.unref?.()

writeFileSync(join(proofHome, 'settings.json'), JSON.stringify({ fold: { verifyCmd: VERIFY } }))
const world = await openFoldWorld('crew-fold-kept', TARGET, { 'app.txt': 'base\n', 'verify.sh': '#!/bin/sh\nexit 0\n', '.gitignore': '.mercury/\n' })
const { foldLane, foldQueueRows, sessionLeaseDoor } = await import(join(REPO, 'src/crew/fold/door.ts'))
const onTarget = (rel: string): boolean => world.gitOk(world.root, 'cat-file', '-e', `${TARGET}:${rel}`)
const cut = (name: string): string => {
  const path = join(world.root, '.mercury', 'worktrees', name)
  mkdirSync(dirname(path), { recursive: true })
  world.git(world.root, 'worktree', 'add', '--quiet', '-b', `worktree-${name}`, path, 'HEAD')
  return path
}
const until = async (seen: () => boolean | Promise<boolean>): Promise<boolean> => {
  for (let waited = 0; waited < 400; waited++) {
    if (await seen()) return true
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  return false
}
const rowAt = async (laneId: string, step?: string): Promise<boolean> =>
  ((await foldQueueRows(world.root)) as Array<{ laneId: string; step: string; state: string }>).some(row => row.laneId === laneId && row.state !== 'settled' && (step === undefined || row.step === step))

try {
  console.log('\n── a session worktree that changed after the fold captured it ──')
  const head = cut('head')
  const leader = cut('leader')
  world.put(head, 'head.txt', 'head\n')
  world.put(leader, 'lead.txt', 'leader\n')
  const entered = await world.call('EnterWorktree', { name: 'kept-lane' })
  const session = typeof entered.data?.worktreePath === 'string' ? entered.data.worktreePath : ''
  check('EnterWorktree cuts the session worktree', !entered.isError && session !== '' && existsSync(session), entered.text)
  world.put(session, 'mine.txt', 'made before the fold\n')

  const release = join(world.scratch, 'release')
  const first = foldLane({ worktreePath: head, target: TARGET, verifyCmd: `while [ ! -f ${shPath(release)} ]; do sleep 0.02; done` })
  const headVerifies = await until(() => rowAt('head', 'fold-verify'))
  const second = foldLane({ worktreePath: leader, target: TARGET, verifyCmd: VERIFY, verifyTimeoutMs: VERIFY_LIMIT_MS }, { leases: sessionLeaseDoor() })
  const leaderWaits = await until(() => rowAt('leader'))
  const merging = world.call('ExitWorktree', { action: 'merge' })
  const captured = await until(() => world.gitOk(world.root, 'rev-parse', '--verify', '--quiet', 'refs/heads/mercury/lane/kept-lane'))
  world.put(session, 'extra.txt', 'made after the capture\n')
  writeFileSync(release, '')
  const [, leaderVerdict, merged] = await Promise.all([first, second, merging])
  const verdict = findVerdict(merged)

  check('(setup) the session waited behind a leader that landed it in its batch', headVerifies && leaderWaits && captured && leaderVerdict.status === 'landed' && verdict?.status === 'landed' && verdict.commitSha === leaderVerdict.commitSha, `${headVerifies} ${leaderWaits} ${captured} leader ${JSON.stringify(leaderVerdict).slice(0, 300)} session ${JSON.stringify(verdict).slice(0, 300)}`)
  check('what the fold captured is on the target, and what was made after is not', onTarget('mine.txt') && !onTarget('extra.txt'), world.git(world.root, 'ls-tree', '-r', '--name-only', TARGET).replaceAll('\n', ' '))
  check('the worktree is kept with the file made after the capture in it', existsSync(session) && existsSync(join(session, 'extra.txt')) && readFileSync(join(session, 'extra.txt'), 'utf8') === 'made after the capture\n', `worktree there: ${existsSync(session)}`)
  check('the result says the worktree is kept, what it holds and how to land it, and the session stays in it', !merged.isError && merged.data?.worktreeKept === true && merged.text.includes('The worktree holds 1 file (extra.txt)') && merged.text.includes(`that ${TARGET} does not have`) && merged.text.includes('fold again to land it') && merged.text.includes(`The session stays in the worktree at ${session}`), merged.text)

  console.log('\n── folded again ──')
  const again = await world.call('ExitWorktree', { action: 'merge' })
  const landed = findVerdict(again)
  check('the second fold lands what the worktree still held', !again.isError && landed?.status === 'landed' && onTarget('extra.txt'), again.text)
  check('a worktree that holds nothing beyond the fold is removed, and the result says so', !existsSync(session) && again.data?.worktreeKept !== true && again.text.includes('The worktree is removed'), `worktree there: ${existsSync(session)}; ${again.text}`)
} finally {
  removeScratch(world.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
