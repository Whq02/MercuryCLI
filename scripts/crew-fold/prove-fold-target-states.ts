#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { posixFileModesApply } from '../../src/platform/host-os/files.ts'
import { openFoldRig, shPath, type FoldRig } from './foldRig.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const WHERE = 'fix: the target moves only by compare-and-swap to the commit verify ran on, retried once when it moved (attempt in src/crew/fold/queue.ts); a checked-out target moves files and index before its ref, refuses when its uncommitted or untracked work overlaps the fold and keeps the rest untouched (src/crew/fold/publish.ts); a verify command past its limit is ended with its children (src/crew/fold/verify.ts)'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the fold target proof ran past 300s: a fold never returned; the last section printed above names the case. ${WHERE}`)
  process.exit(1)
}, 300_000)
watchdog.unref?.()

const rigs: FoldRig[] = []
function rigFor(label: string, extra: Record<string, string> = {}): FoldRig {
  const rig = openFoldRig(`fold-target-${label}`)
  rigs.push(rig)
  if (Object.keys(extra).length > 0) {
    for (const [rel, text] of Object.entries(extra)) rig.put(rig.root, rel, text)
    rig.git(rig.root, 'add', '--all')
    rig.git(rig.root, 'commit', '--quiet', '-m', 'more base')
  }
  return rig
}
const commitOnTarget = (rig: FoldRig, file: string): string => `git -C ${shPath(rig.root)} -c user.name=proof -c user.email=proof@example.invalid commit -q --allow-empty -m "the target moves: ${file}"`
const differing = (a: Map<string, string>, b: Map<string, string>): string[] => [...new Set([...a.keys(), ...b.keys()])].filter(name => a.get(name) !== b.get(name))

try {
  await Promise.all([
    (async () => {
      console.log('\n── the target moves while the verify command runs ──')
      const rig = rigFor('moved-once')
      const lane = rig.lane('mover', { 'lanes/mover.txt': 'committed\n' })
      const movedFlag = shPath(join(rig.scratch, 'moved'))
      writeFileSync(rig.hookPath, `if [ ! -f ${movedFlag} ]; then touch ${movedFlag}; ${commitOnTarget(rig, 'once')}; fi\n`)
      const before = rig.head()
      const run = await rig.fold(lane)
      const head = rig.head()
      const verified = new Set(rig.verifyRuns().filter(row => row.outcome === 'green').map(row => row.tree))
      check('moved once: the fold starts again and lands on top of the new target', run.verdict?.status === 'landed' && run.verdict.commitSha === head && rig.gitOk(rig.root, 'merge-base', '--is-ancestor', lane.commits[0]!, head) && rig.git(rig.root, 'log', '--format=%s', `${before}..${head}`).includes('the target moves: once'), `${JSON.stringify(run.verdict)}; log: ${rig.git(rig.root, 'log', '--format=%s', `${before}..${head}`).replaceAll('\n', ' | ')}`)
      check('moved once: the verify command ran a second time, on the tree that was published', rig.verifyRuns().length === 2 && verified.has(rig.treeOf(head)) && rig.status() === '', `${rig.verifyRuns().length} verify run(s); target tree ${rig.treeOf(head)}; verified ${[...verified].join(' ')}; status ${JSON.stringify(rig.status())}`)
    })(),
    (async () => {
      const rig = rigFor('moved-twice')
      const lane = rig.lane('chaser', { 'lanes/chaser.txt': 'committed\n' }, { 'lanes/chaser-loose.txt': 'uncommitted\n' })
      writeFileSync(rig.hookPath, `${commitOnTarget(rig, 'again')}\n`)
      const run = await rig.fold(lane)
      check('moved twice: the lane is set aside as target_moved and the verify command ran twice, no more', run.verdict?.status === 'set_aside' && run.verdict.reason === 'target_moved' && rig.verifyRuns().length === 2, `${JSON.stringify(run.verdict)}; ${rig.verifyRuns().length} verify run(s)`)
      check('moved twice: the target holds only what moved it, its checkout is clean, and the lane is whole on its rescue branch and in its worktree', !rig.gitOk(rig.root, 'cat-file', '-e', `${rig.head()}:lanes/chaser.txt`) && rig.status() === '' && rig.gitOk(rig.root, 'merge-base', '--is-ancestor', lane.commits[0]!, 'mercury/lane/chaser') && rig.gitOk(rig.root, 'cat-file', '-e', 'mercury/lane/chaser:lanes/chaser-loose.txt') && existsSync(join(lane.path, 'lanes/chaser-loose.txt')) && rig.git(lane.path, 'rev-parse', 'HEAD') === lane.commits[0], `status ${JSON.stringify(rig.status())}; lane branches ${rig.laneBranches().join(', ')}; lane HEAD ${rig.git(lane.path, 'rev-parse', 'HEAD')}`)
    })(),
    (async () => {
      console.log('\n── a target checkout with uncommitted work ──')
      const rig = rigFor('dirty-apart', { 'notes.txt': 'notes\n', 'staged.txt': 'staged\n' })
      const lane = rig.lane('apart', { 'lanes/apart.txt': 'committed\n' })
      rig.put(rig.root, 'notes.txt', 'notes the user is still writing\n')
      rig.put(rig.root, 'staged.txt', 'a change the user has staged\n')
      rig.git(rig.root, 'add', 'staged.txt')
      rig.put(rig.root, 'scratch.txt', 'an untracked file of the user\n')
      const run = await rig.fold(lane)
      check('work the fold does not touch: the fold lands', run.verdict?.status === 'landed' && existsSync(join(rig.root, 'lanes/apart.txt')), JSON.stringify(run.verdict))
      check('and the user\'s unstaged edit, staged edit and untracked file are exactly as they were', readFileSync(join(rig.root, 'notes.txt'), 'utf8') === 'notes the user is still writing\n' && rig.git(rig.root, 'diff', '--name-only') === 'notes.txt' && rig.git(rig.root, 'diff', '--cached', '--name-only') === 'staged.txt' && rig.git(rig.root, 'show', ':staged.txt') === 'a change the user has staged' && readFileSync(join(rig.root, 'scratch.txt'), 'utf8') === 'an untracked file of the user\n', `unstaged: ${rig.git(rig.root, 'diff', '--name-only')}; staged: ${rig.git(rig.root, 'diff', '--cached', '--name-only')}; status: ${JSON.stringify(rig.status())}`)
    })(),
    ...([
      ['an unstaged edit of a file the lane changed', (rig: FoldRig) => rig.put(rig.root, 'app.txt', 'the user is editing this\n')],
      ['a staged edit of a file the lane changed', (rig: FoldRig) => { rig.put(rig.root, 'app.txt', 'the user staged this\n'); rig.git(rig.root, 'add', 'app.txt') }],
      ['an untracked file where the lane adds one', (rig: FoldRig) => rig.put(rig.root, 'lanes/clash.txt', 'the user\'s untracked file\n')],
    ] as const).map(async ([label, dirty]) => {
      const rig = rigFor('dirty-overlap')
      const lane = rig.lane('clash', { 'app.txt': 'changed by the lane\n', 'lanes/clash.txt': 'added by the lane\n' })
      dirty(rig)
      const before = { head: rig.head(), index: readFileSync(join(rig.root, '.git', 'index')), files: rig.files() }
      const run = await rig.fold(lane)
      const named = Array.isArray(run.verdict?.paths) ? (run.verdict!.paths as string[]) : []
      check(`${label}: the fold is refused as target_overlap and names the file`, run.verdict?.status !== 'landed' && run.verdict?.reason === 'target_overlap' && named.some(path => path === 'app.txt' || path === 'lanes/clash.txt'), JSON.stringify(run.verdict))
      check(`${label}: the target ref, the checkout's index and every file are byte-identical, and the lane is on its rescue branch`, rig.head() === before.head && readFileSync(join(rig.root, '.git', 'index')).equals(before.index) && differing(before.files, rig.files()).length === 0 && rig.laneBranches().includes('mercury/lane/clash'), `ref ${before.head} -> ${rig.head()}; index same ${readFileSync(join(rig.root, '.git', 'index')).equals(before.index)}; files that differ: ${differing(before.files, rig.files()).join(', ') || 'none'}; lane branches: ${rig.laneBranches().join(', ')}`)
    }),
    (async () => {
      console.log('\n── a verify command that hangs ──')
      const rig = rigFor('hang')
      const lane = rig.lane('stuck', { 'lanes/stuck.txt': 'committed\n' })
      const startedFile = join(rig.scratch, 'child.started')
      const beatFile = join(rig.scratch, 'child.beat')
      const stopFile = join(rig.scratch, 'child.stop')
      writeFileSync(rig.hookPath, `( : > ${shPath(startedFile)}; i=0; while [ "$i" -lt 60 ] && [ ! -f ${shPath(stopFile)} ]; do echo x >> ${shPath(beatFile)}; sleep 0.15; i=$((i+1)); done ) &\nwait\n`)
      const before = rig.head()
      const run = await rig.fold(lane, { verifyTimeoutMs: 1500 })
      const childStarted = existsSync(startedFile)
      const ticksBefore = existsSync(beatFile) ? readFileSync(beatFile, 'utf8').length : 0
      await new Promise(resolve => setTimeout(resolve, 450))
      const ticksAfter = existsSync(beatFile) ? readFileSync(beatFile, 'utf8').length : 0
      writeFileSync(stopFile, '')
      check('the command is ended at its limit and the lane set aside as verify_timed_out', run.verdict?.status === 'set_aside' && run.verdict.reason === 'verify_timed_out' && run.verdict.verification?.state === 'timed_out' && run.ms < 30_000, `${JSON.stringify(run.verdict)} after ${Math.round(run.ms)} ms`)
      check('the target did not move and the lane is on its rescue branch', rig.head() === before && rig.status() === '' && rig.laneBranches().includes('mercury/lane/stuck'), `ref ${before} -> ${rig.head()}; ${rig.laneBranches().join(', ')}`)
      check('nothing the command started is left running', childStarted && ticksBefore > 0 && ticksAfter === ticksBefore, `child started: ${childStarted}, heartbeat bytes before/after wait: ${ticksBefore} -> ${ticksAfter}`)
    })(),
    (async () => {
      console.log('\n── no verify command ──')
      const rig = rigFor('unverified')
      const lane = rig.lane('plain', { 'lanes/plain.txt': 'committed\n' })
      const run = await rig.fold(lane, { verifyCmd: null })
      check('the lane lands and its verdict says unverified, never verified', run.verdict?.status === 'landed' && run.verdict.verification?.state === 'unverified' && run.verdict.verification.command === undefined, JSON.stringify(run.verdict))
    })(),
    (async () => {
      console.log('\n── a target that is not checked out, and one checked out in a linked worktree ──')
      const rig = rigFor('parked')
      const lane = rig.lane('far', { 'lanes/far.txt': 'committed\n' })
      rig.git(rig.root, 'switch', '--quiet', '-c', 'parking')
      const parkedFiles = rig.files()
      const run = await rig.fold(lane)
      check('not checked out anywhere: the ref moves and no checkout is touched', run.verdict?.status === 'landed' && rig.gitOk(rig.root, 'cat-file', '-e', `${rig.head()}:lanes/far.txt`) && differing(parkedFiles, rig.files()).length === 0 && rig.git(rig.root, 'status', '--porcelain') === '', `${JSON.stringify(run.verdict)}; files that differ in the parked checkout: ${differing(parkedFiles, rig.files()).join(', ') || 'none'}`)
      const linked = join(rig.scratch, 'on-working')
      rig.git(rig.root, 'worktree', 'add', '--quiet', linked, rig.target)
      const next = rig.lane('near', { 'lanes/near.txt': 'committed\n' })
      const second = await rig.fold(next)
      check('checked out in a linked worktree: that checkout moves with the ref and stays clean', second.verdict?.status === 'landed' && existsSync(join(linked, 'lanes/near.txt')) && rig.status(linked) === '' && rig.git(linked, 'rev-parse', 'HEAD') === rig.head(), `${JSON.stringify(second.verdict)}; status there: ${JSON.stringify(rig.status(linked))}`)
    })(),
    (async () => {
      console.log('\n── a stale index.lock in the target checkout ──')
      const rig = rigFor('locked')
      const lane = rig.lane('waiting', { 'lanes/waiting.txt': 'committed\n' })
      const before = { head: rig.head(), files: rig.files() }
      writeFileSync(join(rig.root, '.git', 'index.lock'), '')
      const run = await rig.fold(lane)
      check('a foreign index.lock sets the fold aside as target_busy without touching the target', run.verdict?.status === 'set_aside' && run.verdict.reason === 'target_busy' && rig.head() === before.head && differing(before.files, rig.files()).length === 0 && rig.laneBranches().includes('mercury/lane/waiting'), `${JSON.stringify(run.verdict)}; ref ${before.head} -> ${rig.head()}; files that differ: ${differing(before.files, rig.files()).join(', ') || 'none'}`)
      check('a lock the fold did not take is left for its owner', existsSync(join(rig.root, '.git', 'index.lock')), 'the fold removed an index.lock it did not create')
      removeScratch(join(rig.root, '.git', 'index.lock'))
      const again = await rig.fold(lane)
      check('once the lock is gone the same lane lands', again.verdict?.status === 'landed' && rig.status() === '', JSON.stringify(again.verdict))
    })(),
    (async () => {
      console.log('\n── what a lane can carry ──')
      const rig = rigFor('faithful', { 'old.txt': 'to be deleted\n', 'tool.sh': '#!/bin/sh\necho tool\n', 'keep.txt': 'kept\n', '.gitignore': 'ignored/\n' })
      const lane = rig.lane('carrier', { 'name with space.txt': 'spaces\n', 'data.bin': '\u0000\u0001\u0002binary\u00ff\n' })
      removeScratch(join(lane.path, 'old.txt'))
      chmodSync(join(lane.path, 'tool.sh'), 0o755)
      if (!posixFileModesApply()) rig.git(lane.path, 'update-index', '--chmod=+x', 'tool.sh')
      rig.put(lane.path, 'ignored/cache.txt', 'never tracked\n')
      rig.put(lane.path, 'deep/er/new.txt', 'uncommitted and nested\n')
      const run = await rig.fold(lane)
      const head = rig.head()
      check('a deletion, an executable bit, a binary file, a name with a space and a nested new file all land', run.verdict?.status === 'landed' && !existsSync(join(rig.root, 'old.txt')) && (posixFileModesApply() ? (statSync(join(rig.root, 'tool.sh')).mode & 0o111) !== 0 : rig.git(rig.root, 'ls-tree', head, 'tool.sh').startsWith('100755')) && readFileSync(join(rig.root, 'data.bin')).equals(readFileSync(join(lane.path, 'data.bin'))) && existsSync(join(rig.root, 'name with space.txt')) && existsSync(join(rig.root, 'deep/er/new.txt')) && rig.status() === '', `${JSON.stringify(run.verdict)}; tree: ${rig.git(rig.root, 'ls-tree', '-r', head).replaceAll('\n', ' | ')}; status ${JSON.stringify(rig.status())}`)
      check('an ignored file of the lane is not carried', !rig.gitOk(rig.root, 'cat-file', '-e', `${head}:ignored/cache.txt`) && !existsSync(join(rig.root, 'ignored/cache.txt')), rig.git(rig.root, 'ls-tree', '-r', '--name-only', head).replaceAll('\n', ' '))
      const again = await rig.fold(lane)
      check('folding a lane that has already landed moves nothing', again.verdict?.status === 'landed' && rig.head() === head && rig.status() === '', `${JSON.stringify(again.verdict)}; ref ${head} -> ${rig.head()}`)
    })(),
    (async () => {
      const rig = rigFor('line-merge', { 'shared.txt': 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n' })
      const lane = rig.lane('top', { 'shared.txt': 'ONE by the lane\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n' })
      rig.put(rig.root, 'shared.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN by the target\n')
      rig.git(rig.root, 'commit', '--quiet', '-am', 'the target edits the last line')
      const run = await rig.fold(lane)
      const merged = rig.gitOk(rig.root, 'cat-file', '-e', `${rig.head()}:shared.txt`) ? rig.git(rig.root, 'show', `${rig.head()}:shared.txt`) : ''
      check('edits to different lines of one file merge, are verified as merged and land', run.verdict?.status === 'landed' && merged.includes('ONE by the lane') && merged.includes('TEN by the target') && run.verdict.stage === 'line_merge' && rig.status() === '', `${JSON.stringify(run.verdict)}; shared.txt: ${JSON.stringify(merged)}`)
    })(),
  ])
} finally {
  for (const rig of rigs) removeScratch(rig.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
