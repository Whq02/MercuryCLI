#!/usr/bin/env bun
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { diedByKill } from './foldKill.ts'
import { BASE, SELF, TREE, check, childEnv, childFold, gateCmd, git, gitOk, pool, put, state, world, runRows, type World } from './foldRows.ts'

const { foldLane, foldRecover, foldQueueRows, FOLD_STEPS } = await import(join(TREE, 'src/crew/fold/door.ts'))

const scenarios: Record<string, () => Promise<void>> = {
  async ff() {
    const w = world('ff', BASE)
    const lane = w.lane('l1')
    put(lane, 'new/one.txt', 'one\n')
    git(lane, 'add', '--all')
    git(lane, 'commit', '-qm', 'lane commit')
    put(lane, 'loose.txt', 'loose\n')
    put(lane, 'app.txt', 'a\nb\nc\nd\ne\nf\ng\nh\nlane\n')
    const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
    check('ff: landed fast_forward verified', v.status === 'landed' && v.stage === 'fast_forward' && v.verification.state === 'verified', JSON.stringify(v))
    check('ff: target has files, clean status', existsSync(join(w.root, 'loose.txt')) && existsSync(join(w.root, 'new/one.txt')) && git(w.root, 'status', '--porcelain') === '', git(w.root, 'status', '--porcelain'))
    check('ff: lane branch gone, lane worktree on its branch at landed commit, clean', !gitOk(w.root, 'rev-parse', '--verify', 'refs/heads/mercury/lane/l1') && git(lane, 'rev-parse', 'HEAD') === v.commitSha && git(lane, 'symbolic-ref', '--short', 'HEAD') === 'worktree-l1' && git(lane, 'status', '--porcelain') === '', `${git(lane, 'status', '--porcelain')} head ${git(lane, 'rev-parse', 'HEAD')}`)
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async disjointAndLine() {
    const w = world('merge', BASE)
    const lane = w.lane('l1')
    put(lane, 'lane.txt', 'lane\n')
    put(lane, 'app.txt', 'a\nb\nc\nd\ne\nf\ng\nh\nlane-tail\n')
    put(w.root, 'target.txt', 'target\n')
    git(w.root, 'add', '--all')
    git(w.root, 'commit', '-qm', 'target moves')
    const before = git(w.root, 'rev-parse', 'HEAD')
    put(w.root, 'other.txt', 'other\nuser unstaged\n')
    put(w.root, 'untracked-user.txt', 'mine\n')
    const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
    check('disjoint: landed disjoint', v.status === 'landed' && v.stage === 'disjoint', JSON.stringify(v))
    check('disjoint: merge commit has parents (target, laneTip)', git(w.root, 'rev-list', '--parents', '-n', '1', 'working').split(' ')[1] === before, git(w.root, 'rev-list', '--parents', '-n', '1', 'working'))
    check('disjoint: user WIP preserved exactly', readFileSync(join(w.root, 'other.txt'), 'utf8') === 'other\nuser unstaged\n' && readFileSync(join(w.root, 'untracked-user.txt'), 'utf8') === 'mine\n' && git(w.root, 'status', '--porcelain') === 'M other.txt\n?? untracked-user.txt', git(w.root, 'status', '--porcelain'))
    const lane2 = w.lane('l2')
    put(lane2, 'app.txt', 'a\nb\nc\nd\ne\nf\ng\nh\nlane-tail\nlane2\n')
    put(w.root, 'app.txt', 'TOP\na\nb\nc\nd\ne\nf\ng\nh\nlane-tail\n')
    git(w.root, 'add', 'app.txt')
    git(w.root, 'commit', '-qm', 'target edits top')
    const v2 = await foldLane({ worktreePath: lane2, target: 'working', verifyCmd: 'sh verify.sh' })
    check('line: landed line_merge', v2.status === 'landed' && v2.stage === 'line_merge' && readFileSync(join(w.root, 'app.txt'), 'utf8') === 'TOP\na\nb\nc\nd\ne\nf\ng\nh\nlane-tail\nlane2\n', JSON.stringify(v2) + readFileSync(join(w.root, 'app.txt'), 'utf8'))
    const lane3 = w.lane('l3')
    put(lane3, 'app.txt', 'LANE3\na\nb\nc\nd\ne\nf\ng\nh\nlane-tail\nlane2\n')
    put(lane3, 'keep-dirty.txt', 'dirty in lane\n')
    put(w.root, 'app.txt', 'TARGET\na\nb\nc\nd\ne\nf\ng\nh\nlane-tail\nlane2\n')
    git(w.root, 'add', 'app.txt')
    git(w.root, 'commit', '-qm', 'target edits top again')
    const beforeLane = { status: git(lane3, 'status', '--porcelain'), head: git(lane3, 'rev-parse', 'HEAD'), index: readFileSync(join(git(lane3, 'rev-parse', '--absolute-git-dir'), 'index')) }
    const t = state(w.root, 'working')
    const v3 = await foldLane({ worktreePath: lane3, target: 'working', verifyCmd: 'sh verify.sh' })
    const t2 = state(w.root, 'working')
    check('conflict: merge_blocked conflicts names app.txt', v3.status === 'merge_blocked' && v3.reason === 'conflicts' && v3.paths?.[0] === 'app.txt' && v3.laneBranch === 'mercury/lane/l3', JSON.stringify(v3))
    check('conflict: target untouched', t.head === t2.head && t.index.equals(t2.index) && t.files === t2.files)
    void beforeLane
    check('conflict: live in the lane worktree (unmerged app.txt, MERGE_HEAD, on its branch at the capture)', git(lane3, 'status', '--porcelain').includes('UU app.txt') && existsSync(join(git(lane3, 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD')) && git(lane3, 'symbolic-ref', '--short', 'HEAD') === 'worktree-l3' && git(lane3, 'rev-parse', 'HEAD') === git(w.root, 'rev-parse', 'mercury/lane/l3') && v3.conflicts?.[0]?.regions === 1, `${git(lane3, 'status', '--porcelain')} ${JSON.stringify(v3.conflicts)}`)
    put(lane3, 'app.txt', 'TARGET+LANE3\na\nb\nc\nd\ne\nf\ng\nh\nlane-tail\nlane2\n')
    git(lane3, 'add', 'app.txt')
    const v4 = await foldLane({ worktreePath: lane3, target: 'working', verifyCmd: 'sh verify.sh' })
    check('conflict: resolved by hand in the lane, second fold lands by fast-forward', v4.status === 'landed' && v4.stage === 'fast_forward' && readFileSync(join(w.root, 'app.txt'), 'utf8').startsWith('TARGET+LANE3') && existsSync(join(w.root, 'keep-dirty.txt')) && git(w.root, 'status', '--porcelain') === 'M other.txt\n?? untracked-user.txt', JSON.stringify(v4) + git(w.root, 'status', '--porcelain'))
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async red() {
    const w = world('red', BASE)
    const lane = w.lane('l1')
    put(lane, 'planted-red', 'x\n')
    git(lane, 'add', 'planted-red')
    put(lane, 'staged.txt', 'staged\n')
    git(lane, 'add', 'staged.txt')
    put(lane, 'loose.txt', 'loose\n')
    put(lane, 'app.txt', 'changed\n')
    const before = { status: git(lane, 'status', '--porcelain'), head: git(lane, 'rev-parse', 'HEAD'), branch: git(lane, 'symbolic-ref', '--short', 'HEAD'), files: state(lane, 'worktree-l1').files }
    const t = state(w.root, 'working')
    const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
    const t2 = state(w.root, 'working')
    check('red: set_aside verify_failed exit 43', v.status === 'set_aside' && v.reason === 'verify_failed' && v.verification.exitCode === 43 && v.verification.outputTail?.includes('planted-red') === true, JSON.stringify(v))
    check('red: target untouched', t.head === t2.head && t.index.equals(t2.index) && t.files === t2.files)
    const after = { status: git(lane, 'status', '--porcelain'), head: git(lane, 'rev-parse', 'HEAD'), branch: git(lane, 'symbolic-ref', '--short', 'HEAD'), files: state(lane, 'worktree-l1').files }
    check('red: lane worktree exactly as it was (status, head, branch, files)', JSON.stringify(before) === JSON.stringify(after), `${JSON.stringify(before)} vs ${JSON.stringify(after)}`)
    rmSync(join(lane, 'planted-red'))
    const v2 = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
    check('red: fixed lane lands on second fold, single lane branch gone', v2.status === 'landed' && git(w.root, 'for-each-ref', 'refs/heads/mercury/') === '', JSON.stringify(v2) + git(w.root, 'for-each-ref', 'refs/heads/mercury/'))
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async overlap() {
    const w = world('overlap', BASE)
    const lane = w.lane('l1')
    put(lane, 'app.txt', 'lane version\n')
    put(lane, 'added.txt', 'lane adds\n')
    put(lane, 'ig.log', 'lane tracked log\n')
    git(lane, 'add', '-f', 'ig.log')
    put(w.root, 'app.txt', 'user dirty\n')
    const t = state(w.root, 'working')
    const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
    const t2 = state(w.root, 'working')
    check('overlap: set_aside target_overlap names app.txt', v.status === 'set_aside' && v.reason === 'target_overlap' && v.paths?.includes('app.txt') === true, JSON.stringify(v))
    check('overlap: nothing moved', t.head === t2.head && t.index.equals(t2.index) && t.files === t2.files && !existsSync(join(w.root, 'index.lock')))
    git(w.root, 'checkout', '--', 'app.txt')
    put(w.root, 'ig.log', 'user ignored local log\n')
    const v2 = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
    check('overlap: an ignored file in the way refuses too', v2.status === 'set_aside' && v2.reason === 'target_overlap' && v2.paths?.includes('ig.log') === true && readFileSync(join(w.root, 'ig.log'), 'utf8') === 'user ignored local log\n', JSON.stringify(v2))
    rmSync(join(w.root, 'ig.log'))
    const v3 = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
    check('overlap: lands once the way is clear', v3.status === 'landed' && readFileSync(join(w.root, 'ig.log'), 'utf8') === 'lane tracked log\n', JSON.stringify(v3))
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async moved() {
    const w = world('moved', { ...BASE, 'verify.sh': `#!/bin/sh\nif [ -f ../../../bump ]; then (cd ../../.. && n=$(cat bump) && echo "$n" >> bumped.txt && git add bumped.txt && git -c user.name=p -c user.email=p@e.invalid commit -qm "bump $n" && if [ "$n" = "1" ]; then rm bump; else echo 1 > bump; fi); fi\nexit 0\n` })
    const lane = w.lane('l1')
    put(lane, 'lane.txt', 'lane\n')
    put(w.root, 'bump', '1\n')
    const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
    check('moved once: retried and landed with both commits', v.status === 'landed' && existsSync(join(w.root, 'lane.txt')) && existsSync(join(w.root, 'bumped.txt')), JSON.stringify(v) + git(w.root, 'log', '--oneline'))
    const lane2 = w.lane('l2')
    put(lane2, 'lane2.txt', 'lane2\n')
    put(w.root, 'bump', '2\n')
    const v2 = await foldLane({ worktreePath: lane2, target: 'working', verifyCmd: 'sh verify.sh' })
    check('moved twice: set aside target_moved, lane kept', v2.status === 'set_aside' && v2.reason === 'target_moved' && gitOk(w.root, 'rev-parse', '--verify', 'refs/heads/mercury/lane/l2') && !existsSync(join(w.root, 'lane2.txt')), JSON.stringify(v2))
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async hang() {
    const w = world('hang', BASE)
    const lane = w.lane('l1')
    put(lane, 'hang', 'x\n')
    const started = Date.now()
    const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh', verifyTimeoutMs: 1500 })
    check('hang: timed_out and set aside within the limit', v.status === 'set_aside' && v.reason === 'verify_timed_out' && v.verification.state === 'timed_out' && Date.now() - started < 15_000, JSON.stringify(v))
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async unverified() {
    const w = world('unverified', BASE)
    const lane = w.lane('l1')
    put(lane, 'lane.txt', 'lane\n')
    git(w.root, 'checkout', '-q', '--detach')
    const v = await foldLane({ worktreePath: lane, target: 'working' })
    check('unverified: lands, says unverified, ref-only target', v.status === 'landed' && v.verification.state === 'unverified' && gitOk(w.root, 'cat-file', '-e', 'working:lane.txt'), JSON.stringify(v))
    const lane2 = w.lane('l2')
    const v2 = await foldLane({ worktreePath: lane2, target: 'working' })
    check('empty lane: nothing to land', v2.status === 'landed' && v2.next?.includes('nothing moved') === true, JSON.stringify(v2))
    const v3 = await foldLane({ worktreePath: lane2, target: 'no-such-branch' })
    check('no target branch: set aside no_target', v3.status === 'set_aside' && v3.reason === 'no_target', JSON.stringify(v3))
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async kills() {
    const cases = (FOLD_STEPS as readonly string[]).filter(stepName => stepName !== 'fold-recover' && stepName !== 'fold-restore').flatMap(stepName => (['kill', 'throw'] as const).map(mode => ({ stepName, mode })))
    await pool(cases, 6, async ({ stepName, mode }) => {
      const w = world(`kill-${stepName}`, BASE)
      const lane = w.lane('l1')
      put(lane, 'lane.txt', 'lane\n')
      git(lane, 'add', '--all')
      git(lane, 'commit', '-qm', 'lane commit')
      const laneCommit = git(lane, 'rev-parse', 'HEAD')
      put(lane, 'loose.txt', 'loose\n')
      put(w.root, 'target.txt', 'target\n')
      git(w.root, 'add', '--all')
      git(w.root, 'commit', '-qm', 'target moves')
      put(w.root, 'other.txt', 'other\nuser\n')
      const before = state(w.root, 'working')
      const run = await childFold(lane, { MERCURY_FAULT_INJECT: `${stepName}:${mode}` })
      const killed = mode === 'kill' ? diedByKill(run) : run.status === 0
      check(`${stepName}:${mode}: the child ${mode === 'kill' ? 'died by SIGKILL' : 'answered'}`, killed, `status ${run.status} signal ${run.signal} ${run.stdout.slice(-300)} ${run.stderr.slice(-300)}`)
      const recovered = mode === 'kill' ? await foldRecover(w.root) : [JSON.parse(run.stdout.slice(run.stdout.indexOf('VERDICT ') + 8))]
      const after = state(w.root, 'working')
      const v = recovered[0]
      const landed = after.head !== before.head
      const rows = await foldQueueRows(w.root)
      check(`${stepName}:${mode}: one verdict, queue settled`, recovered.length === 1 && rows.every((row: { state: string }) => row.state === 'settled'), JSON.stringify(recovered) + JSON.stringify(rows))
      check(`${stepName}:${mode}: verdict agrees with the ref (${landed ? 'landed' : 'not landed'})`, v !== undefined && (v.status === 'landed') === landed && (!landed || v.commitSha === after.head), JSON.stringify(v))
      if (landed) {
        check(`${stepName}:${mode}: landed whole: checkout matches ref, user WIP kept, no lock`, git(w.root, 'status', '--porcelain') === 'M other.txt' && existsSync(join(w.root, 'lane.txt')) && existsSync(join(w.root, 'loose.txt')) && !existsSync(join(w.root, '.git', 'index.lock')), git(w.root, 'status', '--porcelain'))
      } else {
        check(`${stepName}:${mode}: not at all: ref, index, files identical, no lock, no temp index`, after.index.equals(before.index) && after.files === before.files && !existsSync(join(w.root, '.git', 'index.lock')) && readdirSync(join(w.root, '.git')).filter(name => name.includes('mercury-fold')).join() === 'mercury-fold', `files same ${after.files === before.files} index same ${after.index.equals(before.index)} ${readdirSync(join(w.root, '.git')).join(' ')} status ${git(w.root, 'status', '--porcelain')}`)
        check(`${stepName}:${mode}: lane commits reachable from the rescue branch with the loose file`, gitOk(w.root, 'merge-base', '--is-ancestor', laneCommit, 'mercury/lane/l1') && gitOk(w.root, 'cat-file', '-e', 'mercury/lane/l1:loose.txt'), git(w.root, 'for-each-ref'))
        check(`${stepName}:${mode}: lane worktree back as it was`, git(lane, 'status', '--porcelain') === '?? loose.txt' && git(lane, 'rev-parse', 'HEAD') === laneCommit && git(lane, 'symbolic-ref', '--short', 'HEAD') === 'worktree-l1', `${git(lane, 'status', '--porcelain')} ${git(lane, 'rev-parse', '--abbrev-ref', 'HEAD')}`)
        const again = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
        check(`${stepName}:${mode}: the lane folds cleanly afterwards`, again.status === 'landed' && git(w.root, 'status', '--porcelain') === 'M other.txt' && existsSync(join(w.root, 'loose.txt')), JSON.stringify(again) + git(w.root, 'status', '--porcelain'))
      }
      rmSync(w.scratch, { recursive: true, force: true })
    })
  },
  async deepKills() {
    await Promise.all([
      ...(['fold-restore:kill', 'fold-restore:throw', 'fold-cleanup:throw#1', 'fold-settle:throw#1', 'fold-recover:throw#1'] as const).map(async spec => {
        const w = world(`deep`, BASE)
        const lane = w.lane('l1')
        put(lane, 'lane.txt', 'lane\n')
        if (spec.startsWith('fold-restore') || spec.startsWith('fold-recover')) put(lane, 'planted-red', 'x\n')
        put(w.root, 'other.txt', 'other\nuser\n')
        const before = state(w.root, 'working')
        const laneBefore = git(lane, 'status', '--porcelain')
        const run = await childFold(lane, { MERCURY_FAULT_INJECT: spec.startsWith('fold-recover') ? `fold-restore:throw#1;${spec}` : spec })
        const recovered = diedByKill(run) ? await foldRecover(w.root) : [JSON.parse(run.stdout.slice(run.stdout.indexOf('VERDICT ') + 8))]
        const after = state(w.root, 'working')
        const v = recovered[0]
        const red = spec.startsWith('fold-restore') || spec.startsWith('fold-recover')
        check(`${spec}: verdict ${red ? 'verify_failed, target untouched' : 'landed'}`, red ? v?.reason === 'verify_failed' && after.head === before.head && after.index.equals(before.index) && after.files === before.files : v?.status === 'landed' && v.commitSha === after.head, JSON.stringify(v) + run.stderr.slice(-300))
        check(`${spec}: lane worktree ${red ? 'as it was' : 'clean at the landed commit'}`, red ? git(lane, 'status', '--porcelain') === laneBefore && git(lane, 'symbolic-ref', '--short', 'HEAD') === 'worktree-l1' : git(lane, 'status', '--porcelain') === '' && git(lane, 'rev-parse', 'HEAD') === after.head, `${git(lane, 'status', '--porcelain')} | ${git(lane, 'rev-parse', '--abbrev-ref', 'HEAD')}`)
        check(`${spec}: no lock, no temp left, queue settled`, !existsSync(join(w.root, '.git', 'index.lock')) && readdirSync(join(w.root, '.git')).filter(name => name.includes('mercury-fold')).join() === 'mercury-fold' && (await foldQueueRows(w.root)).every((row: { state: string }) => row.state === 'settled'), readdirSync(join(w.root, '.git')).join(' '))
        rmSync(w.scratch, { recursive: true, force: true })
      }),
      (async () => {
        const w = world('double', BASE)
        const lane = w.lane('l1')
        put(lane, 'lane.txt', 'lane\n')
        put(w.root, 'other.txt', 'other\nuser\n')
        const before = state(w.root, 'working')
        const first = await childFold(lane, { MERCURY_FAULT_INJECT: 'fold-cas:kill' })
        const lane2 = w.lane('l2')
        put(lane2, 'lane2.txt', 'lane2\n')
        const second = await childFold(lane2, { MERCURY_FAULT_INJECT: 'fold-recover:kill' })
        check('double crash: both children died', diedByKill(first) && diedByKill(second), `${first.signal} ${second.signal} ${second.stdout} ${second.stderr.slice(-400)}`)
        const third = await foldLane({ worktreePath: lane2, target: 'working', verifyCmd: 'sh verify.sh' })
        const rows = await foldQueueRows(w.root)
        const after = state(w.root, 'working')
        check('double crash: a third process puts lane 1 back, settles the dead second row, and lands lane 2', third.status === 'landed' && rows.every((row: { state: string }) => row.state === 'settled') && existsSync(join(w.root, 'lane2.txt')) && !existsSync(join(w.root, 'lane.txt')) && git(w.root, 'status', '--porcelain') === 'M other.txt' && !existsSync(join(w.root, '.git', 'index.lock')), `${JSON.stringify(third)} ${JSON.stringify(rows.map((row: { laneId: string; state: string; step: string; verdict: { status: string; reason?: string } | null }) => [row.laneId, row.state, row.step, row.verdict?.status, row.verdict?.reason]))} ${git(w.root, 'status', '--porcelain')}`)
        check('double crash: lane 1 is whole on its rescue branch', gitOk(w.root, 'cat-file', '-e', 'mercury/lane/l1:lane.txt') && git(lane, 'status', '--porcelain') === '?? lane.txt', git(lane, 'status', '--porcelain'))
        void before
        void after
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
    ])
  },
  async reconcile() {
    const conflictWorld = (label: string, red = false) => {
      const w = world(label, BASE)
      const lane = w.lane('l1')
      put(lane, 'app.txt', 'LANE\na\nb\nc\nd\ne\nf\ng\nh\n')
      put(lane, 'lane-only.txt', 'lane\n')
      if (red) put(lane, 'planted-red', 'x\n')
      put(w.root, 'app.txt', 'TARGET\na\nb\nc\nd\ne\nf\ng\nh\n')
      git(w.root, 'add', 'app.txt')
      git(w.root, 'commit', '-qm', 'target edits top')
      return { w, lane }
    }
    const good = 'TARGET LANE\na\nb\nc\nd\ne\nf\ng\nh\n'
    await Promise.all([
      (async () => {
        const { w, lane } = conflictWorld('rec-ok')
        let asked: unknown = null
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { reconcile: async (request: { worktreePath: string; paths: string[] }) => { asked = request; put(request.worktreePath, 'app.txt', good) } })
        check('reconcile ok: landed reconciled, round ran, verified', v.status === 'landed' && v.stage === 'reconciled' && v.reconciler?.ran === true && v.verification.state === 'verified' && readFileSync(join(w.root, 'app.txt'), 'utf8') === good && existsSync(join(w.root, 'lane-only.txt')), JSON.stringify(v) + JSON.stringify(asked))
        check('reconcile ok: merge commit parents (target, lane tip), lane worktree clean on its branch at the landed commit', git(w.root, 'rev-list', '--parents', '-n', '1', 'working').split(' ').length === 3 && git(lane, 'status', '--porcelain') === '' && git(lane, 'rev-parse', 'HEAD') === v.commitSha && git(lane, 'symbolic-ref', '--short', 'HEAD') === 'worktree-l1' && !existsSync(join(git(lane, 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD')), `${git(lane, 'status', '--porcelain')}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      ...([
        ['markers left', () => undefined, 'reconcile_failed', 'app.txt'],
        ['stray edit', (root: string) => { put(root, 'app.txt', good); put(root, 'other.txt', 'stray\n') }, 'reconcile_failed', 'other.txt'],
        ['dropped tokens', (root: string) => put(root, 'app.txt', 'TARGET LANE\na\nb\n'), 'reconcile_failed', 'app.txt'],
        ['throws', () => { throw new Error('cap reached') }, 'reconcile_failed', 'app.txt'],
      ] as const).map(async ([name, act, reason, pathNamed]) => {
        const { w, lane } = conflictWorld('rec-bad')
        const before = state(w.root, 'working')
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { reconcile: async (request: { worktreePath: string }) => { act(request.worktreePath) } })
        const after = state(w.root, 'working')
        check(`reconcile ${name}: merge_blocked ${reason} naming ${pathNamed}, round ran`, v.status === 'merge_blocked' && v.reason === reason && v.paths?.includes(pathNamed) === true && v.reconciler?.ran === true, JSON.stringify(v))
        check(`reconcile ${name}: target untouched, conflict live and clean again in the lane`, before.head === after.head && before.index.equals(after.index) && before.files === after.files && git(lane, 'status', '--porcelain').includes('UU app.txt') && readFileSync(join(lane, 'app.txt'), 'utf8').includes('<<<<<<<') && readFileSync(join(lane, 'other.txt'), 'utf8') === 'other\n', git(lane, 'status', '--porcelain'))
        const second = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { reconcile: async () => { throw new Error('must not run twice for an unresolved lane') } })
        check(`reconcile ${name}: a second fold of the unresolved lane refuses before any round`, second.status === 'merge_blocked' && second.reason === 'conflicts', JSON.stringify(second))
        rmSync(w.scratch, { recursive: true, force: true })
      }),
      (async () => {
        const { w, lane } = conflictWorld('rec-red', true)
        const before = state(w.root, 'working')
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { reconcile: async (request: { worktreePath: string }) => put(request.worktreePath, 'app.txt', good) })
        const after = state(w.root, 'working')
        check('reconcile then red verify: set_aside verify_failed, round ran, target untouched', v.status === 'set_aside' && v.reason === 'verify_failed' && v.reconciler?.ran === true && before.head === after.head && before.index.equals(after.index) && before.files === after.files, JSON.stringify(v))
        check('reconcile then red verify: the lane keeps the reconciled merge on its rescue branch and its worktree', git(w.root, 'rev-parse', 'mercury/lane/l1') === git(lane, 'rev-parse', 'HEAD') && readFileSync(join(lane, 'app.txt'), 'utf8') === good && git(lane, 'status', '--porcelain') === '' && git(lane, 'symbolic-ref', '--short', 'HEAD') === 'worktree-l1', `${git(lane, 'status', '--porcelain')} ${git(w.root, 'log', '--oneline', '--graph', '--all')}`)
        rmSync(join(lane, 'planted-red'))
        git(lane, 'rm', '-q', '--cached', 'planted-red')
        const v2 = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
        check('reconcile then red verify: fixed, it lands by fast-forward with the resolution', v2.status === 'landed' && readFileSync(join(w.root, 'app.txt'), 'utf8') === good && !existsSync(join(w.root, 'planted-red')), JSON.stringify(v2))
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      ...(['fold-stage:kill', 'fold-stage:kill#2', 'fold-restore:kill'] as const).map(async spec => {
        const { w, lane } = conflictWorld('rec-kill')
        const before = state(w.root, 'working')
        const hits = spec.endsWith('#2') ? 'fold-stage:throw#0' : ''
        void hits
        const run = await childFold(lane, { MERCURY_FAULT_INJECT: spec.replace('#2', '') })
        const recovered = await foldRecover(w.root)
        const after = state(w.root, 'working')
        check(`conflict ${spec}: killed, recovered, target untouched, lane on its rescue branch`, diedByKill(run) && recovered.length === 1 && before.head === after.head && before.index.equals(after.index) && before.files === after.files && gitOk(w.root, 'cat-file', '-e', 'mercury/lane/l1:lane-only.txt'), `${run.signal} ${JSON.stringify(recovered)}`)
        check(`conflict ${spec}: recovery says blocked and leaves the conflict live`, recovered[0]?.status === 'merge_blocked' && recovered[0]?.reason === 'conflicts' && git(lane, 'status', '--porcelain').includes('UU app.txt'), JSON.stringify(recovered) + git(lane, 'status', '--porcelain'))
        put(lane, 'app.txt', good)
        git(lane, 'add', 'app.txt')
        const again = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
        check(`conflict ${spec}: resolved by hand, the next fold lands`, again.status === 'landed' && readFileSync(join(w.root, 'app.txt'), 'utf8') === good, JSON.stringify(again) + git(lane, 'status', '--porcelain'))
        rmSync(w.scratch, { recursive: true, force: true })
      }),
    ])
  },
  async batch() {
    const COUNTED = `#!/bin/sh\necho run >> ../../../../verify-runs.log\nif [ -f slow ]; then while [ ! -f ../../../../release ]; do sleep 0.02; done; fi\nif [ -f planted-red ]; then echo "verify: planted-red"; exit 43; fi\nexit 0\n`
    const runs = (w: World): number => (existsSync(join(w.scratch, 'verify-runs.log')) ? readFileSync(join(w.scratch, 'verify-runs.log'), 'utf8').trim().split('\n').length : 0)
    await Promise.all(([['all green', -1, undefined, 2], ['red third of five', 2, undefined, 5], ['red first of five', 0, undefined, 5], ['size 1', -1, 1, 6]] as const).map(async ([label, redAt, size, expectRuns]) => {
      const w = world('batch', { ...BASE, 'verify.sh': COUNTED })
      const first = w.lane('first')
      put(first, 'first.txt', 'first\n')
      put(first, 'slow', 'x\n')
      const names = ['a', 'b', 'c', 'd', 'e']
      const lanes = names.map((name, at) => {
        const lane = w.lane(name)
        put(lane, `${name}.txt`, `${name}\n`)
        if (at === redAt) put(lane, 'planted-red', 'x\n')
        return lane
      })
      const request = (worktreePath: string) => ({ worktreePath, target: 'working', verifyCmd: 'sh verify.sh', ...(size !== undefined ? { batchSize: size } : {}) })
      const leading = foldLane(request(first))
      for (let waited = 0; waited < 500; waited++) {
        const rows = (await foldQueueRows(w.root)) as Array<{ laneId: string; step: string; state: string }>
        if (rows.some(row => row.laneId === 'first' && row.step === 'fold-verify' && row.state !== 'settled')) break
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      const verdicts = []
      const pending = []
      for (const [at, lane] of lanes.entries()) {
        pending.push(foldLane(request(lane)))
        for (let waited = 0; waited < 500; waited++) {
          if ((await foldQueueRows(w.root)).length >= at + 2) break
          await new Promise(resolve => setTimeout(resolve, 20))
        }
      }
      writeFileSync(join(w.scratch, 'release'), '')
      verdicts.push(await leading, ...(await Promise.all(pending)))
      const landed = verdicts.filter(v => v.status === 'landed').map(v => v.laneId)
      const expected = ['first', ...names.filter((_, at) => at !== redAt)]
      check(`batch ${label}: the right lanes landed (${expected.join(' ')})`, JSON.stringify(landed) === JSON.stringify(expected) && expected.every(name => existsSync(join(w.root, `${name}.txt`))) && git(w.root, 'status', '--porcelain') === '', `${JSON.stringify(verdicts.map(v => [v.laneId, v.status, v.reason, v.stage]))} ${git(w.root, 'status', '--porcelain')}`)
      if (redAt >= 0) {
        const red = verdicts[redAt + 1]!
        check(`batch ${label}: the red lane is set aside with its own verify result and rescue branch, nothing of it on the target`, red.status === 'set_aside' && red.reason === 'verify_failed' && red.verification.exitCode === 43 && gitOk(w.root, 'cat-file', '-e', `mercury/lane/${names[redAt]}:planted-red`) && !existsSync(join(w.root, 'planted-red')) && !gitOk(w.root, 'cat-file', '-e', 'working:planted-red'), JSON.stringify(red))
      }
      check(`batch ${label}: ${expectRuns} verify runs`, runs(w) === expectRuns, `${runs(w)} runs`)
      check(`batch ${label}: every landed verdict names a commit the target holds`, verdicts.filter(v => v.status === 'landed').every(v => gitOk(w.root, 'merge-base', '--is-ancestor', v.commitSha, 'working')) && (await foldQueueRows(w.root)).every((row: { state: string }) => row.state === 'settled'), JSON.stringify(verdicts.map(v => v.commitSha)))
      check(`batch ${label}: lane branches left are only the red lane's`, git(w.root, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/mercury/') === (redAt >= 0 ? `mercury/lane/${names[redAt]}` : ''), git(w.root, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/mercury/'))
      check(`batch ${label}: each landed lane's worktree is clean on its branch at a landed commit`, [first, ...lanes.filter((_, at) => at !== redAt)].every(lane => git(lane, 'status', '--porcelain') === '' && gitOk(w.root, 'merge-base', '--is-ancestor', git(lane, 'rev-parse', 'HEAD'), 'working') && git(lane, 'symbolic-ref', '--short', 'HEAD').startsWith('worktree-')), [first, ...lanes].map(lane => git(lane, 'status', '--porcelain')).join('|'))
      rmSync(w.scratch, { recursive: true, force: true })
    }))
  },
  async batchKills() {
    const { spawn } = await import('node:child_process')
    const GATED = `#!/bin/sh\nif [ -f slow ]; then while [ ! -f ../../../../release ]; do sleep 0.02; done; fi\nexit 0\n`
    const launch = (lane: string, env: Record<string, string>) => new Promise<{ out: string; stdout: string; stderr: string; signal: string | null; code: number | null }>(resolve => {
      const child = spawn(process.execPath, [SELF, '--child', JSON.stringify({ worktreePath: lane, verifyCmd: 'sh verify.sh', target: 'working' })], { env: childEnv(env), stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', chunk => (stdout += String(chunk)))
      child.stderr.on('data', chunk => (stderr += String(chunk)))
      child.on('close', (code, signal) => resolve({ out: stdout + stderr, stdout, stderr, signal, code }))
    })
    const verdictIn = (out: string) => (out.includes('VERDICT ') ? JSON.parse(out.slice(out.indexOf('VERDICT ') + 8)) : null)
    const waitRow = async (w: World, laneId: string, step?: string): Promise<void> => {
      for (let waited = 0; waited < 500; waited++) {
        const rows = (await foldQueueRows(w.root)) as Array<{ laneId: string; step: string; state: string }>
        if (rows.some(row => row.laneId === laneId && (step === undefined || (row.step === step && row.state !== 'settled')))) return
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    }
    await Promise.all(([['fold-unlock:kill', true], ['fold-cleanup:kill', true], ['fold-cas:kill', false], ['fold-index:kill', false], ['fold-verify:kill', false]] as const).map(async ([spec, leaderLands]) => {
      const w = world('batch-kill', { ...BASE, 'verify.sh': GATED })
      const head = w.lane('head')
      put(head, 'head.txt', 'head\n')
      put(head, 'slow', 'x\n')
      const leader = w.lane('leader')
      put(leader, 'leader.txt', 'leader\n')
      const f1 = w.lane('f1')
      put(f1, 'f1.txt', 'f1\n')
      const f2 = w.lane('f2')
      put(f2, 'f2.txt', 'f2\n')
      put(w.root, 'other.txt', 'other\nuser\n')
      const heading = launch(head, {})
      await waitRow(w, 'head', 'fold-verify')
      const leading = launch(leader, { MERCURY_FAULT_INJECT: spec })
      await waitRow(w, 'leader')
      const following = [launch(f1, {}), launch(f2, {})]
      await Promise.all([waitRow(w, 'f1'), waitRow(w, 'f2')])
      writeFileSync(join(w.scratch, 'release'), '')
      const [h, l, a, b] = await Promise.all([heading, leading, ...following])
      const [vh, va, vb] = [verdictIn(h.out), verdictIn(a.out), verdictIn(b.out)]
      await foldRecover(w.root)
      const rows = await foldQueueRows(w.root)
      const leaderRow = rows.find((row: { laneId: string }) => row.laneId === 'leader')
      check(`batch ${spec}: the leader died, the head and both followers answered landed`, diedByKill(l) && vh?.status === 'landed' && va?.status === 'landed' && vb?.status === 'landed', `${l.signal} ${JSON.stringify([vh?.status, va?.status, vb?.status])} ${a.out.slice(-300)}`)
      check(`batch ${spec}: the leader's lane ${leaderLands ? 'landed whole' : 'was put back on its rescue branch'}`, leaderLands ? leaderRow?.verdict?.status === 'landed' && existsSync(join(w.root, 'leader.txt')) : leaderRow?.verdict?.status === 'set_aside' && !existsSync(join(w.root, 'leader.txt')) && gitOk(w.root, 'cat-file', '-e', 'mercury/lane/leader:leader.txt') && git(leader, 'status', '--porcelain') === '?? leader.txt', `${JSON.stringify(leaderRow)} ${git(leader, 'status', '--porcelain')}`)
      check(`batch ${spec}: target whole, user WIP kept, no lock, queue settled`, existsSync(join(w.root, 'head.txt')) && existsSync(join(w.root, 'f1.txt')) && existsSync(join(w.root, 'f2.txt')) && git(w.root, 'status', '--porcelain') === 'M other.txt' && !existsSync(join(w.root, '.git', 'index.lock')) && rows.every((row: { state: string }) => row.state === 'settled'), `${git(w.root, 'status', '--porcelain')} ${JSON.stringify(rows.map((row: { laneId: string; state: string }) => [row.laneId, row.state]))}`)
      check(`batch ${spec}: followers' worktrees clean at a landed commit`, [f1, f2].every(lane => git(lane, 'status', '--porcelain') === '' && gitOk(w.root, 'merge-base', '--is-ancestor', git(lane, 'rev-parse', 'HEAD'), 'working')), [f1, f2].map(lane => git(lane, 'status', '--porcelain')).join('|'))
      rmSync(w.scratch, { recursive: true, force: true })
    }))
  },
  async sifted() {
    const heard = async (told: { waiting: boolean }): Promise<boolean> => {
      for (let waited = 0; waited < 400 && !told.waiting; waited++) await new Promise(resolve => setTimeout(resolve, 25))
      return told.waiting
    }
    await Promise.all(([false, true] as const).map(async three => {
      const w = world('sifted-1', BASE)
      const head = w.lane('head')
      put(head, 'head.txt', 'head\n')
      const release = join(w.scratch, 'release')
      const first = foldLane({ worktreePath: head, target: 'working', verifyCmd: gateCmd(release) })
      for (let waited = 0; waited < 400; waited++) {
        const rows = (await foldQueueRows(w.root)) as Array<{ laneId: string; step: string; state: string }>
        if (rows.some(row => row.laneId === 'head' && row.step === 'fold-verify' && row.state !== 'settled')) break
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      const behind: Array<Promise<{ status: string; reason?: string }>> = []
      let waiting = true
      for (const [name, file] of [['l1', 'ok1.txt'], ['l2', 'hang'], ...(three ? [['l3', 'planted-red']] : [])] as Array<[string, string]>) {
        const lane = w.lane(name)
        put(lane, file, 'x\n')
        const told = { waiting: false }
        behind.push(foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh', verifyTimeoutMs: 1000 }, { onWaiting: () => { told.waiting = true } }))
        waiting = (await heard(told)) && waiting
      }
      writeFileSync(release, '')
      const [vh, v1, v2, v3] = await Promise.all([first, ...behind])
      const said = JSON.stringify([v1, v2, v3].map(v => (v === undefined ? null : `${v.status} ${v.reason ?? ''}`)))
      if (!three) check('a batch that times out is sifted: the lane that passes alone lands, the one that hangs is the one set aside', waiting && vh!.status === 'landed' && v1!.status === 'landed' && v2!.status === 'set_aside' && v2!.reason === 'verify_timed_out' && gitOk(w.root, 'cat-file', '-e', 'working:ok1.txt') && !gitOk(w.root, 'cat-file', '-e', 'working:hang'), said)
      else check('a lane found by sifting is set aside for what its own run did: timed out, not failed', waiting && v1!.status === 'landed' && v2!.status === 'set_aside' && v2!.reason === 'verify_timed_out' && v3!.status === 'set_aside' && v3!.reason === 'verify_failed', said)
      rmSync(w.scratch, { recursive: true, force: true })
    }))
  },
  async movedAgain() {
    const top = (word: string): string => `${word}\na\nb\nc\nd\ne\nf\ng\nh\n`
    const w = world('movedagain-1', BASE)
    const head = w.lane('head')
    put(head, 'app.txt', top('HEAD'))
    const lane = w.lane('l1')
    put(lane, 'app.txt', top('LANE'))
    const until = async (laneId: string, step: string): Promise<boolean> => {
      for (let waited = 0; waited < 600; waited++) {
        const rows = (await foldQueueRows(w.root)) as Array<{ laneId: string; step: string; state: string }>
        if (rows.some(row => row.laneId === laneId && row.step === step && row.state !== 'settled')) return true
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      return false
    }
    const releaseHead = join(w.scratch, 'release-head')
    const releaseLane = join(w.scratch, 'release-lane')
    const first = foldLane({ worktreePath: head, target: 'working', verifyCmd: gateCmd(releaseHead) })
    const headVerifies = await until('head', 'fold-verify')
    const told = { waiting: false }
    const second = foldLane({ worktreePath: lane, target: 'working', verifyCmd: gateCmd(releaseLane) }, { onWaiting: () => { told.waiting = true }, reconcile: async (request: { worktreePath: string }) => put(request.worktreePath, 'app.txt', top('HEAD LANE')) })
    for (let waited = 0; waited < 400 && !told.waiting; waited++) await new Promise(resolve => setTimeout(resolve, 25))
    put(lane, 'late.txt', 'late\n')
    writeFileSync(releaseHead, '')
    const vh = await first
    const laneVerifies = await until('l1', 'fold-verify')
    put(w.root, 'moved.txt', 'moved\n')
    git(w.root, 'add', 'moved.txt')
    git(w.root, 'commit', '-qm', 'the target moves while the lane is verified')
    writeFileSync(releaseLane, '')
    const v = await second
    check('a lane that changed while it waited, was reconciled, and then met a moved target still lands', headVerifies && told.waiting && laneVerifies && vh.status === 'landed' && v.status === 'landed' && gitOk(w.root, 'cat-file', '-e', 'working:late.txt') && git(w.root, 'show', 'working:app.txt') === top('HEAD LANE').trim() && gitOk(w.root, 'cat-file', '-e', 'working:moved.txt'), `${headVerifies} ${told.waiting} ${laneVerifies} ${JSON.stringify(v)}`)
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async stuck() {
    const { Database } = await import('bun:sqlite')
    const w = world('stuck-1', BASE)
    const one = w.lane('l1')
    put(one, 'one.txt', 'one\n')
    const two = w.lane('l2')
    put(two, 'two.txt', 'two\n')
    const release = join(w.scratch, 'release')
    const first = foldLane({ worktreePath: one, target: 'working', verifyCmd: gateCmd(release) }).then((verdict: { status: string }) => `answered ${verdict.status}`, (error: Error) => `threw ${error.message.slice(0, 80)}`)
    let verifying = false
    for (let waited = 0; waited < 400 && !verifying; waited++) {
      verifying = ((await foldQueueRows(w.root)) as Array<{ step: string }>).some(row => row.step === 'fold-verify')
      if (!verifying) await new Promise(resolve => setTimeout(resolve, 25))
    }
    const holder = new Database(join(w.root, '.git', 'mercury-fold', 'queue.sqlite'))
    holder.exec('PRAGMA busy_timeout = 1000')
    holder.exec("CREATE TRIGGER fail_update BEFORE UPDATE ON lanes BEGIN SELECT RAISE(FAIL, 'injected store write failure'); END")
    writeFileSync(release, '')
    const ended = await first
    holder.exec('DROP TRIGGER fail_update')
    holder.close()
    const second = await Promise.race([foldLane({ worktreePath: two, target: 'working', verifyCmd: 'true' }), new Promise(resolve => setTimeout(() => resolve({ status: 'still waiting after 30s' }), 30_000))]) as { status: string }
    check('after a fold that stopped on its store, the next fold in the same process is not left waiting behind it', verifying && ended.startsWith('threw') && second.status === 'landed', `first ${ended}; second ${JSON.stringify(second).slice(0, 300)}`)
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async edges() {
    const top = (word: string): string => `${word}\na\nb\nc\nd\ne\nf\ng\nh\n`
    const conflicted = (label: string): { w: World; lane: string } => {
      const w = world(label, BASE)
      const lane = w.lane('l1')
      put(lane, 'app.txt', top('LANE'))
      put(w.root, 'app.txt', top('TARGET'))
      git(w.root, 'add', 'app.txt')
      git(w.root, 'commit', '-qm', 'target edits the top line')
      return { w, lane }
    }
    for (const outcome of ['GUESSED', 'PROVEN']) {
      const { w, lane } = conflicted('a3')
      put(w.scratch, 'answer.txt', top('BOTH'))
      const blob = git(w.root, 'hash-object', '-w', join(w.scratch, 'answer.txt'))
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh', autoReconcile: false }, { structuralMerge: async () => ({ outcome, blob }) })
      if (outcome === 'GUESSED') check('a structural answer that is neither PROVEN nor VERIFIED is no answer', v.status === 'merge_blocked' && v.reason === 'conflicts', JSON.stringify(v))
      else check('a PROVEN structural answer lands', v.status === 'landed' && git(w.root, 'show', 'working:app.txt') === top('BOTH').trim(), JSON.stringify(v))
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('edges-1', BASE)
      const lane = w.lane('l1')
      put(lane, 'new.txt', 'new\n')
      const v = await foldLane({ worktreePath: lane })
      check('a lane with no target is set aside with its work on its lane branch', v.status === 'set_aside' && v.reason === 'no_target' && v.laneBranch === 'mercury/lane/l1' && gitOk(w.root, 'cat-file', '-e', 'mercury/lane/l1:new.txt') && git(lane, 'status', '--porcelain') === '?? new.txt', JSON.stringify(v))
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('edges-2', BASE)
      const lane = w.lane('l1')
      put(lane, 'new.txt', 'new\n')
      put(w.root, 'target.txt', 'target\n')
      git(w.root, 'add', '--all')
      git(w.root, 'commit', '-qm', 'target moves')
      const v = await foldLane({ worktreePath: lane, target: 'working', name: 'builder-one' })
      check('the merge commit names the lane as the launch named it', v.status === 'landed' && git(w.root, 'log', '-1', '--format=%s', 'working') === 'Fold lane l1 (builder-one) into working', `${JSON.stringify(v)} ${git(w.root, 'log', '-1', '--format=%s', 'working')}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const { foldFinishedLane } = await import(join(TREE, 'src/crew/fold/door.ts'))
      const { crewWorktreeResultLine } = await import(join(TREE, 'src/crew/crewmates/crewWorktreeReminder.ts'))
      const baseline = await import(join(TREE, 'src/platform/git/worktree/baseline.ts'))
      const w = world('edges-3', BASE)
      const lane = w.lane('agent-eeee5555')
      await baseline.writeWorktreeTarget(lane, 'working')
      put(lane, 'new.txt', 'new\n')
      const v = await foldFinishedLane({ agentId: 'eeee5555', worktreePath: lane, completed: true, mergeBack: true })
      const first = crewWorktreeResultLine({ worktreePath: lane }, Date.now())
      const none = await foldFinishedLane({ agentId: 'eeee5555', worktreePath: lane, completed: false, mergeBack: true })
      const second = crewWorktreeResultLine({ worktreePath: lane }, Date.now())
      check('a later run that does not fold no longer shows the earlier run\'s fold line', v?.status === 'landed' && (first ?? '').startsWith('Fold landed') && none === null && !(second ?? '').startsWith('Fold landed'), `${first} | ${second}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'fold-rows-no-commit-')))
      git(scratch, 'init', '--quiet', '--initial-branch=working')
      git(scratch, 'config', 'core.autocrlf', 'false')
      const v = await foldLane({ worktreePath: scratch, target: 'x' })
      check('a repository with no commit yet is told so', v.status === 'set_aside' && /no commit/.test(v.next ?? '') && !/is not a git worktree/.test(v.next ?? ''), JSON.stringify(v))
      rmSync(scratch, { recursive: true, force: true })
    }
    {
      const { chmodSync } = await import('node:fs')
      const w = world('edges-4', BASE)
      const lane = w.lane('l1')
      put(lane, 'new.txt', 'new\n')
      const index = join(git(lane, 'rev-parse', '--absolute-git-dir'), 'index')
      chmodSync(index, 0o000)
      const v = await foldLane({ worktreePath: lane, target: 'working' })
      chmodSync(index, 0o644)
      check('an index that cannot be read stops the fold instead of being read as HEAD', v.status === 'set_aside' && v.reason === 'interrupted' && !gitOk(w.root, 'cat-file', '-e', 'working:new.txt'), JSON.stringify(v))
      rmSync(w.scratch, { recursive: true, force: true })
    }
  },
  async undone() {
    await Promise.all([
      ...([false, true] as const).map(async killed => {
        const w = world('file-dir', { ...BASE, 'foo': 'foo\n', 'dir/a': 'a\n' })
        const lane = w.lane('l1')
        git(lane, 'rm', '-q', 'foo')
        put(lane, 'foo/bar', 'bar\n')
        git(lane, 'rm', '-q', '-r', 'dir')
        put(lane, 'dir', 'now a file\n')
        git(lane, 'add', '--all')
        git(lane, 'commit', '-qm', 'a file becomes a folder and a folder becomes a file')
        if (!killed) {
          const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
          const read = (rel: string): string => (existsSync(join(w.root, rel)) && lstatSync(join(w.root, rel)).isFile() ? readFileSync(join(w.root, rel), 'utf8') : '(not a file)')
          check('a lane that turns a file into a folder and a folder into a file lands', v.status === 'landed' && read('foo/bar') === 'bar\n' && read('dir') === 'now a file\n' && git(w.root, 'status', '--porcelain') === '', `${JSON.stringify(v)} status: ${git(w.root, 'status', '--porcelain')}`)
        } else {
          const before = state(w.root, 'working')
          const run = await childFold(lane, { MERCURY_FAULT_INJECT: 'fold-cas:kill' })
          const recovered = await foldRecover(w.root)
          const after = state(w.root, 'working')
          check('a publish undone across a file that became a folder and a folder that became a file puts both back', diedByKill(run) && recovered.length === 1 && recovered[0].status !== 'landed' && after.head === before.head && after.files === before.files && git(w.root, 'status', '--porcelain') === '' && !existsSync(join(w.root, '.git', 'index.lock')), `signal ${run.signal} ${JSON.stringify(recovered)} status: ${git(w.root, 'status', '--porcelain')}`)
        }
        rmSync(w.scratch, { recursive: true, force: true })
      }),
      (async () => {
        const w = world('gitlink', BASE)
        const lane = w.lane('l1')
        mkdirSync(join(lane, 'sub'))
        git(join(lane, 'sub'), 'init', '--quiet', '--initial-branch=main')
        git(join(lane, 'sub'), 'config', 'core.autocrlf', 'false')
        put(join(lane, 'sub'), 'inner.txt', 'inner\n')
        git(join(lane, 'sub'), 'add', '--all')
        git(join(lane, 'sub'), 'commit', '-qm', 'inner')
        git(lane, 'add', 'sub')
        git(lane, 'commit', '-qm', 'a nested repository as a gitlink')
        const before = state(w.root, 'working')
        const run = await childFold(lane, { MERCURY_FAULT_INJECT: 'fold-cas:kill' })
        const recovered = await foldRecover(w.root)
        const after = state(w.root, 'working')
        check('a publish undone after it added a gitlink leaves the checkout as it was, unlocked', diedByKill(run) && recovered.length === 1 && recovered[0].status !== 'landed' && after.head === before.head && after.files === before.files && git(w.root, 'status', '--porcelain') === '' && !existsSync(join(w.root, 'sub')) && !existsSync(join(w.root, '.git', 'index.lock')), `signal ${run.signal} ${run.stdout.slice(-200)} ${JSON.stringify(recovered)} status: ${git(w.root, 'status', '--porcelain')} lock ${existsSync(join(w.root, '.git', 'index.lock'))}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const w = world('undone-3', BASE)
        const lane = w.lane('l1')
        put(lane, 'lane.txt', 'lane\n')
        git(lane, 'add', '--all')
        git(lane, 'commit', '-qm', 'lane commit')
        const candidate = git(lane, 'rev-parse', 'HEAD')
        const run = await childFold(lane, { MERCURY_FAULT_INJECT: 'fold-unlock:kill' })
        const moved = git(w.root, 'rev-parse', 'working') === candidate
        const later = git(w.root, 'commit-tree', `${candidate}^{tree}`, '-p', candidate, '-m', 'a later commit on the target')
        git(w.root, 'update-ref', 'refs/heads/working', later, candidate)
        const recovered = await foldRecover(w.root)
        check('a fold that landed before its process died reads landed after the target moved on', diedByKill(run) && moved && recovered.length === 1 && recovered[0].status === 'landed' && recovered[0].commitSha === candidate && git(w.root, 'rev-parse', 'working') === later && git(w.root, 'status', '--porcelain') === '' && !existsSync(join(w.root, '.git', 'index.lock')) && !gitOk(w.root, 'rev-parse', '--verify', '--quiet', 'refs/heads/mercury/lane/l1'), `signal ${run.signal} moved ${moved} ${JSON.stringify(recovered)} status: ${git(w.root, 'status', '--porcelain')}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      ...(['set aside', 'killed'] as const).map(async how => {
        const w = world('undone-4', BASE)
        const side = w.lane('side')
        put(side, 'side.txt', 'side\n')
        git(side, 'add', '--all')
        git(side, 'commit', '-qm', 'side work')
        const sideSha = git(side, 'rev-parse', 'HEAD')
        const lane = w.lane('l1')
        put(lane, 'own.txt', 'own\n')
        git(lane, 'merge', '--no-commit', '--no-ff', sideSha)
        if (how === 'set aside') put(lane, 'planted-red', 'x\n')
        const mergeHead = join(git(lane, 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD')
        const before = git(lane, 'status', '--porcelain')
        if (how === 'set aside') {
          const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
          const kept = existsSync(mergeHead) ? readFileSync(mergeHead, 'utf8').trim() : '(gone)'
          check('a lane set aside in the middle of its own merge keeps that merge', v.status === 'set_aside' && kept === sideSha && git(lane, 'status', '--porcelain') === before, `${JSON.stringify(v)} MERGE_HEAD ${kept} status ${git(lane, 'status', '--porcelain')} vs ${before}`)
          rmSync(join(lane, 'planted-red'))
          const again = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
          check('folded again, the merge lands with the merged commit as a parent', again.status === 'landed' && gitOk(w.root, 'merge-base', '--is-ancestor', sideSha, 'working') && gitOk(w.root, 'cat-file', '-e', 'working:own.txt'), JSON.stringify(again))
        } else {
          const run = await childFold(lane, { MERCURY_FAULT_INJECT: 'fold-verify:kill' })
          const recovered = await foldRecover(w.root)
          const kept = existsSync(mergeHead) ? readFileSync(mergeHead, 'utf8').trim() : '(gone)'
          check('a fold killed after staging puts the lane\'s own merge back', diedByKill(run) && recovered.length === 1 && kept === sideSha && git(lane, 'status', '--porcelain') === before, `${JSON.stringify(recovered)} MERGE_HEAD ${kept} status ${git(lane, 'status', '--porcelain')} vs ${before}`)
        }
        rmSync(w.scratch, { recursive: true, force: true })
      }),
    ])
  },
  async two() {
    const w = world('two', BASE)
    const lanes = ['a', 'b', 'c', 'd'].map(name => {
      const lane = w.lane(name)
      put(lane, `${name}.txt`, `${name}\n`)
      put(lane, 'slow', 'x\n')
      return lane
    })
    const started = Date.now()
    const { spawn } = await import('node:child_process')
    const runs = await Promise.all(lanes.map((lane, at) => new Promise<{ out: string; code: number | null }>(resolve => {
      const child = spawn(process.execPath, [SELF, '--child', JSON.stringify({ worktreePath: lane, verifyCmd: 'sh verify.sh', target: 'working' })], { env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      child.stdout.on('data', chunk => (out += String(chunk)))
      child.stderr.on('data', chunk => (out += String(chunk)))
      child.on('close', code => resolve({ out, code }))
      void at
    })))
    const verdicts = runs.map(run => (run.out.includes('VERDICT ') ? JSON.parse(run.out.slice(run.out.indexOf('VERDICT ') + 8)) : { status: run.out }))
    check('two: four processes all landed', verdicts.every(v => v.status === 'landed'), JSON.stringify(verdicts).slice(0, 1500))
    check('two: all four files on target, clean, linear enough', ['a', 'b', 'c', 'd'].every(name => existsSync(join(w.root, `${name}.txt`))) && git(w.root, 'status', '--porcelain') === '', git(w.root, 'status', '--porcelain') + git(w.root, 'log', '--oneline', '--graph'))
    check('two: at least one whole 3s verify run stood behind the four landings', Date.now() - started >= 3_000, `${Date.now() - started}ms`)
    check('two: later lanes waited', verdicts.filter(v => (v.waitedMs ?? 0) > 2500).length >= 3, JSON.stringify(verdicts.map(v => v.waitedMs)))
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async released() {
    const w = world('released', BASE)
    const lane = w.lane('l1')
    put(lane, 'new.txt', 'new\n')
    const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
    const rows = await foldQueueRows(w.root)
    const removal = (() => {
      try {
        rmSync(w.scratch, { recursive: true, force: true })
        return 'removed'
      } catch (error) {
        return String(error)
      }
    })()
    check('released: once a fold and a read of its queue have answered, nothing holds the queue open and the repository can be removed', v.status === 'landed' && rows.length === 1 && removal === 'removed', `${JSON.stringify(v).slice(0, 200)} rows ${rows.length}: ${removal}`)
    if (removal !== 'removed') {
      Bun.gc(true)
      rmSync(w.scratch, { recursive: true, force: true })
    }
  },
  async statements() {
    const w = world('statements', BASE)
    const { openFoldStore } = await import(join(TREE, 'src/crew/fold/store.ts'))
    const { Database } = await import('bun:sqlite')
    const compile = Database.prototype.prepare
    const store = await openFoldStore(join(w.root, '.git'))
    let compiled = 0
    Database.prototype.prepare = function (this: InstanceType<typeof Database>, ...asked: Parameters<typeof compile>) {
      if (this.filename === store.file) compiled++
      return compile.apply(this, asked)
    } as typeof compile
    try {
      for (let asked = 0; asked < 200; asked++) {
        store.rows()
        store.unsettled()
        store.one(1)
      }
    } finally {
      Database.prototype.prepare = compile
      store.close()
    }
    check('statements: a store asked three questions two hundred times each compiles three statements, so what it keeps until it closes does not grow with its life', compiled === 3, `${compiled} statements compiled for 600 askings`)
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async noIdentity() {
    const none = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.useConfigOnly', GIT_CONFIG_VALUE_0: 'true', EMAIL: '', GIT_AUTHOR_NAME: '', GIT_AUTHOR_EMAIL: '', GIT_COMMITTER_NAME: '', GIT_COMMITTER_EMAIL: '' }
    const good = 'TARGET LANE\na\nb\nc\nd\ne\nf\ng\nh\n'
    await Promise.all([false, true].map(async reconciled => {
      const w = world(reconciled ? 'no-identity-reconciled' : 'no-identity', BASE)
      const lane = w.lane('l1')
      put(lane, 'app.txt', 'LANE\na\nb\nc\nd\ne\nf\ng\nh\n')
      put(w.root, 'app.txt', 'TARGET\na\nb\nc\nd\ne\nf\ng\nh\n')
      git(w.root, 'add', 'app.txt')
      git(w.root, 'commit', '-qm', 'target edits top')
      const run = await childFold(lane, reconciled ? { ...none, FOLD_ROWS_RECONCILE_PUTS: JSON.stringify({ 'app.txt': good }) } : none)
      const at = run.stdout.indexOf('VERDICT ')
      const v = at === -1 ? undefined : JSON.parse(run.stdout.slice(at + 8))
      const said = v === undefined ? `no verdict: ${run.stderr.slice(-300)}` : JSON.stringify(v)
      if (reconciled) check('noIdentity: on a machine with no git identity a conflict is laid out, reconciled, and the reconciled merge lands', v?.status === 'landed' && v.stage === 'reconciled' && readFileSync(join(w.root, 'app.txt'), 'utf8') === good, said)
      else check('noIdentity: on a machine with no git identity a conflict is laid out live in the lane worktree (unmerged app.txt, MERGE_HEAD)', v?.status === 'merge_blocked' && v.reason === 'conflicts' && v.conflicts?.[0]?.regions === 1 && git(lane, 'status', '--porcelain').includes('UU app.txt') && existsSync(join(git(lane, 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD')), `${said}; lane status ${JSON.stringify(git(lane, 'status', '--porcelain'))}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }))
  },
}

const WHERE: Record<string, string> = {
  ff: "climb in src/crew/fold/ladder.ts finds the fast-forward; attempt and finishLanded in src/crew/fold/queue.ts land it",
  disjointAndLine: "climb in src/crew/fold/ladder.ts builds the disjoint and the line-merged candidate; publishCandidate in src/crew/fold/publish.ts moves the target",
  red: "verifyTree in src/crew/fold/verify.ts runs fold.verifyCmd; finishAside and settleLaneWorktree in src/crew/fold/queue.ts put a set-aside lane back",
  overlap: "overlapping and syncCheckout in src/crew/fold/publish.ts refuse a landing over uncommitted work in the target's checkout",
  moved: "landLane in src/crew/fold/queue.ts tries once more when the target moved, then answers target_moved",
  hang: "commandVerdict in src/crew/fold/verify.ts ends the verify command at fold.verifyTimeoutSeconds",
  unverified: "verifyTree in src/crew/fold/verify.ts answers unverified with no command; checkedWords in src/crew/fold/door.ts says so",
  kills: "recoverHead, settleInterrupted and putBackOrGiveUp in src/crew/fold/queue.ts finish or undo a fold whose process ended; undoPublish in src/crew/fold/publish.ts",
  deepKills: "recoverHead, settleInterrupted and putBackOrGiveUp in src/crew/fold/queue.ts finish or undo a fold whose process ended; undoPublish in src/crew/fold/publish.ts",
  reconcile: "blockedRoad in src/crew/fold/queue.ts runs one reconciler round; reconcileRound in src/crew/fold/reconcile.ts checks what it wrote",
  batch: "waitingBehind and chainBehind in src/crew/fold/batch.ts chain the lanes waiting; sift and settleLandedBehind in src/crew/fold/queue.ts verify and land them",
  batchKills: "settleInterrupted and settleLandedBehind in src/crew/fold/queue.ts settle every lane of a batch whose leader ended",
  sifted: "sift in src/crew/fold/queue.ts bisects a batch on any run that does not pass and names the lane by what its own run did",
  movedAgain: "attempt in src/crew/fold/queue.ts settles a reconciled lane and captures it again when the target moved under it",
  stuck: "foldLane in src/crew/fold/queue.ts leaves the queue in a finally; leave and ownerLives in src/crew/fold/store.ts",
  edges: "structurally and foldSubject in src/crew/fold/ladder.ts; prepare and foldLane in src/crew/fold/queue.ts; foldFinishedLane in src/crew/fold/door.ts; snapshotWorktree in src/crew/fold/git.ts",
  undone: "standsInTheWay and undoPublish in src/crew/fold/publish.ts; hasLanded and settleLaneWorktree in src/crew/fold/queue.ts; mergeUnderWay and resumeMerge in src/crew/fold/git.ts",
  two: "enqueue and take in src/crew/fold/store.ts order folds across processes; takeTurn in src/crew/fold/queue.ts waits its turn",
  released: "openFoldStore and close in src/crew/fold/store.ts: a closed store holds nothing of its queue file open",
  statements: "finalizingStatements in src/crew/fold/store.ts keeps one statement for each question a store asks, and finalizes those at close",
  noIdentity: "mergeInto in src/crew/fold/git.ts lays a conflict out with the fold's own identity, as commitTree commits with it",
}

await runRows(scenarios, WHERE)
