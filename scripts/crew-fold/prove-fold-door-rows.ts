#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BASE, SELF, TREE, check, childEnv, childFold, gateCmd, git, gitOk, laneRun, pool, put, shPath, spawnAsync, state, world, runRows, type World } from './foldRows.ts'

const { foldLane, foldQueueRows } = await import(join(TREE, 'src/crew/fold/door.ts'))

const scenarios: Record<string, () => Promise<void>> = {
  async leases() {
    const { foldFinishedLane } = await import(join(TREE, 'src/crew/fold/door.ts'))
    const { takeProjectLeases, projectLeaseHolder, listProjectLeases, releaseProjectLeases } = await import(join(TREE, 'src/crew/leases/door.ts'))
    const w = world('leases', BASE)
    const lane = w.lane('agent-aaaa1111')
    await (await import(join(TREE, 'src/platform/git/worktree/baseline.ts'))).writeWorktreeTarget(lane, 'working')
    put(lane, 'owned/in.txt', 'inside\n')
    put(lane, 'stray/out.txt', 'outside\n')
    const before = state(w.root, 'working')
    const v = await foldFinishedLane({ agentId: 'aaaa1111', worktreePath: lane, completed: true, mergeBack: true, leases: ['owned/'] })
    check('leases: a change outside the launch leases refuses the fold and names it', v?.status === 'set_aside' && v.reason === 'outside_leases' && JSON.stringify(v.paths) === '["stray/out.txt"]' && state(w.root, 'working').head === before.head, JSON.stringify(v))
    check('leases: the lane keeps its rescue branch with both files', gitOk(w.root, 'cat-file', '-e', 'mercury/lane/agent-aaaa1111:stray/out.txt') && gitOk(w.root, 'cat-file', '-e', 'mercury/lane/agent-aaaa1111:owned/in.txt'))
    rmSync(join(lane, 'stray'), { recursive: true })
    const foreign = { ...projectLeaseHolder('foreign'), sessionId: 'another-session' }
    const taken = await takeProjectLeases(w.root, ['owned/'], foreign)
    check('leases: (setup) another live holder takes owned/', taken.ok === true, JSON.stringify(taken))
    const v2 = await foldFinishedLane({ agentId: 'aaaa1111', worktreePath: lane, completed: true, mergeBack: true })
    check('leases: a path another live holder leases refuses the fold, naming the holder', v2?.status === 'set_aside' && v2.reason === 'leased_elsewhere' && v2.paths?.includes('owned/in.txt') === true && /another-session|foreign/.test(v2.next ?? ''), JSON.stringify(v2))
    await releaseProjectLeases(w.root, foreign)
    const mine = await takeProjectLeases(w.root, ['owned/'], projectLeaseHolder('aaaa1111'))
    const v3 = await foldFinishedLane({ agentId: 'aaaa1111', worktreePath: lane, completed: true, mergeBack: true, leases: ['owned/'] })
    const left = await listProjectLeases(w.root)
    check('leases: inside its leases the lane lands and its leases are settled', mine.ok === true && v3?.status === 'landed' && existsSync(join(w.root, 'owned/in.txt')) && left.length === 0, `${JSON.stringify(v3)} left ${JSON.stringify(left)}`)
    const off = await foldFinishedLane({ agentId: 'aaaa1111', worktreePath: lane, completed: true })
    const failed = await foldFinishedLane({ agentId: 'aaaa1111', worktreePath: lane, completed: false, mergeBack: true })
    check('leases: no fold unless asked, and none for a run that did not complete', off === null && failed === null)
    rmSync(w.scratch, { recursive: true, force: true })

    const { foldLaneAtSettle } = await import(join(TREE, 'src/tools/crewmate/laneSettle.ts'))
    const { beginCrewmateProjectLeases, grantLaunchLeases } = await import(join(TREE, 'src/crew/leases/door.ts'))
    const thrown = world('leases-thrown', BASE)
    const held = thrown.lane('agent-bbbb2222')
    await (await import(join(TREE, 'src/platform/git/worktree/baseline.ts'))).writeWorktreeTarget(held, 'working')
    put(held, 'owned/in.txt', 'inside\n')
    const endRun = beginCrewmateProjectLeases('bbbb2222', new AbortController().signal)
    const granted = await grantLaunchLeases('bbbb2222', { root: held, leases: ['owned/'], untilSettled: true })
    await endRun()
    const heldAfterRun = (await listProjectLeases(thrown.root)).length
    writeFileSync(join(thrown.root, '.git', 'mercury-fold'), 'not a folder\n')
    const settleError = await foldLaneAtSettle({ agentId: 'bbbb2222', worktreePath: held, completed: true, ask: { mergeBack: true, leases: ['owned/'] } }, {}).then(() => '', (error: unknown) => String(error))
    const heldAfterSettle = await listProjectLeases(thrown.root)
    check('leases: a lane whose fold throws at settle still lets go of the launch leases it kept for the fold', granted.ok === true && heldAfterRun === 1 && settleError !== '' && heldAfterSettle.length === 0, `granted ${JSON.stringify(granted)}; held after the run ${heldAfterRun}; the fold ${settleError === '' ? 'did not throw' : `threw ${settleError.slice(0, 200)}`}; still held ${JSON.stringify(heldAfterSettle.map((lease: { path: string }) => lease.path))} — foldLaneAtSettle in src/tools/crewmate/laneSettle.ts must settle the lane's leases (settleLaneLeases) when foldFinishedLane throws, as it does when the fold returns no verdict`)
    rmSync(thrown.scratch, { recursive: true, force: true })
  },
  async older() {
    const FILES = { ...BASE, 'rate.txt': 'rate 1\n', 'flag.txt': 'base\n' }
    const land = (path: string, more: Record<string, unknown> = {}, ports: Record<string, unknown> = {}) => foldLane({ worktreePath: path, target: 'working', verifyCmd: 'sh verify.sh', ...more }, ports)
    const shown = (w: World, rel: string): string => (gitOk(w.root, 'cat-file', '-e', `working:${rel}`) ? git(w.root, 'show', `working:${rel}`) : '(absent)')
    const edit = (lane: string, rel: string, text: string, message: string): string => {
      put(lane, rel, text)
      git(lane, 'add', '--all')
      git(lane, 'commit', '-qm', message)
      return git(lane, 'rev-parse', 'HEAD')
    }
    const carrying = (w: World, name: string, from: string): string => {
      const lane = w.lane(name)
      git(lane, 'cherry-pick', '--no-commit', from)
      git(lane, 'commit', '-qm', `${name}: carried from another lane`)
      edit(lane, 'own.txt', `${name}\n`, `${name}: its own work`)
      return lane
    }
    {
      const w = world('older-lane', FILES)
      const owner = w.lane('owner')
      const lane = carrying(w, 'l1', edit(owner, 'rate.txt', 'rate 2\n', 'owner: rate 2'))
      edit(lane, 'rate.txt', 'rate 3\n', 'l1: rate 3 on top of the carried 2')
      const first = await land(owner)
      const v = await land(lane)
      check('older: a lane that had the target\'s version and replaced it lands its own with no conflict', first.status === 'landed' && v.status === 'landed' && shown(w, 'rate.txt') === 'rate 3' && shown(w, 'own.txt') === 'l1' && git(w.root, 'status', '--porcelain') === '', `${JSON.stringify(v)} rate: ${shown(w, 'rate.txt')}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('older-lane-revert', FILES)
      const owner = w.lane('owner')
      const lane = carrying(w, 'l1', edit(owner, 'flag.txt', 'base\nbeta\n', 'owner: the beta flag'))
      edit(lane, 'flag.txt', 'base\n', 'l1: takes the carried flag back out')
      const first = await land(owner)
      const v = await land(lane)
      check('older: a lane that had the target\'s version and reverted it keeps its revert', first.status === 'landed' && v.status === 'landed' && shown(w, 'flag.txt') === 'base' && shown(w, 'own.txt') === 'l1', `${JSON.stringify(v)} flag: ${shown(w, 'flag.txt')}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('older-both', FILES)
      const owner = w.lane('owner')
      edit(owner, 'rate.txt', 'rate 2\n', 'owner: rate 2')
      edit(owner, 'rate.txt', 'rate 3\n', 'owner: rate 3')
      const lane = w.lane('l1')
      edit(lane, 'rate.txt', 'rate 3\n', 'l1: rate 3')
      edit(lane, 'rate.txt', 'rate 2\n', 'l1: rate 2')
      const first = await land(owner)
      const v = await land(lane, { autoReconcile: false })
      check('older: when each side had the other\'s version and replaced it, the line merge decides as before', first.status === 'landed' && v.status === 'merge_blocked' && v.reason === 'conflicts' && JSON.stringify(v.paths) === '["rate.txt"]' && shown(w, 'rate.txt') === 'rate 3', JSON.stringify(v))
      rmSync(w.scratch, { recursive: true, force: true })
    }
    for (const reconciled of [false, true]) {
      const w = world('older-conflict', FILES)
      const owner = w.lane('owner')
      const two = edit(owner, 'rate.txt', 'rate 2\n', 'owner: rate 2')
      edit(owner, 'rate.txt', 'rate 3\n', 'owner: rate 3')
      const lane = carrying(w, 'l1', two)
      edit(lane, 'app.txt', 'LANE\na\nb\nc\nd\ne\nf\ng\nh\n', 'l1: the top line')
      const first = await land(owner)
      put(w.root, 'app.txt', 'TARGET\na\nb\nc\nd\ne\nf\ng\nh\n')
      git(w.root, 'add', 'app.txt')
      git(w.root, 'commit', '-qm', 'target edits the top line')
      if (!reconciled) {
        const v = await land(lane, { autoReconcile: false })
        const unmerged = git(lane, 'diff', '--name-only', '--diff-filter=U')
        check('older: a conflict laid out in the lane names only the real conflict, and the carried older copy already reads as the target\'s', first.status === 'landed' && v.status === 'merge_blocked' && v.reason === 'conflicts' && JSON.stringify(v.paths) === '["app.txt"]' && unmerged === 'app.txt' && readFileSync(join(lane, 'rate.txt'), 'utf8') === 'rate 3\n', `${JSON.stringify(v)} unmerged: ${unmerged} rate: ${readFileSync(join(lane, 'rate.txt'), 'utf8')}`)
      } else {
        const asked: string[][] = []
        const v = await land(lane, {}, { reconcile: async (request: { worktreePath: string; paths: string[] }) => { asked.push(request.paths); put(request.worktreePath, 'app.txt', 'TARGET LANE\na\nb\nc\nd\ne\nf\ng\nh\n') } })
        check('older: the reconciler is handed the real conflict alone, and the merge it makes keeps the target\'s newer version', v.status === 'landed' && v.stage === 'reconciled' && JSON.stringify(asked) === '[["app.txt"]]' && shown(w, 'rate.txt') === 'rate 3' && shown(w, 'app.txt') === 'TARGET LANE\na\nb\nc\nd\ne\nf\ng\nh' && /1 older copy the lane carried was left out/.test(v.next ?? ''), `${JSON.stringify(v)} asked ${JSON.stringify(asked)} rate: ${shown(w, 'rate.txt')}`)
      }
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const { foldFinishedLane } = await import(join(TREE, 'src/crew/fold/door.ts'))
      const baseline = await import(join(TREE, 'src/platform/git/worktree/baseline.ts'))
      const w = world('older-carry', FILES)
      const maker = w.lane('maker')
      const upstream = edit(maker, 'rate.txt', 'rate 2\n', 'upstream: rate 2')
      git(maker, 'reset', '--quiet', '--hard', 'HEAD~1')
      git(w.root, 'update-ref', 'refs/remotes/origin/feature', upstream)
      const lane = w.lane('agent-cccc3333')
      await baseline.writeWorktreeTarget(lane, 'working')
      git(lane, 'cherry-pick', '--no-commit', upstream)
      git(lane, 'commit', '-qm', 'cccc: carried from upstream')
      edit(lane, 'own/x.txt', 'x\n', 'cccc: its own work')
      const before = git(w.root, 'rev-parse', 'working')
      const v = await foldFinishedLane({ agentId: 'cccc3333', worktreePath: lane, completed: true, mergeBack: true, leases: ['own/'] })
      check('older: a strict lane that carries work no lane has landed waits for it: merge_blocked, the path, the ref it is on and the call that folds again', v?.status === 'merge_blocked' && v.reason === 'outside_leases' && JSON.stringify(v.paths) === '["rate.txt"]' && (v.next ?? '').includes('origin/feature') && (v.next ?? '').includes('ResumeCrewmate to:"cccc3333"') && git(w.root, 'rev-parse', 'working') === before && readFileSync(join(lane, 'own/x.txt'), 'utf8') === 'x\n', JSON.stringify(v))
      git(w.root, 'merge', '--quiet', '--ff-only', upstream)
      const again = await foldFinishedLane({ agentId: 'cccc3333', worktreePath: lane, completed: true, mergeBack: true, leases: ['own/'] })
      check('older: once that work is on the target the same lane lands', again?.status === 'landed' && shown(w, 'own/x.txt') === 'x' && shown(w, 'rate.txt') === 'rate 2', JSON.stringify(again))
      rmSync(w.scratch, { recursive: true, force: true })
    }
  },
  async leaseTurn() {
    const { foldFinishedLane } = await import(join(TREE, 'src/crew/fold/door.ts'))
    const { laneLeaseDoor } = await import(join(TREE, 'src/crew/fold/leases.ts'))
    const { takeProjectLeases, projectLeaseHolder, releaseProjectLeases } = await import(join(TREE, 'src/crew/leases/door.ts'))
    const baseline = await import(join(TREE, 'src/platform/git/worktree/baseline.ts'))
    const COUNTED = `#!/bin/sh\necho run >> ../../../../verify-runs\nif [ -f slow ]; then while [ ! -f ../../../../release ]; do sleep 0.02; done; fi\nexit 0\n`
    const foreign = { ...projectLeaseHolder('foreign'), sessionId: 'another-session' }
    const heard = async (told: { waiting: boolean }): Promise<boolean> => {
      for (let waited = 0; waited < 400 && !told.waiting; waited++) await new Promise(resolve => setTimeout(resolve, 25))
      return told.waiting
    }
    const until = async (w: World, laneId: string, step: string): Promise<boolean> => {
      for (let waited = 0; waited < 400; waited++) {
        const rows = (await foldQueueRows(w.root)) as Array<{ laneId: string; step: string; state: string }>
        if (rows.some(row => row.laneId === laneId && row.step === step && row.state !== 'settled')) return true
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      return false
    }
    {
      const w = world('lease-turn', BASE)
      const slow = w.lane('slow')
      put(slow, 'slow.txt', 'x\n')
      const lane = w.lane('agent-1ea5e002')
      await baseline.writeWorktreeTarget(lane, 'working')
      put(lane, 'owned/in.txt', 'inside\n')
      const release = join(w.scratch, 'release')
      const first = foldLane({ worktreePath: slow, target: 'working', verifyCmd: gateCmd(release) })
      const verifying = await until(w, 'slow', 'fold-verify')
      const told = { waiting: false }
      const second = foldFinishedLane({ agentId: '1ea5e002', worktreePath: lane, completed: true, mergeBack: true }, { onWaiting: () => { told.waiting = true } })
      const waiting = await heard(told)
      const taken = await takeProjectLeases(w.root, ['owned/'], foreign)
      writeFileSync(release, '')
      const [va, vb] = await Promise.all([first, second])
      check('leaseTurn: (setup) the lane was captured and waiting when another holder took the lease', verifying && waiting && taken.ok === true && va.status === 'landed', `${verifying} ${waiting} ${JSON.stringify(taken)} ${JSON.stringify(va)}`)
      check('leaseTurn: a lease another holder takes while the lane waits refuses it at its turn', vb?.status === 'set_aside' && vb.reason === 'leased_elsewhere' && vb.paths?.includes('owned/in.txt') === true && !gitOk(w.root, 'cat-file', '-e', 'working:owned/in.txt'), JSON.stringify(vb))
      await releaseProjectLeases(w.root, foreign)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    for (const leased of [false, true]) {
      const w = world('lease-batch', { ...BASE, 'verify.sh': COUNTED })
      const slow = w.lane('slow')
      put(slow, 'slow', 'x\n')
      const leader = w.lane('agent-1ea5e001')
      put(leader, 'lead/in.txt', 'leader\n')
      const follower = w.lane('agent-1ea5e002')
      put(follower, 'owned/in.txt', 'follower\n')
      const head = foldLane({ worktreePath: slow, target: 'working', verifyCmd: 'sh verify.sh' })
      const verifying = await until(w, 'slow', 'fold-verify')
      const [toldOne, toldTwo] = [{ waiting: false }, { waiting: false }]
      const one = foldLane({ worktreePath: leader, target: 'working', verifyCmd: 'sh verify.sh' }, { leases: laneLeaseDoor('1ea5e001'), onWaiting: () => { toldOne.waiting = true } })
      const leaderWaits = await heard(toldOne)
      const two = foldLane({ worktreePath: follower, target: 'working', verifyCmd: 'sh verify.sh' }, { leases: laneLeaseDoor('1ea5e002'), onWaiting: () => { toldTwo.waiting = true } })
      const followerWaits = await heard(toldTwo)
      if (leased) await takeProjectLeases(w.root, ['owned/'], foreign)
      writeFileSync(join(w.scratch, 'release'), '')
      const [vh, v1, v2] = await Promise.all([head, one, two])
      const runs = readFileSync(join(w.scratch, 'verify-runs'), 'utf8').trim().split('\n').length
      if (!leased) check('leaseTurn: two lanes that each fold under a lease door still land in one batch behind the head', verifying && leaderWaits && followerWaits && vh.status === 'landed' && v1.status === 'landed' && v2.status === 'landed' && runs === 2, `${runs} verify runs; ${JSON.stringify(v1)} ${JSON.stringify(v2)}`)
      else check('leaseTurn: a follower whose landing another holder leases is left out of the batch, and refused at its own turn', verifying && leaderWaits && followerWaits && v1.status === 'landed' && v2.status === 'set_aside' && v2.reason === 'leased_elsewhere' && !gitOk(w.root, 'cat-file', '-e', 'working:owned/in.txt') && gitOk(w.root, 'cat-file', '-e', 'working:lead/in.txt'), `${runs} verify runs; ${JSON.stringify(v1)} ${JSON.stringify(v2)}`)
      if (leased) await releaseProjectLeases(w.root, foreign)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const TEN = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n'
      const w = world('lease-rename', { ...BASE, 'a.ts': TEN })
      const lane = w.lane('agent-dddd4444')
      await baseline.writeWorktreeTarget(lane, 'working')
      put(lane, 'a.ts', TEN.replace('two', 'TWO by the lane'))
      git(lane, 'commit', '-qam', 'dddd: line two')
      git(w.root, 'mv', 'a.ts', 'b.ts')
      git(w.root, 'commit', '-qm', 'the target renames a.ts to b.ts')
      const v = await foldFinishedLane({ agentId: 'dddd4444', worktreePath: lane, completed: true, mergeBack: true, leases: ['a.ts'] })
      const [major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(git(w.root, '--version'))?.slice(1) ?? []).map(Number)
      if (major > 2 || (major === 2 && minor >= 38)) check('leaseTurn: an edit the merge carries onto a path the target renamed out of the lane\'s leases is refused, naming that path', v?.status === 'set_aside' && v.reason === 'outside_leases' && JSON.stringify(v.paths) === '["b.ts"]' && git(w.root, 'show', 'working:b.ts') === TEN.trim(), JSON.stringify(v))
      else check('leaseTurn: on a git older than 2.38 an edit onto a path the target renamed is refused in the rename sentence before the leases are asked, and nothing moves', v?.status === 'merge_blocked' && v.reason === 'conflicts' && typeof v.next === 'string' && v.next.startsWith('a.ts was renamed on one side and changed on the other, which the fold cannot merge on git ') && git(w.root, 'show', 'working:b.ts') === TEN.trim(), JSON.stringify(v))
      rmSync(w.scratch, { recursive: true, force: true })
    }
  },
  async handover() {
    const { laneLeaseDoor } = await import(join(TREE, 'src/crew/fold/leases.ts'))
    const { sessionLeaseDoor } = await import(join(TREE, 'src/crew/fold/door.ts'))
    const leases = await import(join(TREE, 'src/crew/leases/door.ts'))
    type Row = { path: string; holder: { agentId: string } }
    const held = async (w: World): Promise<string> => ((await leases.listProjectLeases(w.root)) as Row[]).map(row => `${row.holder.agentId}:${row.path}`).sort().join(' ')
    for (const [what, leased, conflicted] of [['a file lease', 'src/a.ts', 'src/a.ts'], ['a directory lease', 'src/', 'src/a.ts']] as const) {
      for (const ending of ['ends', 'is aborted']) {
        const w = world('handover-1', { ...BASE, 'src/a.ts': 'a\n', 'src/b.ts': 'b\n' })
        const lane = w.lane('agent-hhhh1111')
        const [laneRun, reconcilerRun] = [new AbortController(), new AbortController()]
        leases.beginCrewmateProjectLeases('hhhh1111', laneRun.signal)
        const mine = await leases.grantLaunchLeases('hhhh1111', { root: lane, leases: [leased], strict_leases: true, untilSettled: true })
        const before = await held(w)
        const giveBack = await laneLeaseDoor('hhhh1111').handOver(lane, [conflicted])
        leases.beginCrewmateProjectLeases('rrrr9999', reconcilerRun.signal)
        const theirs = await leases.grantLaunchLeases('rrrr9999', { root: lane, leases: [conflicted], strict_leases: true })
        const during = await held(w)
        if (ending === 'is aborted') reconcilerRun.abort()
        else await leases.releaseProjectLeases(w.root, leases.projectLeaseHolder('rrrr9999'), undefined)
        if (typeof giveBack === 'function') await giveBack()
        const after = await held(w)
        check(`a lane holding ${what} hands the conflicted path to its reconciler, and has what it held back when the reconciler ${ending}`, mine.ok === true && theirs.ok === true && during.includes('rrrr9999:') && after === before && before.includes('hhhh1111:'), `mine ${JSON.stringify(mine).slice(0, 160)} theirs ${JSON.stringify(theirs).slice(0, 260)} before [${before}] during [${during}] after [${after}]`)
        laneRun.abort()
        reconcilerRun.abort()
        rmSync(w.scratch, { recursive: true, force: true })
      }
    }
    {
      const w = world('session', { ...BASE, 'src/a.ts': 'a\n' })
      const lane = w.lane('session-lane')
      const run = new AbortController()
      const mine = await leases.takeProjectLeases(w.root, ['src/a.ts'])
      const before = await held(w)
      const giveBack = await sessionLeaseDoor().handOver(lane, ['src/a.ts'])
      leases.beginCrewmateProjectLeases('rrrr9999', run.signal)
      const theirs = await leases.grantLaunchLeases('rrrr9999', { root: lane, leases: ['src/a.ts'], strict_leases: true })
      run.abort()
      if (typeof giveBack === 'function') await giveBack()
      const after = await held(w)
      check('the session\'s own lease is handed over for the round and is the session\'s again after it', mine.ok === true && theirs.ok === true && after === before && before !== '', `mine ${JSON.stringify(mine).slice(0, 160)} theirs ${JSON.stringify(theirs).slice(0, 260)} before [${before}] after [${after}]`)
      await leases.releaseProjectLeases(w.root)
      rmSync(w.scratch, { recursive: true, force: true })
    }
  },
  async freed() {
    const { foldFinishedLane } = await import(join(TREE, 'src/crew/fold/door.ts'))
    const baseline = await import(join(TREE, 'src/platform/git/worktree/baseline.ts'))
    const w = world('freed', { ...BASE, 'rate.txt': 'rate 1\n' })
    const edit = (lane: string, rel: string, text: string, message: string): string => {
      put(lane, rel, text)
      git(lane, 'add', '--all')
      git(lane, 'commit', '-qm', message)
      return git(lane, 'rev-parse', 'HEAD')
    }
    const lanes: Record<string, string> = {}
    for (const id of ['f1eed001', 'f1eed002', 'f1eed003']) {
      lanes[id] = w.lane(`agent-${id}`)
      await baseline.writeWorktreeTarget(lanes[id]!, 'working')
    }
    const made = edit(lanes.f1eed002!, 'rate.txt', 'rate 2\n', 'bbbb: rate 2')
    git(lanes.f1eed001!, 'cherry-pick', '--no-commit', made)
    git(lanes.f1eed001!, 'commit', '-qm', 'aaaa: carried from bbbb')
    edit(lanes.f1eed001!, 'own/x.txt', 'x\n', 'aaaa: its own work')
    edit(lanes.f1eed003!, 'else/y.txt', 'y\n', 'cccc: work nobody waits for')
    const settle = (id: string, leases: string[]) => foldFinishedLane({ agentId: id, worktreePath: lanes[id]!, completed: true, mergeBack: true, leases })
    const waits = await settle('f1eed001', ['own/'])
    const beside = await settle('f1eed003', ['else/'])
    const lands = await settle('f1eed002', ['rate.txt'])
    check('freed: (setup) the carrying lane waits on the lane whose work it carries', waits?.status === 'merge_blocked' && (waits.next ?? '').includes('worktree-agent-f1eed002'), JSON.stringify(waits))
    check('freed: a landing that brings nothing a lane waits for names no lane', beside?.status === 'landed' && !(beside.next ?? '').includes('f1eed001'), JSON.stringify(beside))
    check('freed: the landing that brings what a lane was waiting for names that lane and the call that folds it again', lands?.status === 'landed' && (lands.next ?? '').includes('agent-f1eed001') && (lands.next ?? '').includes('ResumeCrewmate to:"f1eed001"'), JSON.stringify(lands))
    const again = await settle('f1eed001', ['own/'])
    check('freed: asked again, the lane that waited lands', again?.status === 'landed' && gitOk(w.root, 'cat-file', '-e', 'working:own/x.txt') && git(w.root, 'show', 'working:rate.txt') === 'rate 2', JSON.stringify(again))
    const later = await foldLane({ worktreePath: w.lane('l9'), target: 'working' })
    check('freed: once the lane that waited has landed, later landings name it no more', !(later.next ?? '').includes('f1eed001'), JSON.stringify(later))
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async fenced() {
    const { foldFinishedLane } = await import(join(TREE, 'src/crew/fold/door.ts'))
    const { laneLeaseDoor } = await import(join(TREE, 'src/crew/fold/leases.ts'))
    const baseline = await import(join(TREE, 'src/platform/git/worktree/baseline.ts'))
    const { chmodSync, renameSync } = await import('node:fs')
    const moveTarget = (root: string, rel: string, text: string): void => {
      put(root, rel, text)
      git(root, 'add', rel)
      git(root, 'commit', '-qm', `the target changes ${rel}`)
    }
    const cases: Array<{ label: string; act: (lane: string, root: string) => void; outside: string[] }> = [
      { label: 'a new file outside them, on a target that moved elsewhere', act: (lane, root) => { put(lane, 'owned/in.txt', 'in\n'); put(lane, 'stray/out.txt', 'out\n'); moveTarget(root, 'elsewhere.txt', 'moved\n') }, outside: ['stray/out.txt'] },
      { label: 'a deletion outside them', act: lane => { put(lane, 'owned/in.txt', 'in\n'); rmSync(join(lane, 'other.txt')) }, outside: ['other.txt'] },
      { label: 'a file moved out of them', act: lane => { mkdirSync(join(lane, 'stray')); renameSync(join(lane, 'owned/kept.txt'), join(lane, 'stray/kept.txt')) }, outside: ['stray/kept.txt'] },
      { label: 'a change of mode alone outside them', act: lane => { put(lane, 'owned/in.txt', 'in\n'); chmodSync(join(lane, 'other.txt'), 0o755) }, outside: ['other.txt'] },
      { label: 'a conflicted file outside them, before any reconciler is asked', act: (lane, root) => { put(lane, 'owned/in.txt', 'in\n'); put(lane, 'app.txt', 'LANE\nb\nc\nd\ne\nf\ng\nh\n'); moveTarget(root, 'app.txt', 'TARGET\nb\nc\nd\ne\nf\ng\nh\n') }, outside: ['app.txt'] },
    ]
    await Promise.all(cases.map(async (one, at) => {
      const w = world(`fenced-${at}`, { ...BASE, 'owned/kept.txt': 'kept\n' })
      const id = `aaaa000${at}`
      const lane = w.lane(`agent-${id}`)
      await baseline.writeWorktreeTarget(lane, 'working')
      one.act(lane, w.root)
      const before = { target: state(w.root, 'working'), lane: git(lane, 'status', '--porcelain') }
      let rounds = 0
      const v = await foldFinishedLane({ agentId: id, worktreePath: lane, completed: true, mergeBack: true, leases: ['owned/'] }, { reconcile: async () => { rounds++ } })
      const after = state(w.root, 'working')
      check(`fenced: ${one.label}, refuses the fold and names it`, v?.status === 'set_aside' && v.reason === 'outside_leases' && JSON.stringify(v.paths) === JSON.stringify(one.outside) && rounds === 0, `${JSON.stringify(v)} rounds ${rounds}`)
      check(`fenced: ${one.label}: the target is untouched, the lane is as it was, and its work is on its lane branch`, before.target.head === after.head && before.target.index.equals(after.index) && before.target.files === after.files && git(lane, 'status', '--porcelain') === before.lane && gitOk(w.root, 'rev-parse', '--verify', '--quiet', `refs/heads/mercury/lane/agent-${id}`), `${git(lane, 'status', '--porcelain')} vs ${before.lane}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }))
    {
      const w = world('fenced-inside', { ...BASE, 'owned/kept.txt': 'kept\n' })
      const lane = w.lane('agent-aaaa0009')
      await baseline.writeWorktreeTarget(lane, 'working')
      put(lane, 'owned/in.txt', 'in\n')
      rmSync(join(lane, 'owned/kept.txt'))
      moveTarget(w.root, 'elsewhere.txt', 'moved\n')
      const v = await foldFinishedLane({ agentId: 'aaaa0009', worktreePath: lane, completed: true, mergeBack: true, leases: ['owned/'] })
      check('fenced: a lane whose every change is inside its leases lands on a target that moved elsewhere', v?.status === 'landed' && gitOk(w.root, 'cat-file', '-e', 'working:owned/in.txt') && !gitOk(w.root, 'cat-file', '-e', 'working:owned/kept.txt') && gitOk(w.root, 'cat-file', '-e', 'working:elsewhere.txt'), JSON.stringify(v))
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('fenced-batch', BASE)
      const heard = async (told: { waiting: boolean }): Promise<boolean> => {
        for (let waited = 0; waited < 400 && !told.waiting; waited++) await new Promise(resolve => setTimeout(resolve, 25))
        return told.waiting
      }
      const [slow, leader, follower] = ['slow', 'agent-fe0ced01', 'agent-fe0ced02'].map(name => w.lane(name)) as [string, string, string]
      put(slow, 'slow.txt', 'x\n')
      put(leader, 'lead/in.txt', 'leader\n')
      put(follower, 'owned/in.txt', 'follower\n')
      put(follower, 'stray/out.txt', 'outside\n')
      const release = join(w.scratch, 'release')
      const head = foldLane({ worktreePath: slow, target: 'working', verifyCmd: gateCmd(release) })
      for (let waited = 0; waited < 400; waited++) {
        const rows = (await foldQueueRows(w.root)) as Array<{ laneId: string; step: string; state: string }>
        if (rows.some(row => row.laneId === 'slow' && row.step === 'fold-verify' && row.state !== 'settled')) break
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      const [toldOne, toldTwo] = [{ waiting: false }, { waiting: false }]
      const one = foldLane({ worktreePath: leader, target: 'working', verifyCmd: 'sh verify.sh' }, { leases: laneLeaseDoor('fe0ced01'), onWaiting: () => { toldOne.waiting = true } })
      const leaderWaits = await heard(toldOne)
      const two = foldLane({ worktreePath: follower, target: 'working', verifyCmd: 'sh verify.sh', leases: ['owned/'] }, { leases: laneLeaseDoor('fe0ced02'), onWaiting: () => { toldTwo.waiting = true } })
      const followerWaits = await heard(toldTwo)
      writeFileSync(release, '')
      const [vh, v1, v2] = await Promise.all([head, one, two])
      check('fenced: a lane waiting behind a leader with a change outside its leases is not landed by that leader, and is refused at its own turn', leaderWaits && followerWaits && vh.status === 'landed' && v1.status === 'landed' && v2.status === 'set_aside' && v2.reason === 'outside_leases' && JSON.stringify(v2.paths) === '["stray/out.txt"]' && gitOk(w.root, 'cat-file', '-e', 'working:lead/in.txt') && !gitOk(w.root, 'cat-file', '-e', 'working:owned/in.txt') && !gitOk(w.root, 'cat-file', '-e', 'working:stray/out.txt'), `${leaderWaits} ${followerWaits} ${JSON.stringify(v1)} ${JSON.stringify(v2)}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
  },
  async asked() {
    const cells: Array<{ label: string; settings: Record<string, unknown>; ask: { mergeBack?: boolean; completed?: boolean }; detached?: boolean; expect: 'folded' | 'kept' | 'no_target' }> = [
      { label: 'no merge_back word with fold.auto unset', settings: {}, ask: {}, expect: 'kept' },
      { label: 'no merge_back word with fold.auto true', settings: { fold: { auto: true } }, ask: {}, expect: 'folded' },
      { label: 'merge_back false with fold.auto set', settings: { fold: { auto: true } }, ask: { mergeBack: false }, expect: 'kept' },
      { label: 'merge_back true with fold.auto unset', settings: {}, ask: { mergeBack: true }, expect: 'folded' },
      { label: 'merge_back true with fold.auto false', settings: { fold: { auto: false } }, ask: { mergeBack: true }, expect: 'folded' },
      { label: 'no merge_back word with fold.auto false', settings: { fold: { auto: false } }, ask: {}, expect: 'kept' },
      { label: 'fold.auto set and a run that did not complete', settings: { fold: { auto: true } }, ask: { completed: false }, expect: 'kept' },
      { label: 'merge_back true and a run that did not complete', settings: {}, ask: { mergeBack: true, completed: false }, expect: 'kept' },
      { label: 'fold.auto set and no branch recorded to fold onto', settings: { fold: { auto: true } }, ask: {}, detached: true, expect: 'kept' },
      { label: 'merge_back true and no branch recorded to fold onto', settings: {}, ask: { mergeBack: true }, detached: true, expect: 'no_target' },
    ]
    await pool(cells, 6, async (cell, at) => {
      const w = world(`asked-${at}`, BASE)
      if (cell.detached === true) git(w.root, 'checkout', '--quiet', '--detach')
      const slug = `agent-aaaa000${at}`
      const { said, out } = await laneRun(w, cell.settings, { mode: 'crew', slug, ...cell.ask })
      const landed = gitOk(w.root, 'cat-file', '-e', 'working:made.txt')
      const seen = `${JSON.stringify(said)} ${said === null ? out : ''}`
      if (cell.expect === 'folded') check(`asked: ${cell.label}: the lane is folded, and its result line and reminder say so`, said?.verdict?.status === 'landed' && landed && (said.line ?? '').startsWith('Fold landed: lane ') && said.words === 'folded onto working', seen)
      if (cell.expect === 'kept') check(`asked: ${cell.label}: the lane is not folded, nothing is queued, and its worktree is kept with what it made`, said !== null && said.verdict === null && !landed && existsSync(join(said.path, 'made.txt')) && !existsSync(join(w.root, '.git', 'mercury-fold')) && (said.line ?? '').startsWith(`Worktree kept: ${said.path}`) && said.words === `worktree left: ${said.path}`, seen)
      if (cell.expect === 'no_target') check(`asked: ${cell.label}: the fold is set aside saying so, with the lane's work on its lane branch`, said?.verdict?.status === 'set_aside' && said.verdict.reason === 'no_target' && !landed && gitOk(w.root, 'cat-file', '-e', `mercury/lane/${slug}:made.txt`) && (said.line ?? '').startsWith('Fold set aside (no_target') && (said.line ?? '').endsWith(`Nothing moved; the lane's commits are on mercury/lane/${slug}. The lane was cut from a checkout with no branch checked out. Name the branch to land on, then fold again.`) && said.words === `fold set aside (no_target), worktree left: ${said.path}`, seen)
      rmSync(w.scratch, { recursive: true, force: true })
    })
  },
  async reminder() {
    const { foldFinishedLane, foldLeftWords } = await import(join(TREE, 'src/crew/fold/door.ts'))
    const reminder = await import(join(TREE, 'src/crew/crewmates/crewWorktreeReminder.ts'))
    const baseline = await import(join(TREE, 'src/platform/git/worktree/baseline.ts'))
    {
      const w = world('reminder-red', BASE)
      const { said, out } = await laneRun(w, { fold: { verifyCmd: 'sh verify.sh' } }, { mode: 'crew', slug: 'agent-aaaa1111', mergeBack: true, files: { 'planted-red': 'x\n' } })
      const line = said?.line ?? ''
      check('reminder: a lane set aside by its verify command reads the reason, the exit code, where its commits are, what to do and the end of the output', said?.verdict?.status === 'set_aside' && line.startsWith('Fold set aside (verify_failed; sh verify.sh exited 43).') && line.includes("working did not move; the lane's commits are on mercury/lane/agent-aaaa1111.") && line.includes('then fold again') && line.endsWith('verify: planted-red') && said.words === `fold set aside (verify_failed), worktree left: ${said.path}`, `${JSON.stringify(said)} ${said === null ? out : ''}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('reminder-blocked', BASE)
      const lane = w.lane('agent-eeee7001')
      await baseline.writeWorktreeTarget(lane, 'working')
      put(lane, 'app.txt', 'LANE\nb\nc\nd\ne\nf\ng\nh\n')
      put(w.root, 'app.txt', 'TARGET\nb\nc\nd\ne\nf\ng\nh\n')
      git(w.root, 'add', 'app.txt')
      git(w.root, 'commit', '-qm', 'target edits the top line')
      const v = await foldFinishedLane({ agentId: 'eeee7001', worktreePath: lane, completed: true, mergeBack: true })
      const line = reminder.crewWorktreeResultLine({ worktreePath: lane }, Date.now()) ?? ''
      check('reminder: a blocked lane reads the conflict, its files, and the calls that settle it', v?.status === 'merge_blocked' && line.startsWith('Fold blocked (conflicts;') && line.includes('Files: app.txt.') && line.includes('EnterWorktree name agent-eeee7001') && line.includes('ExitWorktree action:"merge"') && reminder.crewWorktreeLeftWords(lane) === `fold blocked (conflicts), worktree left: ${lane}`, `${line} | ${reminder.crewWorktreeLeftWords(lane)}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('reminder-more', BASE)
      const [head, leader, follower] = ['head', 'agent-aaaa1111', 'agent-bbbb2222'].map(name => w.lane(name)) as [string, string, string]
      for (const lane of [leader, follower]) await baseline.writeWorktreeTarget(lane, 'working')
      put(head, 'head.txt', 'head\n')
      put(leader, 'lead.txt', 'leader\n')
      put(follower, 'e1.txt', 'e1\n')
      const home = join(w.scratch, 'home-door')
      mkdirSync(home, { recursive: true })
      writeFileSync(join(home, 'settings.json'), JSON.stringify({ fold: { verifyCmd: 'sh verify.sh' } }))
      const run = await spawnAsync([SELF, '--door', JSON.stringify({ head, leader, follower, release: join(w.scratch, 'release-door') })], { cwd: w.root, env: childEnv({ FOLD_ROWS_HOME: home }) })
      const at = run.stdout.indexOf('DOOR ')
      type Told = { verdict: { status: string; commitSha?: string } | null; line: string | null; words: string }
      const said = at === -1 ? null : (JSON.parse(run.stdout.slice(at + 5)) as { waited: boolean; queued: string | null; leader: Told; follower: Told })
      const seen = `${JSON.stringify(said)} ${said === null ? `${run.stdout.slice(-300)} ${run.stderr.slice(-600)}` : ''}`
      check('reminder: while a lane waits its line says what it waits behind', said?.waited === true && /^Fold queued: fold waiting behind head \(verify, \d+s\), 2 ahead\.$/.test(said.queued ?? ''), seen)
      check('reminder: a landed lane whose worktree holds nothing more reads landed, and no more', said?.leader.verdict?.status === 'landed' && (said.leader.line ?? '').startsWith('Fold landed: lane agent-aaaa1111 is on working at ') && !(said.leader.line ?? '').includes('The worktree holds') && said.leader.words === 'folded onto working', seen)
      check('reminder: a landed lane whose worktree changed after its capture names what it still holds and how to land it', said?.follower.verdict?.status === 'landed' && (said.follower.line ?? '').startsWith('Fold landed: lane agent-bbbb2222 is on working at ') && (said.follower.line ?? '').endsWith('The worktree holds 1 file (extra.txt) that working does not have, made after the fold captured it: fold again to land it.') && said.follower.words === `folded onto working, worktree holds more: ${follower}` && existsSync(join(follower, 'extra.txt')) && gitOk(w.root, 'cat-file', '-e', 'working:e1.txt') && !gitOk(w.root, 'cat-file', '-e', 'working:extra.txt'), seen)
      const again = await foldLane({ worktreePath: follower, target: 'working', verifyCmd: 'sh verify.sh' })
      check('reminder: folded again as the line says, what the worktree still held lands', again.status === 'landed' && gitOk(w.root, 'cat-file', '-e', 'working:extra.txt'), JSON.stringify(again))
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const { foldVerdictLine } = await import(join(TREE, 'src/crew/fold/door.ts'))
      const w = world('reminder-sentences', BASE)
      const overlapped = w.lane('overlapped')
      put(overlapped, 'other.txt', 'other\nby the lane\n')
      put(w.root, 'other.txt', 'other\nuncommitted in the target\n')
      const o = await foldLane({ worktreePath: overlapped, target: 'working' })
      git(w.root, 'checkout', '--quiet', '--', 'other.txt')
      const nowhere = w.lane('nowhere')
      put(nowhere, 'new.txt', 'new\n')
      const n = await foldLane({ worktreePath: nowhere, target: 'no-such-branch' })
      const nested = w.lane('nested')
      mkdirSync(join(nested, 'inner'))
      git(join(nested, 'inner'), 'init', '--quiet')
      git(join(nested, 'inner'), 'config', 'core.autocrlf', 'false')
      put(join(nested, 'inner'), 'x.txt', 'x\n')
      git(join(nested, 'inner'), 'add', '--all')
      git(join(nested, 'inner'), 'commit', '--quiet', '-m', 'inner')
      const r = await foldLane({ worktreePath: nested, target: 'working' })
      check('reminder: a fold set aside for work in the target reads as sentences, ending with what to do', o.status === 'set_aside' && o.reason === 'target_overlap' && /\. Files: other\.txt\. Uncommitted work in \S+ overlaps the fold: commit or set that work aside, then fold again\.$/.test(foldVerdictLine(o)), foldVerdictLine(o))
      check('reminder: a fold onto a branch that does not exist says nothing moved, and names the branch', n.status === 'set_aside' && n.reason === 'no_target' && foldVerdictLine(n).endsWith("Nothing moved; the lane's commits are on mercury/lane/nowhere. The branch no-such-branch does not exist. Name the branch to land on, then fold again."), foldVerdictLine(n))
      check('reminder: a lane that cannot be captured says why in a sentence', r.status === 'set_aside' && r.reason === 'lane_unreadable' && / The lane holds a git repository of its own at inner, which a commit cannot carry\.$/.test(foldVerdictLine(r)), foldVerdictLine(r))
      rmSync(w.scratch, { recursive: true, force: true })
    }
    check('reminder: the words for what a worktree still holds count one file', foldLeftWords({ files: ['a.txt'], commits: 0 }, 'working') === 'The worktree holds 1 file (a.txt) that working does not have, made after the fold captured it: fold again to land it', foldLeftWords({ files: ['a.txt'], commits: 0 }, 'working'))
    check('reminder: the words for what a worktree still holds name three files, count the rest, and count commits', foldLeftWords({ files: ['a', 'b', 'c', 'd'], commits: 2 }, 'main') === 'The worktree holds 4 files (a, b, c, …) and 2 commits that main does not have, made after the fold captured it: fold again to land them', foldLeftWords({ files: ['a', 'b', 'c', 'd'], commits: 2 }, 'main'))
  },
  async bounds() {
    const { foldReconcilerOf, foldWithSettings } = await import(join(TREE, 'src/crew/fold/door.ts'))
    const good = 'TARGET LANE\na\nb\nc\nd\ne\nf\ng\nh\n'
    const conflictWorld = (label: string) => {
      const w = world(label, { ...BASE, 'app.txt': 'legacyRate\na\nb\nc\nd\ne\nf\ng\nh\n' })
      const lane = w.lane('l1')
      put(lane, 'app.txt', 'LANE\na\nb\nc\nd\ne\nf\ng\nh\n')
      put(w.root, 'app.txt', 'TARGET\na\nb\nc\nd\ne\nf\ng\nh\n')
      git(w.root, 'add', 'app.txt')
      git(w.root, 'commit', '-qm', 'target edits the top line')
      return { w, lane }
    }
    const session = (calls: Array<Record<string, unknown>>, status: string | null, write: boolean) =>
      foldReconcilerOf(
        { options: { tools: status === null ? [] : [{ name: 'Crewmate', call: async (input: Record<string, unknown>) => { calls.push(input); if (write) put(String(input.cwd), 'app.txt', good); return { data: { status } } } }] } },
        async () => ({ behavior: 'allow' }),
        {},
      )
    await Promise.all([
      (async () => {
        const { w, lane } = conflictWorld('bounds-returned')
        const before = state(w.root, 'working')
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { reconcile: async (request: { worktreePath: string }) => put(request.worktreePath, 'app.txt', 'TARGET LANE legacyRate\na\nb\nc\nd\ne\nf\ng\nh\n') })
        const after = state(w.root, 'working')
        check('bounds: a reconciler that brings back a word both sides deleted is refused, naming the word', v.status === 'merge_blocked' && v.reason === 'reconcile_failed' && JSON.stringify(v.paths) === '["app.txt"]' && (v.next ?? '').includes('brought back what both sides deleted (legacyRate)') && before.head === after.head && before.files === after.files && git(w.root, 'show', 'refs/mercury-fold/reconcile/l1:app.txt').startsWith('TARGET LANE legacyRate'), JSON.stringify(v))
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const { w, lane } = conflictWorld('bounds-launch')
        const calls: Array<Record<string, unknown>> = []
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { reconcile: session(calls, 'completed', true) })
        const call = calls[0] ?? {}
        const prompt = String(call.prompt ?? '')
        check("bounds: the reconciler is launched once, in the lane's worktree, in the foreground, under strict leases on the conflicted files alone", v.status === 'landed' && v.stage === 'reconciled' && v.reconciler?.ran === true && calls.length === 1 && call.cwd === lane && JSON.stringify(call.leases) === '["app.txt"]' && call.strict_leases === true && call.run_in_background === false, `${JSON.stringify(v)} ${JSON.stringify(call).slice(0, 300)}`)
        check('bounds: its brief names the only files it may change, where the conflict is, the verify command, and that it must not commit', prompt.includes('the only files you may change: app.txt.') && /- app\.txt: lines 1-\d+/.test(prompt) && prompt.includes('sh verify.sh') && prompt.includes('Do not commit'), prompt)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const { w, lane } = conflictWorld('bounds-default-on')
        const calls: Array<Record<string, unknown>> = []
        const v = await foldWithSettings({ worktreePath: lane, target: 'working' }, { reconcile: session(calls, 'completed', true) })
        check('bounds: fold.autoReconcile defaults to on through foldWithSettings and the verdict records the round ran', v.status === 'landed' && v.stage === 'reconciled' && v.reconciler?.ran === true && calls.length === 1, `${JSON.stringify(v)} calls ${calls.length}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      ...([['that ends failed', 'failed', '(the reconciler did not finish: it ended failed)'], ['that is still running in the background', 'async_launched', '(the reconciler did not finish: it ended async_launched)']] as const).map(async ([label, status, said]) => {
        const { w, lane } = conflictWorld('bounds-ended')
        const before = state(w.root, 'working')
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { reconcile: session([], status, true) })
        const after = state(w.root, 'working')
        check(`bounds: a reconciler ${label} lands nothing, even when the file it left reads resolved`, v.status === 'merge_blocked' && v.reason === 'reconcile_failed' && (v.next ?? '').includes(said) && before.head === after.head && before.files === after.files && git(lane, 'status', '--porcelain').includes('UU app.txt'), `${JSON.stringify(v)} ${git(lane, 'status', '--porcelain')}`)
        rmSync(w.scratch, { recursive: true, force: true })
      }),
      (async () => {
        const { w, lane } = conflictWorld('bounds-no-tool')
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { reconcile: session([], null, false) })
        check('bounds: a session with no Crewmate tool blocks the fold and says why', v.status === 'merge_blocked' && v.reason === 'reconcile_failed' && (v.next ?? '').includes('no Crewmate tool') && git(lane, 'status', '--porcelain').includes('UU app.txt'), JSON.stringify(v))
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const { w, lane } = conflictWorld('bounds-off')
        let rounds = 0
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh', autoReconcile: false }, { reconcile: async () => { rounds++ } })
        check('bounds: with fold.autoReconcile off no reconciler is asked and the conflict is left live', v.status === 'merge_blocked' && v.reason === 'conflicts' && rounds === 0 && v.reconciler === undefined && git(lane, 'status', '--porcelain').includes('UU app.txt'), JSON.stringify(v))
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
    ])
  },
  async timed() {
    const { foldVerdictLine } = await import(join(TREE, 'src/crew/fold/door.ts'))
    const w = world('timed', BASE)
    const made = (name: string, rel: string): string => {
      const lane = w.lane(name)
      put(lane, rel, `${name}\n`)
      return lane
    }
    const v = await foldLane({ worktreePath: made('slow', 'slow.txt'), target: 'working', verifyCmd: 'sleep 1' })
    check('timed: a verified fold says how long its verify command ran', v.status === 'landed' && v.verification.state === 'verified' && v.verification.exitCode === 0 && typeof v.verification.durationMs === 'number' && v.verification.durationMs >= 950 && v.verification.durationMs < 8000 && /verified by sleep 1 \(exit 0, [1-7](\.\d)?s\)/.test(foldVerdictLine(v)), `${JSON.stringify(v.verification)} ${foldVerdictLine(v)}`)
    const t = await foldLane({ worktreePath: made('hung', 'hung.txt'), target: 'working', verifyCmd: 'sleep 30', verifyTimeoutMs: 1200 })
    check('timed: a verify command ended at its limit has no exit code and the time it was given', t.status === 'set_aside' && t.reason === 'verify_timed_out' && t.verification.state === 'timed_out' && (t.verification.exitCode ?? null) === null && typeof t.verification.durationMs === 'number' && t.verification.durationMs >= 1150 && t.verification.durationMs < 9000 && foldVerdictLine(t).includes('sleep 30 ran past its limit and was ended'), `${JSON.stringify(t.verification)} ${foldVerdictLine(t)}`)
    const r = await foldLane({ worktreePath: made('red', 'planted-red'), target: 'working', verifyCmd: 'sh verify.sh' })
    check('timed: a verify command that fails gives its exit code, its time and the end of its output', r.status === 'set_aside' && r.reason === 'verify_failed' && r.verification.state === 'failed' && r.verification.exitCode === 43 && typeof r.verification.durationMs === 'number' && r.verification.durationMs < 5000 && (r.verification.outputTail ?? '').includes('verify: planted-red') && foldVerdictLine(r).includes('sh verify.sh exited 43') && foldVerdictLine(r).endsWith('verify: planted-red'), `${JSON.stringify(r.verification)} ${foldVerdictLine(r)}`)
    const u = await foldLane({ worktreePath: made('bare', 'bare.txt'), target: 'working' })
    check('timed: with no verify command nothing is timed and the fold reads unverified', u.status === 'landed' && u.verification.state === 'unverified' && u.verification.durationMs === undefined && u.verification.command === undefined && u.verification.exitCode === undefined && foldVerdictLine(u).includes('unverified: no fold.verifyCmd is set'), `${JSON.stringify(u.verification)} ${foldVerdictLine(u)}`)
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async stopped() {
    const { foldVerdictLine } = await import(join(TREE, 'src/crew/fold/door.ts'))
    const verdictIn = (out: string) => (out.includes('VERDICT ') ? JSON.parse(out.slice(out.indexOf('VERDICT ') + 8)) : null)
    const lineOf = (run: { stdout: string; stderr: string }): { v: { status?: string; verification?: { state?: string; started?: boolean; exitCode?: number | null } } | null; line: string } => {
      const v = verdictIn(run.stdout)
      return { v, line: v === null ? `no verdict: ${run.stderr.slice(-300)}` : foldVerdictLine(v) }
    }
    const indexOf = (lane: string): string => join(git(lane, 'rev-parse', '--absolute-git-dir'), 'index')
    {
      const w = world('stopped', BASE)
      const lane = w.lane('stalled')
      put(lane, 'stalled.txt', 'stalled\n')
      const index = readFileSync(indexOf(lane))
      const status = git(lane, 'status', '--porcelain')
      const { v, line } = lineOf(await childFold(lane, { MERCURY_FAULT_INJECT: 'fold-capture@stalled:throw;fold-recover@stalled:throw' }))
      check("stopped: a fold that stopped before it made the lane's branch never says the lane's work is on it, and says where the work is", v?.status === 'set_aside' && !gitOk(w.root, 'rev-parse', '--verify', '--quiet', 'refs/heads/mercury/lane/stalled') && !line.includes('mercury/lane/stalled') && line.includes("The lane's work stays in its worktree"), line)
      check('stopped: a fold whose verify command was set and never ran says it did not run, not that none is set', v?.verification?.state === 'unverified' && line.includes('unverified: sh verify.sh did not run') && !line.includes('no fold.verifyCmd is set'), line)
      check('stopped: a fold that changed nothing never says it could not be put back; it says where it stopped and why', readFileSync(indexOf(lane)).equals(index) && git(lane, 'status', '--porcelain') === status && !line.includes('could not be put back') && line.includes('The fold stopped at fold-capture: injected fault at fold-capture.'), line)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('stopped-staged', BASE)
      const lane = w.lane('staged')
      put(lane, 'staged.txt', 'staged\n')
      const index = readFileSync(indexOf(lane))
      const { v, line } = lineOf(await childFold(lane, { MERCURY_FAULT_INJECT: 'fold-stage@staged:throw;fold-recover@staged:throw' }))
      check("stopped: a fold that staged its lane but changed nothing in it never says it could not be put back, and its lane's branch holds the work", v?.status === 'set_aside' && readFileSync(indexOf(lane)).equals(index) && !line.includes('could not be put back') && line.includes('The fold stopped at fold-stage: injected fault at fold-stage.') && gitOk(w.root, 'cat-file', '-e', 'mercury/lane/staged:staged.txt') && line.includes("The lane's work is on mercury/lane/staged"), line)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const { foldRecover } = await import(join(TREE, 'src/crew/fold/door.ts'))
      const moved = `${BASE['app.txt']}the target moved on\n`
      const stoppedWhilePlacing = async (label: string): Promise<{ lane: string; scratch: string; dead: { signal: string | null } }> => {
        const w = world(label, BASE)
        const lane = w.lane(label)
        put(lane, 'placing.txt', 'placing\n')
        put(w.root, 'app.txt', moved)
        git(w.root, 'commit', '-qam', 'the target moves on')
        const dead = await childFold(lane, { MERCURY_FAULT_INJECT: `fold-stage@${label}:kill` })
        put(lane, 'app.txt', moved)
        return { lane, scratch: w.scratch, dead }
      }
      {
        const { lane, scratch, dead } = await stoppedWhilePlacing('placing')
        const [v] = await foldRecover(join(lane, '..', '..', '..'))
        check('stopped: a lane stopped while its candidate was being placed is put back to what the capture held, and says only why it stopped', dead.signal === 'SIGKILL' && readFileSync(join(lane, 'app.txt'), 'utf8') === BASE['app.txt'] && existsSync(join(lane, 'placing.txt')) && v !== undefined && !foldVerdictLine(v).includes('could not be put back'), `signal ${dead.signal}; app.txt ${JSON.stringify(readFileSync(join(lane, 'app.txt'), 'utf8'))}; ${v === undefined ? 'no verdict' : foldVerdictLine(v)}`)
        rmSync(scratch, { recursive: true, force: true })
      }
      {
        const { lane, scratch, dead } = await stoppedWhilePlacing('placing-held')
        const index = indexOf(lane)
        renameSync(index, `${index}.aside`)
        mkdirSync(index)
        const [v] = await foldRecover(join(lane, '..', '..', '..'))
        rmSync(index, { recursive: true, force: true })
        renameSync(`${index}.aside`, index)
        check('stopped: when that restore fails, the lane is no longer what the capture held, and the verdict says it could not be put back', dead.signal === 'SIGKILL' && v !== undefined && foldVerdictLine(v).includes('could not be put back'), v === undefined ? 'no verdict' : foldVerdictLine(v))
        rmSync(scratch, { recursive: true, force: true })
      }
    }
    {
      const w = world('stopped-synced', BASE)
      const lane = w.lane('synced')
      put(lane, 'synced.txt', 'synced\n')
      const { v, line } = lineOf(await childFold(lane, { MERCURY_FAULT_INJECT: 'fold-index@synced:throw;fold-recover@synced:throw' }))
      check("stopped: a fold that changed the target's checkout and then could not put it back still says so", v?.status === 'set_aside' && line.includes('could not be put back (injected fault at fold-recover)'), line)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const name = 'held-index-a-lane-named-long-enough-to-carry-the-cause-past-any-cut'
      const w = world('stopped-cut', BASE)
      const lane = w.lane(name)
      put(lane, 'held.txt', 'held\n')
      const index = indexOf(lane)
      renameSync(index, `${index}.aside`)
      mkdirSync(index)
      const said = spawnSync('git', ['ls-files', '--unmerged', '-z'], { cwd: lane, encoding: 'utf8' }).stderr
      const cause = said.includes('/index: ') ? said.slice(said.indexOf('/index: ') + '/index: '.length).split('\n')[0]!.trim() : ''
      const { line } = lineOf(await childFold(lane, {}))
      rmSync(index, { recursive: true, force: true })
      renameSync(`${index}.aside`, index)
      check('stopped: the cause of a stop is kept whole, and the path in front of it is what is shortened', cause !== '' && line.includes(`…/.git/worktrees/${name}/index: ${cause}`), `${line} — git's own cause: ${cause || said.slice(0, 200)}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const { foldRecover } = await import(join(TREE, 'src/crew/fold/door.ts'))
      const { renderCrewPayloads } = await import(join(TREE, 'src/crew/payloads/contracts.ts'))
      const recoveredLine = async (w: World): Promise<string> => {
        const [v] = await foldRecover(w.root)
        return v === undefined ? 'no verdict' : foldVerdictLine(v)
      }
      await Promise.all([
        (async () => {
          const w = world('stopped-unstarted', BASE)
          const lane = w.lane('unstarted')
          put(lane, 'unstarted.txt', 'unstarted\n')
          const dead = await childFold(lane, { MERCURY_FAULT_INJECT: 'fold-verify@unstarted:kill' })
          const line = await recoveredLine(w)
          check('stopped: a fold killed at fold-verify, before its command started, says once recovered that the command did not run', dead.signal === 'SIGKILL' && line.includes('unverified: sh verify.sh did not run') && !line.includes('did not finish'), `signal ${dead.signal}; ${line}`)
          rmSync(w.scratch, { recursive: true, force: true })
        })(),
        (async () => {
          const w = world('stopped-verifying', BASE)
          const lane = w.lane('verifying')
          put(lane, 'verifying.txt', 'verifying\n')
          const started = join(w.scratch, 'verify-started')
          const command = `: > ${shPath(started)} ; sleep 8`
          const { v, line } = lineOf(await childFold(lane, { FOLD_ROWS_ABORT_ON_FILE: started }, { verifyCmd: command }))
          const rendered = v === null ? '' : String(renderCrewPayloads([v]))
          check('stopped: a fold the session stopped while its verify command ran says the command did not finish, in its line and in its payload alike', v?.status === 'set_aside' && line.includes(`unverified: ${command} did not finish`) && !line.includes('did not run') && rendered.includes(`unverified: ${command} did not finish`), `${line} | ${rendered}`)
          check('stopped: that payload says the command was started in a field of its own, and gives it no exit code', v?.verification?.started === true && v.verification.exitCode === undefined, JSON.stringify(v?.verification))
          rmSync(w.scratch, { recursive: true, force: true })
        })(),
        (async () => {
          const w = world('stopped-ended', BASE)
          const lane = w.lane('ended')
          put(lane, 'ended.txt', 'ended\n')
          const started = join(w.scratch, 'verify-started')
          const command = `: > ${shPath(started)} ; sleep 30`
          const run = await childFold(lane, { FOLD_ROWS_EXIT_ON_FILE: started }, { verifyCmd: command })
          const line = await recoveredLine(w)
          check('stopped: a fold whose process ended while its verify command ran says once recovered that the command did not finish', run.status === 0 && line.includes(`unverified: ${command} did not finish`) && !line.includes('did not run'), `exit ${run.status}; ${line}`)
          rmSync(w.scratch, { recursive: true, force: true })
        })(),
        (async () => {
          const w = world('stopped-unborn', BASE)
          const unborn = join(w.scratch, 'unborn')
          mkdirSync(unborn)
          git(unborn, 'init', '--quiet')
          const v = await foldLane({ worktreePath: unborn, target: 'working', verifyCmd: 'sh verify.sh' })
          const line = foldVerdictLine(v)
          check('stopped: a fold refused before it is queued names the verify command it was given and says it did not run', v.status === 'set_aside' && v.verification.command === 'sh verify.sh' && line.includes('unverified: sh verify.sh did not run') && !line.includes('no fold.verifyCmd is set') && line.includes('has no commit yet'), line)
          rmSync(w.scratch, { recursive: true, force: true })
        })(),
        (async () => {
          const w = world('stopped-vanished', BASE)
          const lane = w.lane('vanished')
          put(lane, 'vanished.txt', 'vanished\n')
          const dead = await childFold(lane, { MERCURY_FAULT_INJECT: 'fold-capture@vanished:kill' })
          rmSync(lane, { recursive: true, force: true })
          const line = await recoveredLine(w)
          check('stopped: a fold whose lane worktree is removed before anything of it was captured says the worktree is gone and nothing was captured, never that the work stays in it', dead.signal === 'SIGKILL' && line.includes("The lane's worktree is gone and nothing of the lane was captured.") && !line.includes('stays in its worktree') && !line.includes('mercury/lane/vanished'), `signal ${dead.signal}; ${line}`)
          rmSync(w.scratch, { recursive: true, force: true })
        })(),
        (async () => {
          const { verifyTree } = await import(join(TREE, 'src/crew/fold/verify.ts'))
          const w = world('stopped-early', BASE)
          const lane = w.lane('early')
          put(lane, 'early.txt', 'early\n')
          const base = git(w.root, 'rev-parse', 'working')
          const stop = new AbortController()
          stop.abort()
          const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { signal: stop.signal })
          const line = foldVerdictLine(v)
          check('stopped: a fold the session stopped before its verify command started says the command did not run, and that the stop came before it', v.status === 'set_aside' && v.reason === 'interrupted' && v.verification.exitCode === undefined && line.includes('unverified: sh verify.sh did not run') && !line.includes('did not finish') && line.includes('the session stopped the fold before') && !line.includes('while its verify command ran') && git(w.root, 'rev-parse', 'working') === base, line)
          let started = false
          const said = await verifyTree(lane, { command: 'sh verify.sh', limitMs: 60_000, logPath: join(w.scratch, 'early.log'), diagnosed: undefined, signal: stop.signal, onStarted: () => { started = true } }).then(() => 'it returned', (error: unknown) => String((error as Error).message))
          check('stopped: a verify command whose session was stopped before it started is never started, and says the stop came before it', !started && said === 'the session stopped the fold before its verify command started', `started ${started}; ${said}`)
          rmSync(w.scratch, { recursive: true, force: true })
        })(),
      ])
    }
  },
  async retried() {
    const { foldVerdictLine } = await import(join(TREE, 'src/crew/fold/door.ts'))
    const userGit = (w: World): string => `git -C ${shPath(w.root)} -c user.name=p -c user.email=p@e.invalid`
    const movedWhileVerified = async (name: string, laneEdit: (lane: string) => void, firstRun: (w: World) => string) => {
      const w = world(`retried-${name}`, BASE)
      const lane = w.lane(name)
      laneEdit(lane)
      const once = join(w.scratch, 'once')
      const verifyCmd = `if [ ! -f ${shPath(once)} ]; then : > ${shPath(once)}; ${firstRun(w)}; fi`
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd })
      rmSync(w.scratch, { recursive: true, force: true })
      return { v, line: foldVerdictLine(v), verifyCmd }
    }
    const [renamed, merged, clash] = await Promise.all([
      movedWhileVerified('renamed', lane => put(lane, 'renamed.txt', 'renamed\n'), w => `${userGit(w)} branch -m working renamed`),
      movedWhileVerified('merged', lane => put(lane, 'merged.txt', 'merged\n'), w => `printf 'the user\\n' > ${shPath(join(w.root, 'user.txt'))} && ${userGit(w)} add user.txt && ${userGit(w)} commit -qm 'the user commits' && ${userGit(w)} merge -q --no-edit mercury/lane/merged`),
      movedWhileVerified('clash', lane => put(lane, 'app.txt', BASE['app.txt'].replace('a\n', 'the lane\n')), w => `printf '%s\\n' 'the user' b c d e f g h > ${shPath(join(w.root, 'app.txt'))} && ${userGit(w)} commit -qam 'the user edits app.txt'`),
    ])
    const saysUnrun = (said: { v: { verification: { state: string; command?: string; exitCode?: number | null } }; line: string }): boolean => said.v.verification.state === 'unverified' && said.v.verification.exitCode === undefined && said.line.includes(`unverified: ${said.v.verification.command} did not run`) && !said.line.includes('verified by')
    check('retried: a fold whose target branch is renamed while its first candidate is verified stops with no target, and never says the verify command passed', renamed.v.status === 'set_aside' && renamed.v.reason === 'no_target' && saysUnrun(renamed), renamed.line)
    check('retried: a fold whose lane the user merged into the target while its first candidate was verified lands with nothing to merge, and says neither that first stage nor that it was verified', merged.v.status === 'landed' && merged.line.includes('(nothing to merge; ') && saysUnrun(merged), merged.line)
    check('retried: a fold blocked on a conflict the target took while its first candidate was verified never says the conflicted candidate was verified', clash.v.status === 'merge_blocked' && clash.v.reason === 'conflicts' && saysUnrun(clash), clash.line)
  },
  async diagnosed() {
    const { foldVerdictLine, foldFinishedLane } = await import(join(TREE, 'src/crew/fold/door.ts'))
    const { statSync } = await import('node:fs')
    type Asked = { worktreePath: string; paths: string[] }
    const w = world('diagnosed', BASE)
    const mtimes = (lane: string, files: string[]): string => JSON.stringify(files.map(file => statSync(join(lane, file)).mtimeMs))
    const clean = w.lane('clean')
    put(clean, 'lane.ts', 'export const a = 1\n')
    put(clean, 'second.ts', 'export const b = 2\n')
    const asked: Asked[] = []
    let seenAt = ''
    const before = mtimes(clean, ['lane.ts', 'second.ts'])
    const v = await foldLane({ worktreePath: clean, target: 'working' }, { diagnostics: async (ask: Asked) => { asked.push(ask); seenAt = mtimes(clean, ['lane.ts', 'second.ts']); return { errors: [], checked: ['lane.ts'], unchecked: ['second.ts'] } } })
    check('diagnosed: no command and a clean answer lands as diagnostics_clean, never verified', v.status === 'landed' && v.stage === 'fast_forward' && v.verification.state === 'diagnostics_clean' && v.verification.diagnostics === 0 && v.verification.checked === 1 && v.verification.unchecked === 1 && v.verification.command === undefined, JSON.stringify(v))
    check('diagnosed: the port is asked once, for the files the lane changed, while they stand as the lane left them', asked.length === 1 && JSON.stringify(asked[0]!.paths.sort()) === '["lane.ts","second.ts"]' && asked[0]!.worktreePath === clean && seenAt === before, `${JSON.stringify(asked)} ${seenAt} ${before}`)
    check('diagnosed: the verdict line says diagnostics clean and how much it covers', /diagnostics clean in 1 of 2 changed files, no fold\.verifyCmd is set/.test(foldVerdictLine(v)), foldVerdictLine(v))
    const red = w.lane('red')
    put(red, 'broken.ts', 'export const c: number = "no"\n')
    put(red, 'fine.ts', 'export const d = 4\n')
    const reportedAt = Date.now() + 5
    await new Promise(resolve => setTimeout(resolve, 20))
    const fresh = (lane: string, file: string): boolean => Math.floor(statSync(join(lane, file)).mtimeMs) <= reportedAt + 15
    const errorsOf = async (ask: Asked) => {
      const checked = ask.paths.filter(path => fresh(ask.worktreePath, path))
      return checked.length === 0 ? null : { errors: checked.filter(path => path === 'broken.ts').map(path => ({ path, line: 1, message: 'Type string is not assignable to type number' })), checked, unchecked: ask.paths.filter(path => !checked.includes(path)) }
    }
    const target = state(w.root, 'working')
    const laneBefore = { status: git(red, 'status', '--porcelain'), times: mtimes(red, ['broken.ts', 'fine.ts']), index: readFileSync(join(git(red, 'rev-parse', '--absolute-git-dir'), 'index')) }
    const r = await foldLane({ worktreePath: red, target: 'working' }, { diagnostics: errorsOf })
    check('diagnosed: no command and an error in a changed file sets the lane aside with reason diagnostics, naming the file', r.status === 'set_aside' && r.reason === 'diagnostics' && r.verification.state === 'failed' && r.verification.diagnostics === 1 && r.verification.checked === 2 && JSON.stringify(r.paths) === '["broken.ts"]' && r.laneBranch === 'mercury/lane/red', JSON.stringify(r))
    const target2 = state(w.root, 'working')
    check('diagnosed: the target did not move', target.head === target2.head && target.index.equals(target2.index) && target.files === target2.files)
    check('diagnosed: the lane is back exactly, and its files were never rewritten (same mtimes, same index bytes)', git(red, 'status', '--porcelain') === laneBefore.status && mtimes(red, ['broken.ts', 'fine.ts']) === laneBefore.times && readFileSync(join(git(red, 'rev-parse', '--absolute-git-dir'), 'index')).equals(laneBefore.index), `${git(red, 'status', '--porcelain')} | ${mtimes(red, ['broken.ts', 'fine.ts'])} vs ${laneBefore.times}`)
    const again = await foldLane({ worktreePath: red, target: 'working' }, { diagnostics: errorsOf })
    check('diagnosed: folding the same lane again does not slip past the gate', again.status === 'set_aside' && again.reason === 'diagnostics' && state(w.root, 'working').head === target.head, JSON.stringify(again))
    check('diagnosed: the set-aside line counts the errors and says what to do', /1 error from the language server in 2 of 2 changed files/.test(foldVerdictLine(again)) && /fold\.verifyCmd/.test(again.next ?? ''), foldVerdictLine(again))
    const beside = await foldLane({ worktreePath: red, target: 'working', verifyCmd: 'sh verify.sh' }, { diagnostics: errorsOf })
    check('diagnosed: with a verify command the command decides and the count rides beside it', beside.status === 'landed' && beside.verification.state === 'verified' && beside.verification.diagnostics === 1 && beside.verification.exitCode === 0 && /verified by sh verify\.sh \(exit 0, [0-9.]+s\); 1 error from the language server in 2 of 2 changed files/.test(foldVerdictLine(beside)), `${JSON.stringify(beside)} ${foldVerdictLine(beside)}`)
    const none = w.lane('none')
    put(none, 'none.ts', 'export const e = 5\n')
    const n = await foldLane({ worktreePath: none, target: 'working' }, { diagnostics: async () => null })
    check('diagnosed: nothing checked reads unverified', n.status === 'landed' && n.verification.state === 'unverified' && n.verification.diagnostics === undefined, JSON.stringify(n))
    const disjoint = w.lane('disjoint')
    const merged = w.lane('merged')
    put(disjoint, 'disjoint.ts', 'export const f = 6\n')
    put(merged, 'app.txt', 'a\nb\nc\nd\ne\nf\ng\nh\nmerged-tail\n')
    put(w.root, 'app.txt', 'TOP\na\nb\nc\nd\ne\nf\ng\nh\n')
    git(w.root, 'add', 'app.txt')
    git(w.root, 'commit', '-qm', 'target edits the top')
    const cleanAnswer = async (ask: Asked) => ({ errors: [], checked: ask.paths, unchecked: [] })
    const d = await foldLane({ worktreePath: disjoint, target: 'working' }, { diagnostics: cleanAnswer })
    check('diagnosed: a disjoint synthesis keeps the lane files byte-identical and takes the answer', d.status === 'landed' && d.stage === 'disjoint' && d.verification.state === 'diagnostics_clean', JSON.stringify(d))
    const m = await foldLane({ worktreePath: merged, target: 'working' }, { diagnostics: cleanAnswer })
    check('diagnosed: a line-merged candidate reports diagnostics as not taken', m.status === 'landed' && m.stage === 'line_merge' && m.verification.state === 'unverified' && m.verification.diagnostics === undefined && readFileSync(join(w.root, 'app.txt'), 'utf8') === 'TOP\na\nb\nc\nd\ne\nf\ng\nh\nmerged-tail\n', JSON.stringify(m))
    const helper = w.lane('agent-d1a90001')
    await (await import(join(TREE, 'src/platform/git/worktree/baseline.ts'))).writeWorktreeTarget(helper, 'working')
    put(helper, 'helper.ts', 'export const g = 7\n')
    const h = await foldFinishedLane({ agentId: 'd1a90001', worktreePath: helper, completed: true, mergeBack: true })
    check('diagnosed: a finished lane with no observed diagnostics record reads unverified through the door', h?.status === 'landed' && h.verification.state === 'unverified', JSON.stringify(h))
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async besideCommand() {
    const { foldVerdictLine } = await import(join(TREE, 'src/crew/fold/door.ts'))
    type Asked = { worktreePath: string; paths: string[] }
    const errorsIn = (bad: string, asked: Asked[] = []) => async (ask: Asked) => {
      asked.push(ask)
      return { errors: ask.paths.filter(path => path === bad).map(path => ({ path, line: 1, message: 'Type string is not assignable to type number' })), checked: ask.paths, unchecked: [] }
    }
    {
      const w = world('diag-command', BASE)
      const red = w.lane('red')
      put(red, 'broken.ts', 'export const c: number = "no"\n')
      put(red, 'planted-red', 'x\n')
      const v = await foldLane({ worktreePath: red, target: 'working', verifyCmd: 'sh verify.sh' }, { diagnostics: errorsIn('broken.ts') })
      check('diagnostics: when the verify command fails the command is the reason, and the count rides beside it', v.status === 'set_aside' && v.reason === 'verify_failed' && v.verification.state === 'failed' && v.verification.exitCode === 43 && v.verification.diagnostics === 1 && v.verification.checked === 2 && /sh verify\.sh exited 43; 1 error from the language server in 2 of 2 changed files/.test(foldVerdictLine(v)), `${JSON.stringify(v)} ${foldVerdictLine(v)}`)
      const hung = w.lane('hung')
      put(hung, 'hang', 'x\n')
      const t = await foldLane({ worktreePath: hung, target: 'working', verifyCmd: 'sh verify.sh', verifyTimeoutMs: 1200 }, { diagnostics: errorsIn('broken.ts') })
      check('diagnostics: when the verify command runs past its limit that is the reason, and the count rides beside it', t.status === 'set_aside' && t.reason === 'verify_timed_out' && t.verification.state === 'timed_out' && t.verification.diagnostics === 0 && t.verification.checked === 1 && /sh verify\.sh ran past its limit and was ended; 0 errors from the language server in 1 of 1 changed files/.test(foldVerdictLine(t)), `${JSON.stringify(t)} ${foldVerdictLine(t)}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('diag-reconciled', BASE)
      const lane = w.lane('l1')
      put(lane, 'app.txt', 'LANE\nb\nc\nd\ne\nf\ng\nh\n')
      put(w.root, 'app.txt', 'TARGET\nb\nc\nd\ne\nf\ng\nh\n')
      git(w.root, 'add', 'app.txt')
      git(w.root, 'commit', '-qm', 'target edits the top line')
      const asked: Asked[] = []
      const v = await foldLane({ worktreePath: lane, target: 'working' }, { diagnostics: errorsIn('none', asked), reconcile: async (request: { worktreePath: string }) => put(request.worktreePath, 'app.txt', 'TARGET LANE\nb\nc\nd\ne\nf\ng\nh\n') })
      check('diagnostics: a reconciled merge is not what the lane left, so the language server is not asked and the fold reads unverified', v.status === 'landed' && v.stage === 'reconciled' && asked.length === 0 && v.verification.state === 'unverified' && v.verification.diagnostics === undefined, `${JSON.stringify(v)} asked ${asked.length}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('diag-behind', BASE)
      const [head, bad, fine] = ['head', 'bad', 'fine'].map(name => w.lane(name)) as [string, string, string]
      put(head, 'head.txt', 'head\n')
      put(bad, 'broken.ts', 'export const c: number = "no"\n')
      put(fine, 'fine.ts', 'export const d = 4\n')
      const heard = async (told: { waiting: boolean }): Promise<boolean> => {
        for (let waited = 0; waited < 400 && !told.waiting; waited++) await new Promise(resolve => setTimeout(resolve, 25))
        return told.waiting
      }
      const release = join(w.scratch, 'release')
      const first = foldLane({ worktreePath: head, target: 'working', verifyCmd: gateCmd(release) })
      for (let waited = 0; waited < 400; waited++) {
        const rows = (await foldQueueRows(w.root)) as Array<{ laneId: string; step: string; state: string }>
        if (rows.some(row => row.laneId === 'head' && row.step === 'fold-verify' && row.state !== 'settled')) break
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      const [toldOne, toldTwo] = [{ waiting: false }, { waiting: false }]
      const one = foldLane({ worktreePath: bad, target: 'working' }, { diagnostics: errorsIn('broken.ts'), onWaiting: () => { toldOne.waiting = true } })
      const badWaits = await heard(toldOne)
      const two = foldLane({ worktreePath: fine, target: 'working' }, { diagnostics: errorsIn('broken.ts'), onWaiting: () => { toldTwo.waiting = true } })
      const fineWaits = await heard(toldTwo)
      writeFileSync(release, '')
      const [, v1, v2] = await Promise.all([first, one, two])
      check('diagnostics: with no verify command a lane with errors is judged alone and set aside even when another lane waits behind it, and that lane lands', badWaits && fineWaits && v1.status === 'set_aside' && v1.reason === 'diagnostics' && v2.status === 'landed' && v2.verification.state === 'diagnostics_clean' && !gitOk(w.root, 'cat-file', '-e', 'working:broken.ts') && gitOk(w.root, 'cat-file', '-e', 'working:fine.ts'), `${badWaits} ${fineWaits} ${JSON.stringify(v1)} ${JSON.stringify(v2)}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
  },
  async halted() {
    const { foldVerdictLine } = await import(join(TREE, 'src/crew/fold/door.ts'))
    const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
    const signalWhen = (aborted: () => boolean): AbortSignal => ({ get aborted() { return aborted() }, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as AbortSignal
    const until = async (root: string, laneId: string, step: string): Promise<boolean> => {
      for (let waited = 0; waited < 1500; waited++) {
        const rows = (await foldQueueRows(root)) as Array<{ laneId: string; step: string; state: string }>
        if (rows.some(row => row.laneId === laneId && row.step === step && row.state !== 'settled')) return true
        await pause(20)
      }
      return false
    }
    await Promise.all([
      (async () => {
        const w = world('halted-waiting', BASE)
        const ahead = w.lane('ahead')
        const waiting = w.lane('waiting')
        put(ahead, 'ahead.txt', 'ahead\n')
        put(waiting, 'waiting.txt', 'waiting\n')
        const release = join(w.scratch, 'release')
        const first = foldLane({ worktreePath: ahead, target: 'working', verifyCmd: gateCmd(release) })
        for (let waited = 0; waited < 400; waited++) {
          const rows = (await foldQueueRows(w.root)) as Array<{ laneId: string; step: string; state: string }>
          if (rows.some(row => row.laneId === 'ahead' && row.step === 'fold-verify' && row.state !== 'settled')) break
          await pause(20)
        }
        const stop = new AbortController()
        let told = false
        const second = foldLane({ worktreePath: waiting, target: 'working', verifyCmd: 'sh verify.sh' }, { signal: stop.signal, onWaiting: () => { told = true } })
        for (let waited = 0; waited < 400 && !told; waited++) await pause(25)
        stop.abort()
        const early = await Promise.race([second, pause(10_000).then(() => null)])
        writeFileSync(release, '')
        const [v1, v2] = await Promise.all([first, second])
        const line = foldVerdictLine(v2)
        check('halted: a fold the session stops while it waits its turn is set aside at once, moves nothing, and says the session stopped it', told && early !== null && v2.status === 'set_aside' && v2.reason === 'interrupted' && line.includes('the session stopped the fold before it landed') && v1.status === 'landed' && !gitOk(w.root, 'cat-file', '-e', 'working:waiting.txt') && gitOk(w.root, 'cat-file', '-e', 'mercury/lane/waiting:waiting.txt'), `waited its turn: ${told}; settled while the lane ahead held the queue: ${early !== null}; ${line} | ahead: ${v1.status}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const w = world('halted-verified', BASE)
        const lane = w.lane('verified')
        put(lane, 'verified.txt', 'verified\n')
        const ran = join(w.scratch, 'ran')
        const base = git(w.root, 'rev-parse', 'working')
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: `sleep 0.3 && : > ${shPath(ran)}` }, { signal: signalWhen(() => existsSync(ran)) })
        const line = foldVerdictLine(v)
        check('halted: a fold the session stops after its candidate is verified and before it publishes is set aside with nothing moved, and says so', v.status === 'set_aside' && v.reason === 'interrupted' && v.verification.state === 'verified' && line.includes('the session stopped the fold before it landed') && git(w.root, 'rev-parse', 'working') === base && gitOk(w.root, 'cat-file', '-e', 'mercury/lane/verified:verified.txt'), line)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const w = world('halted-unverified', BASE)
        const lane = w.lane('unverified')
        put(lane, 'unverified.txt', 'unverified\n')
        const base = git(w.root, 'rev-parse', 'working')
        const stop = new AbortController()
        stop.abort()
        const v = await foldLane({ worktreePath: lane, target: 'working' }, { signal: stop.signal })
        const line = foldVerdictLine(v)
        check('halted: a fold with no verify command that the session stopped before it published moves nothing and says the session stopped it', v.status === 'set_aside' && v.reason === 'interrupted' && line.includes('the session stopped the fold before it landed') && git(w.root, 'rev-parse', 'working') === base && gitOk(w.root, 'cat-file', '-e', 'mercury/lane/unverified:unverified.txt'), line)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const w = world('halted-publishing', BASE)
        const lane = w.lane('publishing')
        put(lane, 'publishing.txt', 'publishing\n')
        const base = git(w.root, 'rev-parse', 'working')
        const lock = join(w.root, '.git', 'index.lock')
        const ref = join(w.root, '.git', 'refs', 'heads', 'working')
        const publishing = (): boolean => existsSync(lock) || (existsSync(ref) && readFileSync(ref, 'utf8').trim() !== base)
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { signal: signalWhen(publishing) })
        check('halted: a stop that comes once the publish holds the target checkout lets the publish finish, and the fold lands', v.status === 'landed' && gitOk(w.root, 'cat-file', '-e', 'working:publishing.txt') && existsSync(join(w.root, 'publishing.txt')), foldVerdictLine(v))
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const w = world('halted-chained', BASE)
        const lanes = { x: w.lane('x'), a: w.lane('a'), b: w.lane('b') }
        for (const [name, lane] of Object.entries(lanes)) put(lane, `${name}.txt`, `${name}\n`)
        const release = (name: string): void => writeFileSync(join(w.scratch, `release-${name}`), '')
        const gate = `while [ ! -f ${shPath(join(w.scratch, 'release-'))}"$(basename "$(pwd)")" ]; do sleep 0.02; done`
        const first = foldLane({ worktreePath: lanes.x, target: 'working', verifyCmd: gate })
        const xVerifies = await until(w.root, 'x', 'fold-verify')
        const stop = new AbortController()
        const told = { a: false, b: false }
        const second = foldLane({ worktreePath: lanes.a, target: 'working', verifyCmd: gate }, { onWaiting: () => { told.a = true } })
        for (let waited = 0; waited < 400 && !told.a; waited++) await pause(25)
        const third = foldLane({ worktreePath: lanes.b, target: 'working', verifyCmd: gate }, { signal: stop.signal, onWaiting: () => { told.b = true } })
        for (let waited = 0; waited < 400 && !told.b; waited++) await pause(25)
        release('x')
        const aVerifies = await until(w.root, 'a', 'fold-verify')
        stop.abort()
        const early = await Promise.race([third, pause(10_000).then(() => null)])
        release('a')
        const [, va, vb] = await Promise.all([first, second, third])
        const line = foldVerdictLine(vb)
        check('halted: a fold the session stops while the lane ahead of it verifies never lands with that lane: its work stays off the target and on its lane branch, as its verdict says', xVerifies && aVerifies && told.a && told.b && early !== null && vb.status === 'set_aside' && vb.reason === 'interrupted' && va.status === 'landed' && gitOk(w.root, 'cat-file', '-e', 'working:a.txt') && !gitOk(w.root, 'cat-file', '-e', 'working:b.txt') && gitOk(w.root, 'cat-file', '-e', 'mercury/lane/b:b.txt'), `x verifying: ${xVerifies}; a verifying: ${aVerifies}; b: ${line} | a: ${va.status}; b.txt on working: ${gitOk(w.root, 'cat-file', '-e', 'working:b.txt')}; mercury/lane/b kept: ${gitOk(w.root, 'cat-file', '-e', 'mercury/lane/b:b.txt')}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const { openFoldStore } = await import(join(TREE, 'src/crew/fold/store.ts'))
        const w = world('halted-claimed', BASE)
        const lanes = { x: w.lane('x'), a: w.lane('a'), b: w.lane('b') }
        for (const [name, lane] of Object.entries(lanes)) put(lane, `${name}.txt`, `${name}\n`)
        const release = (name: string): void => writeFileSync(join(w.scratch, `release-${name}`), '')
        const gate = `while [ ! -f ${shPath(join(w.scratch, 'release-'))}"$(basename "$(pwd)")" ]; do sleep 0.02; done`
        const probe = await openFoldStore(join(w.root, '.git'))
        const claimsB = (): boolean => probe.rows().some((row: { laneId: string; record: { batch?: { links: Array<{ laneId: string }> } } }) => row.laneId === 'a' && (row.record.batch?.links ?? []).some(link => link.laneId === 'b'))
        release('b')
        const first = foldLane({ worktreePath: lanes.x, target: 'working', verifyCmd: gate })
        const xVerifies = await until(w.root, 'x', 'fold-verify')
        const stop = new AbortController()
        const told = { a: false, b: false }
        const second = foldLane({ worktreePath: lanes.a, target: 'working', verifyCmd: gate }, { onWaiting: () => { told.a = true } })
        for (let waited = 0; waited < 400 && !told.a; waited++) await pause(25)
        const third = foldLane({ worktreePath: lanes.b, target: 'working', verifyCmd: gate }, { signal: stop.signal, onWaiting: () => { told.b = true } })
        for (let waited = 0; waited < 400 && !told.b; waited++) await pause(25)
        release('a')
        release('x')
        let claimed = false
        for (let waited = 0; waited < 1500 && !claimed; waited++) {
          claimed = claimsB()
          if (!claimed) await pause(5)
        }
        stop.abort()
        const [, va, vb] = await Promise.all([first, second, third])
        probe.close()
        check('halted: a fold the session stops once the lane ahead has claimed it for its publish is told it landed with that lane, and its worktree is moved on', xVerifies && told.a && told.b && claimed && va.status === 'landed' && vb.status === 'landed' && vb.commitSha === va.commitSha && gitOk(w.root, 'cat-file', '-e', 'working:b.txt') && git(lanes.b, 'rev-parse', 'HEAD') === git(w.root, 'rev-parse', 'working'), `x verifying: ${xVerifies}; claim seen: ${claimed}; b: ${foldVerdictLine(vb)} | a: ${va.status}; b.txt on working: ${gitOk(w.root, 'cat-file', '-e', 'working:b.txt')}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const { openFoldStore } = await import(join(TREE, 'src/crew/fold/store.ts'))
        const w = world('halted-held', BASE)
        const ahead = w.lane('ahead')
        const held = w.lane('held')
        put(ahead, 'ahead.txt', 'ahead\n')
        put(held, 'held.txt', 'held\n')
        const release = join(w.scratch, 'release')
        const first = foldLane({ worktreePath: ahead, target: 'working', verifyCmd: gateCmd(release) })
        const aheadVerifies = await until(w.root, 'ahead', 'fold-verify')
        const stop = new AbortController()
        let reads = 0
        let told = false
        let ended = false
        const second = foldLane({ worktreePath: held, target: 'working', verifyCmd: gateCmd(release) }, { signal: signalWhen(() => { reads++; return stop.signal.aborted }), onWaiting: () => { told = true } })
        void second.then(() => { ended = true })
        for (let waited = 0; waited < 400 && !told; waited++) await pause(25)
        const probe = await openFoldStore(join(w.root, '.git'))
        const leader = probe.unsettled().find((row: { laneId: string }) => row.laneId === 'ahead')
        const waiter = probe.unsettled().find((row: { laneId: string }) => row.laneId === 'held')
        let readWhileClaimed = false
        let waitedWhileClaimed = false
        if (leader !== undefined && waiter !== undefined) {
          const link = { seq: waiter.seq, laneId: 'held', laneTip: waiter.record.laneTip, commit: waiter.record.laneTip, stage: 'disjoint', baseSha: waiter.record.laneTip }
          probe.journal(leader.seq, leader.step, { ...leader.record, batch: { links: [{ ...link, seq: leader.seq, laneId: 'ahead' }, link], landing: 2 } })
          const before = reads
          stop.abort()
          for (let waited = 0; waited < 1500 && reads <= before + 1; waited++) await pause(20)
          readWhileClaimed = reads > before + 1
          waitedWhileClaimed = !ended && probe.one(waiter.seq)?.state !== 'settled'
          probe.journal(leader.seq, leader.step, leader.record)
        }
        const early = await Promise.race([second, pause(15_000).then(() => null)])
        probe.close()
        writeFileSync(release, '')
        const [v1, v2] = await Promise.all([first, second])
        check('halted: a waiting fold that a leader has claimed keeps waiting when its session stops it, and sets itself aside once the claim is gone', aheadVerifies && told && readWhileClaimed && waitedWhileClaimed && early !== null && v2.status === 'set_aside' && v2.reason === 'interrupted' && v1.status === 'landed' && !gitOk(w.root, 'cat-file', '-e', 'working:held.txt'), `read while claimed: ${readWhileClaimed}; waited while claimed: ${waitedWhileClaimed}; settled once released: ${early !== null}; held: ${foldVerdictLine(v2)} | ahead: ${v1.status}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const { openFoldStore } = await import(join(TREE, 'src/crew/fold/store.ts'))
        const { observedMergeVerdict } = await import(join(TREE, 'src/crew/payloads/observed.ts'))
        const w = world('halted-settled', BASE)
        const ahead = w.lane('ahead')
        const late = w.lane('late')
        put(ahead, 'ahead.txt', 'ahead\n')
        put(late, 'late.txt', 'late\n')
        const release = join(w.scratch, 'release')
        const first = foldLane({ worktreePath: ahead, target: 'working', verifyCmd: gateCmd(release) })
        const aheadVerifies = await until(w.root, 'ahead', 'fold-verify')
        const stop = new AbortController()
        let told = false
        const second = foldLane({ worktreePath: late, target: 'working', verifyCmd: 'sh verify.sh' }, { signal: stop.signal, onWaiting: () => { told = true } })
        for (let waited = 0; waited < 400 && !told; waited++) await pause(25)
        git(w.root, 'merge', '-q', '--no-edit', 'mercury/lane/late')
        const landed = git(w.root, 'rev-parse', 'working')
        const store = await openFoldStore(join(w.root, '.git'))
        const row = store.unsettled().find((lane: { laneId: string }) => lane.laneId === 'late')
        if (row !== undefined) {
          store.settle(row.seq, observedMergeVerdict({ record: `fold-queue:${row.seq}`, laneId: 'late', status: 'landed', target: 'working', commitSha: landed, verification: { state: 'unverified' } }))
          stop.abort()
        }
        store.close()
        const v = await second
        writeFileSync(release, '')
        const ahead1 = await first
        check('halted: a waiting fold whose row the lane ahead settled as landed, stopped by its session in the same moment, is told it landed and its worktree is moved on', aheadVerifies && told && row !== undefined && v.status === 'landed' && v.commitSha === landed && git(late, 'rev-parse', 'HEAD') === landed && ahead1.status === 'landed', `${foldVerdictLine(v)} | late HEAD ${git(late, 'rev-parse', 'HEAD').slice(0, 12)} against ${landed.slice(0, 12)}; ahead: ${ahead1.status}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const top = (word: string): string => `${word}\na\nb\nc\nd\ne\nf\ng\nh\n`
        const w = world('halted-reconciled', BASE)
        const lane = w.lane('reconciled')
        put(lane, 'app.txt', top('LANE'))
        put(w.root, 'app.txt', top('TARGET'))
        git(w.root, 'add', 'app.txt')
        git(w.root, 'commit', '-qm', 'the target edits the top line')
        const base = git(w.root, 'rev-parse', 'working')
        const stop = new AbortController()
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { signal: stop.signal, reconcile: async (request: { worktreePath: string }) => { put(request.worktreePath, 'app.txt', top('TARGET LANE')); stop.abort() } })
        const held = gitOk(w.root, 'cat-file', '-e', 'mercury/lane/reconciled:app.txt') ? git(w.root, 'show', 'mercury/lane/reconciled:app.txt') : '(no lane branch)'
        check('halted: a fold the session stops as its reconciler finishes keeps the reconciled merge on its lane branch and in its worktree, and moves nothing', v.status === 'set_aside' && v.reason === 'interrupted' && held === top('TARGET LANE').trimEnd() && readFileSync(join(lane, 'app.txt'), 'utf8') === top('TARGET LANE') && git(w.root, 'rev-parse', 'working') === base, `${foldVerdictLine(v)}; mercury/lane/reconciled:app.txt ${JSON.stringify(held)}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const { laneKeptIndexOf } = await import(join(TREE, 'src/crew/fold/ownRecord.ts'))
        const w = world('halted-staging', BASE)
        const lane = w.lane('staging')
        put(lane, 'staging.txt', 'staging\n')
        const base = git(w.root, 'rev-parse', 'working')
        const kept = laneKeptIndexOf(join(git(lane, 'rev-parse', '--absolute-git-dir'), 'index'))
        const stop = new AbortController()
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { signal: stop.signal, diagnostics: async () => { stop.abort(); return null } })
        check("halted: a fold the session stops at its first stage step leaves no copy of the lane's index behind, and moves nothing", v.status === 'set_aside' && v.reason === 'interrupted' && !existsSync(kept) && existsSync(join(lane, 'staging.txt')) && git(w.root, 'rev-parse', 'working') === base, `${foldVerdictLine(v)}; ${kept} left: ${existsSync(kept)}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
    ])
  },
}

const WHERE: Record<string, string> = {
  leases: "leaseAnswer in src/crew/fold/queue.ts asks the lease door over what lands; laneLeaseDoor in src/crew/fold/leases.ts; foldFinishedLane in src/crew/fold/door.ts; foldLaneAtSettle in src/tools/crewmate/laneSettle.ts settles a lane's leases when its fold gives no verdict or throws",
  older: "climb in src/crew/fold/ladder.ts leaves out older copies per path; carriedFrom in src/crew/fold/carried.ts and leaseAnswer in src/crew/fold/queue.ts make a carrying lane wait",
  leaseTurn: "leaseAnswer and admitted in src/crew/fold/queue.ts ask the leases at the lane's turn and for each lane chained into a batch",
  handover: "handOverBy in src/crew/fold/leases.ts releases the conflicted paths for the round and takes them back; blockedRoad in src/crew/fold/queue.ts calls it in a finally",
  freed: "waitingCarries and finishLanded in src/crew/fold/queue.ts, freedBy in src/crew/fold/carried.ts name the lane a landing frees",
  fenced: "leaseAnswer and admitted in src/crew/fold/queue.ts, leaseFaults in src/crew/fold/carried.ts: every path that lands is asked, on every road",
  asked: "foldAsked and foldFinishedLane in src/crew/fold/door.ts decide whether a finished lane is folded; prepare in src/crew/fold/queue.ts answers no_target",
  reminder: "foldFinishedLane, foldVerdictLine and foldLeftWords in src/crew/fold/door.ts; noteCrewWorktreeFold and crewWorktreeResultLine in src/crew/crewmates/crewWorktreeReminder.ts",
  bounds: "foldReconcilerOf in src/crew/fold/reconcilerLaunch.ts launches the round; reconcileRound and tokensHeld in src/crew/fold/reconcile.ts bound what it may leave",
  timed: "commandVerdict in src/crew/fold/verify.ts records the exit code and the time; checkedWords in src/crew/fold/door.ts says them",
  stopped: "nextWords, briefWords, givenUp, settleLaneWorktree and causeWithin in src/crew/fold/queue.ts build what a stopped fold says from its record; verifyLink in src/crew/fold/queue.ts records that a verify command was started and unverifiedOf says so; unverifiedWords in src/crew/payloads/contracts.ts says whether it ran or finished, for checkedWords in src/crew/fold/door.ts and for the payload's own lines",
  retried: "attempt in src/crew/fold/queue.ts starts each attempt with no verification and no stage left from the attempt before it",
  diagnosed: "attempt in src/crew/fold/queue.ts asks the diagnostics port for a lane as it left it; verifyTree in src/crew/fold/verify.ts never reads diagnostics as verified",
  besideCommand: "verifyTree in src/crew/fold/verify.ts lets the command decide with the count beside it; waitingBehind in src/crew/fold/batch.ts chains nothing without a command",
  halted: "stopWhenAsked in src/crew/fold/queue.ts sets a fold aside when the session stops it before it publishes; step and attempt ask it, and nothing asks once the publish has begun. step asks after a patch that records a kept index or a kept merge. A leader claims its chain with claim in src/crew/fold/store.ts before it publishes and cuts the chain at a row that has settled; a waiting fold reads its own row first in takeTurn and settles itself only through settleUnclaimed",
}

await runRows(scenarios, WHERE)
