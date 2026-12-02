#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { findVerdict, openFoldWorld } from './foldWorld.ts'

const TARGET = 'working'
const WHERE = 'fix: a merge_blocked fold leaves the conflict live in the lane\'s worktree (the target head merged in and stopped: unmerged index entries, markers in the files), so the remedy its verdict gives works as written — Git op:"conflicts", op:"resolve", then ExitWorktree action:"merge" again (src/crew/fold/queue.ts, src/crew/fold/capture.ts)'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the blocked-lane proof ran past 240s. ${WHERE}`)
  process.exit(1)
}, 240_000)
watchdog.unref?.()

writeFileSync(join(proofHome, 'settings.json'), JSON.stringify({ fold: { verifyCmd: 'sh verify.sh', autoReconcile: false } }))
const world = await openFoldWorld('crew-fold-blocked', TARGET, {
  'app.txt': 'one\ntwo\nthree\n',
  'verify.sh': '#!/bin/sh\nif grep -q "<<<<<<<" app.txt; then echo "verify: conflict markers in app.txt"; exit 9; fi\nexit 0\n',
})
const git = (...args: string[]): string => world.git(world.root, ...args)

try {
  const entered = await world.call('EnterWorktree', { name: 'clash-lane' })
  const lane = typeof entered.data?.worktreePath === 'string' ? entered.data.worktreePath : ''
  check('EnterWorktree cuts the lane', !entered.isError && lane !== '' && existsSync(lane), entered.text)
  world.put(lane, 'app.txt', 'one\ntwo changed by the lane\nthree\n')
  world.git(lane, 'commit', '--quiet', '-am', 'the lane edits line two')
  world.put(world.root, 'app.txt', 'one\ntwo changed on the target\nthree\n')
  git('commit', '--quiet', '-am', 'the target edits line two')
  const targetBefore = git('rev-parse', `refs/heads/${TARGET}`)

  console.log('\n── the fold is blocked on the conflict ──')
  const blocked = await world.call('ExitWorktree', { action: 'merge' })
  const verdict = findVerdict(blocked)
  check('the verdict is merge_blocked for conflicts and names app.txt', verdict?.status === 'merge_blocked' && verdict.reason === 'conflicts' && JSON.stringify(verdict.paths ?? verdict.conflicts ?? '').includes('app.txt'), `${JSON.stringify(verdict)}; result: ${blocked.text.slice(0, 300)}`)
  check('the target did not move and its checkout is clean', git('rev-parse', `refs/heads/${TARGET}`) === targetBefore && git('status', '--porcelain').split('\n').filter(line => line !== '' && !line.slice(3).startsWith('.mercury/')).length === 0, `target ${targetBefore} -> ${git('rev-parse', `refs/heads/${TARGET}`)}`)

  console.log('\n── the remedy the verdict gives works as written ──')
  const listed = await world.call('Git', { op: 'conflicts' })
  const region = listed.text.match(/gr-[a-f0-9]+/)?.[0] ?? ''
  check('Git op:"conflicts" in the lane\'s worktree lists the region of app.txt', !listed.isError && listed.text.includes('app.txt') && region !== '', listed.text.slice(0, 400))
  const resolved = await world.call('Git', { op: 'resolve', resolutions: [{ region, content: 'two changed by both\n' }] })
  check('Git op:"resolve" takes the resolution', !resolved.isError && readFileSync(join(lane, 'app.txt'), 'utf8') === 'one\ntwo changed by both\nthree\n', `${resolved.text.slice(0, 300)}; app.txt in the lane: ${JSON.stringify(existsSync(join(lane, 'app.txt')) ? readFileSync(join(lane, 'app.txt'), 'utf8') : '(gone)')}`)
  const landed = await world.call('ExitWorktree', { action: 'merge' })
  const landedVerdict = findVerdict(landed)
  const head = git('rev-parse', `refs/heads/${TARGET}`)
  check('ExitWorktree action "merge" again lands the resolved lane', landedVerdict?.status === 'landed' && landedVerdict.commitSha === head && git('show', `${head}:app.txt`) === 'one\ntwo changed by both\nthree', `${JSON.stringify(landedVerdict)}; app.txt on the target: ${JSON.stringify(git('show', `${head}:app.txt`))}`)
  check('the target descends from both sides, its checkout holds the resolution, and no lane branch is left', world.gitOk(world.root, 'merge-base', '--is-ancestor', targetBefore, head) && readFileSync(join(world.root, 'app.txt'), 'utf8') === 'one\ntwo changed by both\nthree\n' && git('for-each-ref', '--format=%(refname:short)', 'refs/heads/mercury/lane/') === '', `lane branches: ${git('for-each-ref', '--format=%(refname:short)', 'refs/heads/mercury/lane/')}; app.txt in the checkout: ${JSON.stringify(readFileSync(join(world.root, 'app.txt'), 'utf8'))}`)
  await world.call('ExitWorktree', { action: 'keep' })
} finally {
  removeScratch(world.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
