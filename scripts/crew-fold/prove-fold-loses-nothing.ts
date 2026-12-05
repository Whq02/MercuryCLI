#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { diedByKill } from './foldKill.ts'
import { BASE, SELF, TREE, check, childEnv, childFold, gateCmd, git, gitOk, laneRun, pool, put, shPath, state, world, runRows, type World } from './foldRows.ts'

const { foldLane, foldRecover, foldQueueRows, foldLeftIn, foldVerdictLine } = await import(join(TREE, 'src/crew/fold/door.ts'))

const scenarios: Record<string, () => Promise<void>> = {
  async laneMoves() {
    const waitStep = async (w: World, laneId: string, step?: string): Promise<void> => {
      for (let waited = 0; waited < 400; waited++) {
        const rows = (await foldQueueRows(w.root)) as Array<{ laneId: string; step: string; state: string }>
        if (rows.some(row => row.laneId === laneId && (step === undefined || (row.step === step && row.state !== 'settled')))) return
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    }
    for (const size of [1, undefined] as const) {
      const label = size === 1 ? 'own turn' : 'batched'
      const w = world('moves', BASE)
      const first = w.lane('first')
      put(first, 'first.txt', 'first\n')
      const waiting = w.lane('waiting')
      put(waiting, 'kept.txt', 'as captured\n')
      const release = join(w.scratch, 'release')
      const request = (worktreePath: string, verifyCmd = 'sh verify.sh') => ({ worktreePath, target: 'working', verifyCmd, ...(size !== undefined ? { batchSize: size } : {}) })
      const leading = foldLane(request(first, gateCmd(release)))
      await waitStep(w, 'first', 'fold-verify')
      const second = w.lane('second')
      put(second, 'second.txt', 'second\n')
      const between = size === 1 ? null : foldLane(request(second))
      if (size !== 1) await waitStep(w, 'second')
      let edited = false
      const following = foldLane(request(waiting), {
        onWaiting: () => {
          if (edited) return
          edited = true
          put(waiting, 'kept.txt', 'as captured\nedited while it waited\n')
          put(waiting, 'late.txt', 'made while it waited\n')
          writeFileSync(release, '')
        },
      })
      const [lead, v, mid] = await Promise.all([leading, following, between])
      if (mid !== null) check(`laneMoves ${label}: (setup) the lane ahead landed and took the waiting lane into its batch`, mid.status === 'landed' && v.commitSha === mid.commitSha, `${JSON.stringify(mid)} ${JSON.stringify(v)}`)
      const onDisk = (): boolean => readFileSync(join(waiting, 'kept.txt'), 'utf8') === 'as captured\nedited while it waited\n' && readFileSync(join(waiting, 'late.txt'), 'utf8') === 'made while it waited\n'
      const onTarget = (rel: string): string => (gitOk(w.root, 'cat-file', '-e', `working:${rel}`) ? git(w.root, 'show', `working:${rel}`) : '(absent)')
      check(`laneMoves ${label}: (setup) the lane was edited while it waited and the leader landed`, edited && lead.status === 'landed', JSON.stringify(lead))
      if (size === 1) {
        check(`laneMoves ${label}: the lane is captured again and lands with the later edit`, v.status === 'landed' && onTarget('kept.txt') === 'as captured\nedited while it waited' && onTarget('late.txt') === 'made while it waited', `${JSON.stringify(v)} ${onTarget('kept.txt')} ${onTarget('late.txt')}`)
        check(`laneMoves ${label}: the lane's worktree is clean on its branch at the landed commit`, git(waiting, 'status', '--porcelain') === '' && git(waiting, 'rev-parse', 'HEAD') === v.commitSha, git(waiting, 'status', '--porcelain'))
      } else {
        const left = typeof foldLeftIn === 'function' ? await foldLeftIn(waiting, v) : null
        check(`laneMoves ${label}: what was captured landed, the worktree is left as it stands, and what it holds beyond the fold is named`, v.status === 'landed' && onTarget('kept.txt') === 'as captured' && onTarget('late.txt') === '(absent)' && onDisk() && JSON.stringify(left?.files) === '["kept.txt","late.txt"]' && left?.commits === 0, `${JSON.stringify(v)} ${onTarget('kept.txt')} ${onTarget('late.txt')} left ${JSON.stringify(left)}`)
        check(`laneMoves ${label}: the later edit is still in the lane's worktree, byte for byte`, onDisk() && git(waiting, 'symbolic-ref', '--short', 'HEAD') === 'worktree-waiting', git(waiting, 'status', '--porcelain'))
      }
      check(`laneMoves ${label}: no capture index is left behind`, !existsSync(`${join(git(waiting, 'rev-parse', '--absolute-git-dir'), 'index')}.mercury-fold-capture`) && !existsSync(`${join(git(first, 'rev-parse', '--absolute-git-dir'), 'index')}.mercury-fold-capture`))
      rmSync(w.scratch, { recursive: true, force: true })
    }
    const w = world('moves-commit', BASE)
    const first = w.lane('first')
    put(first, 'first.txt', 'first\n')
    const waiting = w.lane('waiting')
    put(waiting, 'kept.txt', 'as captured\n')
    const release = join(w.scratch, 'release')
    const leading = foldLane({ worktreePath: first, target: 'working', verifyCmd: gateCmd(release), batchSize: 1 })
    await waitStep(w, 'first', 'fold-verify')
    let committed = ''
    const following = foldLane({ worktreePath: waiting, target: 'working', verifyCmd: 'sh verify.sh', batchSize: 1 }, {
      onWaiting: () => {
        if (committed !== '') return
        git(waiting, 'add', 'kept.txt')
        git(waiting, 'commit', '-qm', 'committed while it waited')
        committed = git(waiting, 'rev-parse', 'HEAD')
        writeFileSync(release, '')
      },
    })
    const [, v] = await Promise.all([leading, following])
    check('laneMoves commit: a commit made while the lane waited is an ancestor of what landed', committed !== '' && v.status === 'landed' && gitOk(w.root, 'merge-base', '--is-ancestor', committed, 'working'), `${committed} ${JSON.stringify(v)}`)
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async strays() {
    const MARKED = `#!/bin/sh\n: > ../../../../verify-started\nif [ -f slow ]; then while [ ! -f ../../../../release ]; do sleep 0.02; done; fi\nif [ -f junk ]; then echo made > by-verify.txt; fi\nif [ -f planted-red ]; then echo "verify: planted-red"; exit 43; fi\nexit 0\n`
    const REF = (name: string): string => `refs/mercury-fold/verify/${name}`
    for (const outcome of ['landed', 'set_aside'] as const) {
      const w = world('strays', { ...BASE, 'verify.sh': MARKED })
      const lane = w.lane('l1')
      put(lane, 'kept.txt', 'as captured\n')
      put(lane, 'slow', 'x\n')
      if (outcome === 'set_aside') put(lane, 'planted-red', 'x\n')
      const before = git(lane, 'status', '--porcelain')
      const folding = foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
      for (let waited = 0; waited < 200 && !existsSync(join(w.scratch, 'verify-started')); waited++) await new Promise(resolve => setTimeout(resolve, 25))
      put(lane, 'kept.txt', 'as captured\nedited during verify\n')
      put(lane, 'during.txt', 'made during verify\n')
      writeFileSync(join(w.scratch, 'release'), '')
      const v = await folding
      const shown = (rel: string): string => (gitOk(w.root, 'cat-file', '-e', `${REF('l1')}:${rel}`) ? git(w.root, 'show', `${REF('l1')}:${rel}`) : '(absent)')
      check(`strays ${outcome}: (setup) the fold ended ${outcome} and the edits were made while verify ran`, v.status === outcome && existsSync(join(w.scratch, 'verify-started')), JSON.stringify(v))
      check(`strays ${outcome}: what changed in the worktree during verification is kept at a ref the verdict names`, shown('kept.txt') === 'as captured\nedited during verify' && shown('during.txt') === 'made during verify' && (v.next ?? '').includes(REF('l1')) && /2 files changed in the lane's worktree while it was verified/.test(v.next ?? ''), `${shown('kept.txt')} | ${shown('during.txt')} | ${v.next}`)
      check(`strays ${outcome}: nothing made during verification reached the target`, !gitOk(w.root, 'cat-file', '-e', 'working:during.txt') && (outcome === 'set_aside' ? !gitOk(w.root, 'cat-file', '-e', 'working:kept.txt') : git(w.root, 'show', 'working:kept.txt') === 'as captured'), git(w.root, 'ls-tree', '-r', '--name-only', 'working'))
      check(`strays ${outcome}: what was made during verification is not left in the lane`, !existsSync(join(lane, 'during.txt')), git(lane, 'status', '--porcelain'))
      if (outcome === 'set_aside') check('strays set_aside: the lane is back as it was captured', git(lane, 'status', '--porcelain') === before && readFileSync(join(lane, 'kept.txt'), 'utf8') === 'as captured\n', `${git(lane, 'status', '--porcelain')} vs ${before}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    const w = world('strays-quiet', { ...BASE, 'verify.sh': MARKED })
    const quiet = w.lane('quiet')
    put(quiet, 'quiet.txt', 'quiet\n')
    const q = await foldLane({ worktreePath: quiet, target: 'working', verifyCmd: 'sh verify.sh' })
    check('strays: a fold nothing touched keeps no ref and says nothing of one', q.status === 'landed' && q.next === undefined && !gitOk(w.root, 'rev-parse', '--verify', '--quiet', REF('quiet')), `${JSON.stringify(q)}`)
    const junky = w.lane('junky')
    put(junky, 'junky.txt', 'junky\n')
    put(junky, 'junk', 'x\n')
    const j = await foldLane({ worktreePath: junky, target: 'working', verifyCmd: 'sh verify.sh' })
    check('strays: a file the verify command itself leaves is kept and counted, and does not land', j.status === 'landed' && /1 file changed in the lane's worktree while it was verified/.test(j.next ?? '') && git(w.root, 'show', `${REF('junky')}:by-verify.txt`) === 'made' && !gitOk(w.root, 'cat-file', '-e', 'working:by-verify.txt'), JSON.stringify(j))
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async verifyLeft() {
    const SCRIPT = `#!/bin/sh\nif [ -f junk ]; then echo made > by-verify.txt; fi\nif [ -f stage-it ]; then echo staged > staged.txt; git add staged.txt; fi\nif [ -f commit-it ]; then echo c > committed.txt; git add committed.txt; git -c user.name=v -c user.email=v@e.invalid commit -qm 'by verify'; git rev-parse HEAD > ../../../../verify-commit; fi\nif [ -f planted-red ]; then echo "verify: planted-red"; exit 43; fi\nexit 0\n`
    const REF = 'refs/mercury-fold/verify/l1'
    {
      const w = world('untracked', { ...BASE, 'verify.sh': SCRIPT })
      const lane = w.lane('l1')
      put(lane, 'real.txt', 'real\n')
      put(lane, 'junk', 'x\n')
      put(lane, 'planted-red', 'x\n')
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
      check('a file the verify run left is kept at the ref and gone from the lane it was set aside in', v.status === 'set_aside' && !existsSync(join(lane, 'by-verify.txt')) && gitOk(w.root, 'cat-file', '-e', `${REF}:by-verify.txt`) && (v.next ?? '').includes(REF), `${JSON.stringify(v)} file there: ${existsSync(join(lane, 'by-verify.txt'))}`)
      rmSync(join(lane, 'planted-red'))
      rmSync(join(lane, 'junk'))
      const again = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
      check('the next fold of that lane does not land what the verify run left', again.status === 'landed' && gitOk(w.root, 'cat-file', '-e', 'working:real.txt') && !gitOk(w.root, 'cat-file', '-e', 'working:by-verify.txt'), JSON.stringify(again))
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('staged', { ...BASE, 'verify.sh': SCRIPT })
      const lane = w.lane('l1')
      put(lane, 'real.txt', 'real\n')
      put(lane, 'stage-it', 'x\n')
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
      check('a file the verify run staged is kept at the ref and does not land', v.status === 'landed' && gitOk(w.root, 'cat-file', '-e', `${REF}:staged.txt`) && !gitOk(w.root, 'cat-file', '-e', 'working:staged.txt') && /1 file changed in the lane's worktree while it was verified/.test(v.next ?? ''), JSON.stringify(v))
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('committed', { ...BASE, 'verify.sh': SCRIPT })
      const lane = w.lane('l1')
      put(lane, 'real.txt', 'real\n')
      put(lane, 'commit-it', 'x\n')
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
      const made = existsSync(join(w.scratch, 'verify-commit')) ? readFileSync(join(w.scratch, 'verify-commit'), 'utf8').trim() : '(none)'
      check('a commit the verify run made stays reachable from the ref and does not land', v.status === 'landed' && gitOk(w.root, 'merge-base', '--is-ancestor', made, REF) && !gitOk(w.root, 'cat-file', '-e', 'working:committed.txt') && (v.next ?? '').includes(REF), `${JSON.stringify(v)} made ${made}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
  },
  async wordsFit() {
    const LONG = `agent-${'x'.repeat(20)}`
    const SCRIPT = `#!/bin/sh\nif [ -f junk ]; then echo made > by-verify.txt; fi\nif [ -f planted-red ]; then echo "verify: planted-red"; exit 43; fi\nexit 0\n`
    {
      const w = world('fit-red', { ...BASE, 'verify.sh': SCRIPT })
      const lane = w.lane(LONG)
      put(lane, 'real.txt', 'real\n')
      put(lane, 'junk', 'x\n')
      put(lane, 'planted-red', 'x\n')
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
      const next = v.next ?? ''
      check('a set-aside lane with long paths still names the ref its changed file was kept at, what to do, and where the output is', v.status === 'set_aside' && v.reason === 'verify_failed' && next.length <= 300 && next.includes(`kept at refs/mercury-fold/verify/${LONG}.`) && next.includes('then fold again') && next.includes(`mercury-fold/verify/${LONG}.log`) && git(w.root, 'show', `refs/mercury-fold/verify/${LONG}:by-verify.txt`) === 'made', `${next.length}: ${next}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('fit-round', BASE)
      const lane = w.lane(LONG)
      put(lane, 'app.txt', 'LANE\nb\nc\nd\ne\nf\ng\nh\n')
      put(w.root, 'app.txt', 'TARGET\nb\nc\nd\ne\nf\ng\nh\n')
      git(w.root, 'add', 'app.txt')
      git(w.root, 'commit', '-qm', 'target edits the top line')
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { reconcile: async (request: { worktreePath: string }) => { put(request.worktreePath, 'rogue.txt', 'rogue\n'); throw new Error(`the helper could not go on: ${'no seat was free, '.repeat(14)}`) } })
      const next = v.next ?? ''
      check('a blocked lane with long paths still names the ref its reconciler\'s attempt was kept at, and the whole way out', v.status === 'merge_blocked' && v.reason === 'reconcile_failed' && next.length <= 300 && next.includes(`kept at refs/mercury-fold/reconcile/${LONG}.`) && next.includes('ExitWorktree action:"merge"') && git(w.root, 'show', `refs/mercury-fold/reconcile/${LONG}:rogue.txt`) === 'rogue', `${next.length}: ${next}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('fit-overlap', { ...BASE, 'verify.sh': SCRIPT })
      const lane = w.lane(LONG)
      put(lane, 'other.txt', 'other\nby the lane\n')
      put(lane, 'junk', 'x\n')
      put(w.root, 'other.txt', 'other\nuncommitted in the target\n')
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
      const next = v.next ?? ''
      check('a lane refused for work in the target, with long paths, still names the ref its changed file was kept at and what to do', v.status === 'set_aside' && v.reason === 'target_overlap' && next.length <= 300 && next.includes(`kept at refs/mercury-fold/verify/${LONG}.`) && next.includes('commit or set that work aside, then fold again') && readFileSync(join(w.root, 'other.txt'), 'utf8') === 'other\nuncommitted in the target\n', `${next.length}: ${next}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
  },
  async placed() {
    const baseline = await import(join(TREE, 'src/platform/git/worktree/baseline.ts'))
    const spawned = async (w: World, name: string): Promise<string> => {
      const lane = w.lane(name)
      await baseline.writeWorktreeBaseline(lane, git(lane, 'rev-parse', 'HEAD'))
      put(lane, 'placed.txt', 'the user had this uncommitted when the lane was cut\n')
      put(lane, 'other.txt', 'other\nplaced uncommitted edit\n')
      await baseline.writeWorktreeSpawnTree(lane, { prepared: false, placed: ['placed.txt', 'other.txt'] })
      return lane
    }
    const onTarget = (w: World, rel: string): string => (gitOk(w.root, 'cat-file', '-e', `working:${rel}`) ? git(w.root, 'show', `working:${rel}`) : '(absent)')
    {
      const w = world('placed-ff', BASE)
      const lane = await spawned(w, 'l1')
      put(lane, 'helper.txt', 'helper\n')
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
      check('placed: what was placed in the lane at its cut and never touched does not land', v.status === 'landed' && onTarget(w, 'helper.txt') === 'helper' && onTarget(w, 'placed.txt') === '(absent)' && onTarget(w, 'other.txt') === 'other', `${JSON.stringify(v)} ${onTarget(w, 'placed.txt')} ${onTarget(w, 'other.txt')}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('placed-red', BASE)
      const lane = await spawned(w, 'l1')
      put(lane, 'helper.txt', 'helper\n')
      put(lane, 'planted-red', 'x\n')
      const before = { status: git(lane, 'status', '--porcelain'), other: readFileSync(join(lane, 'other.txt'), 'utf8'), placed: readFileSync(join(lane, 'placed.txt'), 'utf8') }
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
      check('placed: a set-aside lane gets its placed files back as they were', v.status === 'set_aside' && git(lane, 'status', '--porcelain') === before.status && readFileSync(join(lane, 'other.txt'), 'utf8') === before.other && readFileSync(join(lane, 'placed.txt'), 'utf8') === before.placed && v.next?.includes('kept at') !== true, `${JSON.stringify(v)} ${git(lane, 'status', '--porcelain')}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('placed-reconciled', BASE)
      const lane = await spawned(w, 'l1')
      put(lane, 'app.txt', 'LANE\na\nb\nc\nd\ne\nf\ng\nh\n')
      put(w.root, 'app.txt', 'TARGET\na\nb\nc\nd\ne\nf\ng\nh\n')
      git(w.root, 'add', 'app.txt')
      git(w.root, 'commit', '-qm', 'target edits top')
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { reconcile: async (request: { worktreePath: string }) => put(request.worktreePath, 'app.txt', 'TARGET LANE\na\nb\nc\nd\ne\nf\ng\nh\n') })
      check('placed: a reconciled merge does not carry what was placed and never touched either', v.status === 'landed' && v.stage === 'reconciled' && onTarget(w, 'app.txt') === 'TARGET LANE\na\nb\nc\nd\ne\nf\ng\nh' && onTarget(w, 'placed.txt') === '(absent)' && onTarget(w, 'other.txt') === 'other', `${JSON.stringify(v)} placed: ${onTarget(w, 'placed.txt')} other: ${onTarget(w, 'other.txt')}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
  },
  async spawned() {
    const baseline = await import(join(TREE, 'src/platform/git/worktree/baseline.ts'))
    const { symlinkSync } = await import('node:fs')
    const onTarget = (w: World, rel: string): boolean => gitOk(w.root, 'cat-file', '-e', `working:${rel}`)
    {
      const w = world('link', BASE)
      const lane = w.lane('l1')
      await baseline.writeWorktreeBaseline(lane, git(lane, 'rev-parse', 'HEAD'))
      mkdirSync(join(w.scratch, 'shared-data'))
      symlinkSync(join(w.scratch, 'shared-data'), join(lane, 'linked'), 'junction')
      await baseline.writeWorktreeSpawnTree(lane, { prepared: false, placed: ['linked'] })
      put(lane, 'helper.txt', 'helper\n')
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
      check('a link placed in the lane at its cut that git does not ignore does not land', v.status === 'landed' && onTarget(w, 'helper.txt') && !onTarget(w, 'linked') && existsSync(join(lane, 'linked')), `${JSON.stringify(v)} linked on target: ${onTarget(w, 'linked')}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('beside', BASE)
      const lane = w.lane('l1')
      await baseline.writeWorktreeBaseline(lane, git(lane, 'rev-parse', 'HEAD'))
      put(lane, 'placed.txt', 'placed at the cut\n')
      await baseline.writeWorktreeSpawnTree(lane, { prepared: false, placed: ['placed.txt'] })
      put(lane, 'placed-later.txt', 'placed behind the launch\n')
      await baseline.writeWorktreeSpawnTree(lane, { prepared: false, placed: ['placed-later.txt'] }, true)
      put(lane, 'helper.txt', 'helper\n')
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' })
      check('what is placed behind the launch is added to what was recorded at the cut, and neither lands', v.status === 'landed' && onTarget(w, 'helper.txt') && !onTarget(w, 'placed.txt') && !onTarget(w, 'placed-later.txt'), `${JSON.stringify(v)} placed: ${onTarget(w, 'placed.txt')} later: ${onTarget(w, 'placed-later.txt')}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
  },
  async launch() {
    const launched = laneRun
    await Promise.all([
      (async () => {
        const w = world('launch-auto', BASE)
        put(w.root, 'local-data/big.bin', 'not ignored, not tracked\n')
        const { said, out } = await launched(w, { fold: { auto: true }, workspace: { worktree: { symlinkDirectories: ['local-data'] } } }, { mode: 'crew', slug: 'agent-aaaa1111' })
        check('launch: a folder the launch links into a lane, which git does not ignore, is recorded as placed', said !== null && said.placed.some(path => path === 'local-data' || path.startsWith('local-data/')), `${JSON.stringify(said)} ${out}`)
        check('launch: with fold.auto set, a finished lane with no merge_back word folds onto the branch it was cut from, without the link', said?.verdict?.status === 'landed' && gitOk(w.root, 'cat-file', '-e', 'working:made.txt') && !gitOk(w.root, 'cat-file', '-e', 'working:local-data') && readFileSync(join(w.root, 'local-data/big.bin'), 'utf8') === 'not ignored, not tracked\n', `${JSON.stringify(said)} ${out}`)
        check('launch: the lane\'s result line reads the fold', (said?.line ?? '').startsWith('Fold landed'), said?.line ?? out)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const w = world('launch-plain', BASE)
        const { said, out } = await launched(w, {}, { mode: 'crew', slug: 'agent-bbbb2222' })
        check('launch: with fold.auto unset and no merge_back word, a finished lane is not folded and its worktree is kept', said !== null && said.verdict === null && !gitOk(w.root, 'cat-file', '-e', 'working:made.txt') && existsSync(join(said.path, 'made.txt')) && (said.line ?? '').startsWith('Worktree kept'), `${JSON.stringify(said)} ${out}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const w = world('launch-trust', BASE)
        const { said, out } = await launched(w, { workspace: { worktree: { prepare: 'echo made > made-by-prepare.txt' } } }, { mode: 'session', slug: 'held' })
        check('launch: what a prepare command held for trust makes is recorded as placed once it has run', said !== null && existsSync(join(said.path, 'made-by-prepare.txt')) && said.placed.includes('made-by-prepare.txt'), `${JSON.stringify(said)} ${out}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
    ])
  },
  async left() {
    const door = await import(join(TREE, 'src/crew/fold/door.ts'))
    const heard = async (told: { waiting: boolean }): Promise<boolean> => {
      for (let waited = 0; waited < 400 && !told.waiting; waited++) await new Promise(resolve => setTimeout(resolve, 25))
      return told.waiting
    }
    const behindALeader = async (label: string): Promise<{ w: World; follower: string; release: string; first: Promise<unknown>; one: Promise<{ status: string }>; two: Promise<{ status: string; commitSha?: string; laneTip?: string; next?: string }>; waiting: boolean }> => {
      const w = world(label, BASE)
      const head = w.lane('head')
      put(head, 'head.txt', 'head\n')
      const leader = w.lane('leader')
      put(leader, 'lead.txt', 'leader\n')
      const follower = w.lane('follower')
      put(follower, 'e1.txt', 'e1\n')
      const release = join(w.scratch, 'release')
      const first = foldLane({ worktreePath: head, target: 'working', verifyCmd: gateCmd(release) })
      for (let waited = 0; waited < 400; waited++) {
        const rows = (await foldQueueRows(w.root)) as Array<{ laneId: string; step: string; state: string }>
        if (rows.some(row => row.laneId === 'head' && row.step === 'fold-verify' && row.state !== 'settled')) break
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      const [toldOne, toldTwo] = [{ waiting: false }, { waiting: false }]
      const one = foldLane({ worktreePath: leader, target: 'working', verifyCmd: 'sh verify.sh' }, { onWaiting: () => { toldOne.waiting = true } })
      const leaderWaits = await heard(toldOne)
      const two = foldLane({ worktreePath: follower, target: 'working', verifyCmd: 'sh verify.sh' }, { onWaiting: () => { toldTwo.waiting = true } })
      return { w, follower, release, first, one, two, waiting: leaderWaits && (await heard(toldTwo)) }
    }
    {
      const { w, follower, release, first, one, two, waiting } = await behindALeader('changed-after-capture')
      put(follower, 'extra.txt', 'made after the capture\n')
      writeFileSync(release, '')
      const [, v1, v2] = await Promise.all([first, one, two])
      const left = typeof door.foldLeftIn === 'function' ? await door.foldLeftIn(follower, v2) : null
      check('a worktree that changed after its capture is reported with what it holds beyond the fold', waiting && v1.status === 'landed' && v2.status === 'landed' && left !== null && JSON.stringify(left.files) === '["extra.txt"]' && left.commits === 0 && existsSync(join(follower, 'extra.txt')) && !gitOk(w.root, 'cat-file', '-e', 'working:extra.txt') && gitOk(w.root, 'cat-file', '-e', 'working:e1.txt'), `${JSON.stringify(v2)} left ${JSON.stringify(left)}`)
      const clean = typeof door.foldLeftIn === 'function' ? await door.foldLeftIn(w.root.replace(/repo$/, 'repo/.mercury/worktrees/leader'), v1) : null
      check('a worktree that holds what was folded and no more is reported empty', clean !== null && clean.files.length === 0 && clean.commits === 0, JSON.stringify(clean))
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const { spawn } = await import('node:child_process')
      const { Database } = await import('bun:sqlite')
      const child = (worktreePath: string, request: Record<string, unknown> = {}): Promise<{ stdout: string }> =>
        new Promise(resolve => {
          const run = spawn(process.execPath, [SELF, '--child', JSON.stringify({ worktreePath, verifyCmd: 'sh verify.sh', target: 'working', ...request })], { env: childEnv(), stdio: ['ignore', 'pipe', 'inherit'] })
          let stdout = ''
          run.stdout.on('data', chunk => { stdout += String(chunk) })
          run.on('close', () => resolve({ stdout }))
        })
      const said = (run: { stdout: string }): { status: string } => (run.stdout.includes('VERDICT ') ? JSON.parse(run.stdout.slice(run.stdout.indexOf('VERDICT ') + 8)) : { status: `no verdict: ${run.stdout.slice(-200)}` })
      const pause = new Int32Array(new SharedArrayBuffer(4))
      const blockedUntil = (probe: () => boolean, limitMs: number): boolean => {
        for (let waited = 0; waited < limitMs; waited += 20) {
          if (probe()) return true
          Atomics.wait(pause, 0, 0, 20)
        }
        return probe()
      }
      const w = world('left-1', BASE)
      const [headLane, leaderLane, follower, slowLane] = ['head', 'leader', 'follower', 'x'].map(name => w.lane(name)) as [string, string, string, string]
      put(headLane, 'head.txt', 'head\n')
      put(leaderLane, 'lead.txt', 'leader\n')
      put(follower, 'e1.txt', 'e1\n')
      put(slowLane, 'x.txt', 'x\n')
      const rowOf = async (laneId: string) => ((await foldQueueRows(w.root)) as Array<{ laneId: string; step: string; state: string }>).find(row => row.laneId === laneId)
      const seen = async (laneId: string, step?: string): Promise<boolean> => {
        for (let waited = 0; waited < 800; waited++) {
          const row = await rowOf(laneId)
          if (row !== undefined && (step === undefined || row.step === step)) return true
          await new Promise(resolve => setTimeout(resolve, 25))
        }
        return false
      }
      const releaseHead = join(w.scratch, 'release-head')
      const releaseX = join(w.scratch, 'release-x')
      const head = child(headLane, { verifyCmd: gateCmd(releaseHead) })
      const headVerifies = await seen('head', 'fold-verify')
      const one = child(leaderLane)
      const leaderQueued = await seen('leader')
      const told = { waiting: false }
      const two = foldLane({ worktreePath: follower, target: 'working', verifyCmd: 'sh verify.sh' }, { onWaiting: () => { told.waiting = true } })
      const followerWaits = await heard(told)
      const four = child(slowLane, { verifyCmd: gateCmd(releaseX) })
      const ordered = (await seen('x')) && (await rowOf('head'))?.state !== 'settled'
      writeFileSync(releaseHead, '')
      const queue = new Database(join(w.root, '.git', 'mercury-fold', 'queue.sqlite'), { readonly: true })
      const settled = blockedUntil(() => (queue.query("SELECT state FROM lanes WHERE lane = 'follower'").get() as { state: string } | null)?.state === 'settled', 30_000)
      queue.close()
      put(follower, 'e2.txt', 'e2\n')
      const three = child(follower)
      const captured = blockedUntil(() => gitOk(w.root, 'cat-file', '-e', 'mercury/lane/follower:e2.txt'), 20_000)
      writeFileSync(releaseX, '')
      const [, r1, v2, , r3] = await Promise.all([head, one, two, four, three])
      const [v1, v3] = [said(r1), said(r3)]
      check('a second fold of a worktree, captured before the first fold of it wakes to find a leader landed it, loses nothing made in between', headVerifies && leaderQueued && followerWaits && ordered && settled && captured && v1.status === 'landed' && v2.status === 'landed' && v3.status === 'landed' && gitOk(w.root, 'cat-file', '-e', 'working:e1.txt') && gitOk(w.root, 'cat-file', '-e', 'working:e2.txt'), `${headVerifies} ${leaderQueued} ${followerWaits} ${ordered} ${settled} ${captured} v1 ${v1.status} v2 ${v2.status} v3 ${JSON.stringify(v3).slice(0, 420)} e2 on working: ${gitOk(w.root, 'cat-file', '-e', 'working:e2.txt')} e2 in the lane: ${existsSync(join(follower, 'e2.txt'))}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
  },
  async rounds() {
    const top = (word: string): string => `${word}\na\nb\nc\nd\ne\nf\ng\nh\n`
    {
      const w = world('deleted', { ...BASE, 'doc.txt': 'doc\n' })
      const lane = w.lane('l1')
      put(lane, 'doc.txt', 'doc\nby the lane\n')
      git(lane, 'commit', '-qam', 'l1: a line in doc')
      git(w.root, 'rm', '-q', 'doc.txt')
      git(w.root, 'commit', '-qm', 'the target deletes doc')
      const asked: string[][] = []
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { reconcile: async (request: { paths: string[] }) => { asked.push(request.paths) } })
      check('a conflict with no text region to settle is not handed to a reconciler and does not land', v.status === 'merge_blocked' && v.reason === 'conflicts' && asked.length === 0 && JSON.stringify(v.paths) === '["doc.txt"]' && !gitOk(w.root, 'cat-file', '-e', 'working:doc.txt'), `${JSON.stringify(v)} asked ${JSON.stringify(asked)}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('rogue', BASE)
      const lane = w.lane('l1')
      put(lane, 'app.txt', top('LANE'))
      put(w.root, 'app.txt', top('TARGET'))
      git(w.root, 'add', 'app.txt')
      git(w.root, 'commit', '-qm', 'target edits the top line')
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { reconcile: async (request: { worktreePath: string }) => { put(request.worktreePath, 'app.txt', top('TARGET LANE')); put(request.worktreePath, 'rogue.txt', 'rogue\n') } })
      const unmerged = git(lane, 'diff', '--name-only', '--diff-filter=U')
      check('a refused round leaves none of the files it made in the lane, keeps its attempt at a ref, and the conflict is live again', v.status === 'merge_blocked' && v.reason === 'reconcile_failed' && !existsSync(join(lane, 'rogue.txt')) && gitOk(w.root, 'cat-file', '-e', 'refs/mercury-fold/reconcile/l1:rogue.txt') && unmerged === 'app.txt', `${JSON.stringify(v)} rogue there: ${existsSync(join(lane, 'rogue.txt'))} unmerged: ${unmerged}`)
      check('the words of a refused round end with the way out, whole', /ExitWorktree action:"merge"\.?$/.test((v.next ?? '').trim()) || /ExitWorktree action:"merge"/.test((v.next ?? '').slice(0, 260)), v.next ?? '')
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('rounds-3', BASE)
      const lane = w.lane('l1')
      put(lane, 'app.txt', top('LANE'))
      put(w.root, 'app.txt', top('TARGET'))
      git(w.root, 'add', 'app.txt')
      git(w.root, 'commit', '-qm', 'target edits the top line')
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { reconcile: async () => { throw new Error(`the helper could not start: ${'no seat was free, '.repeat(14)}`) } })
      check('a refused round whose reason is long still gives the whole way out', v.status === 'merge_blocked' && v.reason === 'reconcile_failed' && (v.next ?? '').includes('ExitWorktree action:"merge"'), v.next ?? '')
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const w = world('died', BASE)
      const lane = w.lane('l1')
      put(lane, 'app.txt', top('LANE'))
      put(w.root, 'app.txt', top('TARGET'))
      git(w.root, 'add', 'app.txt')
      git(w.root, 'commit', '-qm', 'target edits the top line')
      const run = await childFold(lane, { FOLD_ROWS_RECONCILE_DIES: '1' })
      const recovered = await foldRecover(w.root)
      const unmerged = git(lane, 'diff', '--name-only', '--diff-filter=U')
      check('a reconciler that died leaves the lane with the conflict laid out afresh and none of its half work', diedByKill(run) && recovered.length === 1 && recovered[0].status === 'merge_blocked' && readFileSync(join(lane, 'other.txt'), 'utf8') === 'other\n' && !existsSync(join(lane, 'rogue2.txt')) && unmerged === 'app.txt' && gitOk(w.root, 'cat-file', '-e', 'refs/mercury-fold/reconcile/l1:rogue2.txt'), `signal ${run.signal} ${JSON.stringify(recovered)} other: ${JSON.stringify(readFileSync(join(lane, 'other.txt'), 'utf8'))} rogue2 there: ${existsSync(join(lane, 'rogue2.txt'))} unmerged: ${unmerged}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    {
      const MOD = (body: string): string => `export function alpha(): number {\n  return ${body}\n}\n\nexport function beta(): number {\n  return 2\n}\n`
      const w = world('rounds-5', { ...BASE, 'mod.ts': MOD('1') })
      const lane = w.lane('l1')
      put(lane, 'mod.ts', MOD('10'))
      put(w.root, 'mod.ts', MOD('100'))
      git(w.root, 'add', 'mod.ts')
      git(w.root, 'commit', '-qm', 'target changes alpha')
      const seen: Array<Record<string, unknown>> = []
      const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: 'sh verify.sh' }, { reconcile: async (request: Record<string, unknown> & { worktreePath: string }) => { seen.push(request); put(request.worktreePath, 'mod.ts', MOD('110')) } })
      const conflicts = (seen[0]?.conflicts ?? []) as Array<{ path: string; regions: unknown[]; lane?: string[]; target?: string[] }>
      check('the reconciler is handed each conflict\'s regions and what each side changed in that file', v.status === 'landed' && conflicts.length === 1 && conflicts[0]!.path === 'mod.ts' && conflicts[0]!.regions.length === 1 && JSON.stringify(conflicts[0]!.lane ?? []).includes('alpha') && JSON.stringify(conflicts[0]!.target ?? []).includes('alpha') && !JSON.stringify(conflicts[0]!.lane ?? []).includes('beta'), `${JSON.stringify(v).slice(0, 300)} conflicts: ${JSON.stringify(conflicts)}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
  },
  async groups() {
    await Promise.all([
      (async () => {
        const w = world('exit', BASE)
        const lane = w.lane('l1')
        put(lane, 'new.txt', 'new\n')
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: '( (sleep 0.3; echo leaked > leaked.txt) & ) ; exit 0' })
        await new Promise(resolve => setTimeout(resolve, 700))
        check('what a verify command left running is ended when the command exits', v.status === 'landed' && !existsSync(join(lane, 'leaked.txt')), `${JSON.stringify(v).slice(0, 300)} leaked: ${existsSync(join(lane, 'leaked.txt'))}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const w = world('timeout', BASE)
        const lane = w.lane('l1')
        put(lane, 'new.txt', 'new\n')
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: '( (sleep 1.2; echo late > late.txt) & ) ; sleep 600', verifyTimeoutMs: 600 })
        await new Promise(resolve => setTimeout(resolve, 1000))
        check('what a verify command left running is ended when the command is ended at its limit', v.status === 'set_aside' && v.reason === 'verify_timed_out' && !existsSync(join(lane, 'late.txt')), `${JSON.stringify(v).slice(0, 300)} late: ${existsSync(join(lane, 'late.txt'))}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const w = world('exit-program', BASE)
        const lane = w.lane('l1')
        put(lane, 'new.txt', 'new\n')
        const late = join(w.scratch, 'late.txt')
        const program = `'${process.execPath.replaceAll('\\', '/')}' -e "setTimeout(() => require('fs').writeFileSync('../../../../late.txt', 'late'), 3000)"`
        const v = await foldLane({ worktreePath: lane, target: 'working', verifyCmd: `${program} & exit 0` })
        await new Promise(resolve => setTimeout(resolve, 3500))
        check('a program a verify command started and left running is ended when the command exits', v.status === 'landed' && !existsSync(late), `${JSON.stringify(v).slice(0, 300)} late: ${existsSync(late)}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
    ])
  },
  async groupEnds() {
    const { startCommandHook } = await import(join(TREE, 'src/integrations/event-hooks/commandRunner.ts'))
    const { childGetsOwnProcessGroup } = await import(join(TREE, 'src/platform/host-os/processes.ts'))
    await Promise.all([
      (async () => {
        if (!childGetsOwnProcessGroup()) {
          for (const row of ['a hook that does not ask for its own group runs in Mercury\'s, and what it left running is not ended', 'a command that asks for its own group leads it, and what it left running is ended with it']) console.log(`  [SKIP] ${row} — POSIX process groups do not apply here: a command gets no process group of its own on this platform`)
          return
        }
        const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'fold-rows-groups-')))
        const groupOf = (pid: number): string => execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim()
        const hook = (file: string, more: Record<string, unknown>) => startCommandHook({ command: `ps -o pgid= -p $$; ( (sleep 0.3; echo x > ${file}) & ) ; exit 0`, shell: 'bash', name: 'row', event: 'row', index: 0, payloadJson: '', timeoutMs: 10_000, source: { kind: 'settings' }, cwd: scratch, ...more })
        const plain = await hook('plain.txt', {})
        const plainEnd = await plain.result
        const grouped = await hook('grouped.txt', { ownGroup: true })
        const groupedEnd = await grouped.result
        for (let waited = 0; waited < 3000 && !existsSync(join(scratch, 'plain.txt')); waited += 25) await new Promise(resolve => setTimeout(resolve, 25))
        await new Promise(resolve => setTimeout(resolve, 200))
        check('a hook that does not ask for its own group runs in Mercury\'s, and what it left running is not ended', plainEnd.stdout.trim() === groupOf(process.pid) && existsSync(join(scratch, 'plain.txt')), `hook group ${plainEnd.stdout.trim()} mercury group ${groupOf(process.pid)} left file: ${existsSync(join(scratch, 'plain.txt'))}`)
        check('a command that asks for its own group leads it, and what it left running is ended with it', groupedEnd.stdout.trim() === String(grouped.pid) && groupedEnd.stdout.trim() !== groupOf(process.pid) && !existsSync(join(scratch, 'grouped.txt')), `command group ${groupedEnd.stdout.trim()} its pid ${grouped.pid} left file: ${existsSync(join(scratch, 'grouped.txt'))}`)
        rmSync(scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const w = world('stop', BASE)
        const lane = w.lane('l1')
        put(lane, 'new.txt', 'new\n')
        const before = git(lane, 'status', '--porcelain')
        const startedMarker = join(w.scratch, 'verify-started')
        const run = await childFold(lane, { FOLD_ROWS_ABORT_ON_FILE: startedMarker }, { verifyCmd: `( (sleep 0.6; echo late > late.txt) & ) ; : > ${shPath(startedMarker)} ; sleep 8` })
        const v = run.stdout.includes('VERDICT ') ? JSON.parse(run.stdout.slice(run.stdout.indexOf('VERDICT ') + 8)) : { status: `no verdict: ${run.stdout.slice(-200)} ${run.stderr.slice(-300)}` }
        const tookMs = Number(/STOPPED (\d+)/.exec(run.stdout)?.[1] ?? Infinity)
        await new Promise(resolve => setTimeout(resolve, 900))
        check('a session that stops the fold while its verify command runs ends the command and what it started, and the lane is as it was', v.status === 'set_aside' && v.reason === 'interrupted' && tookMs < 6000 && !existsSync(join(lane, 'late.txt')) && git(lane, 'status', '--porcelain') === before && !gitOk(w.root, 'cat-file', '-e', 'working:new.txt'), `${JSON.stringify(v).slice(0, 400)} took ${tookMs}ms late: ${existsSync(join(lane, 'late.txt'))} status: ${git(lane, 'status', '--porcelain')}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const w = world('exit', BASE)
        const lane = w.lane('l1')
        put(lane, 'new.txt', 'new\n')
        const before = git(lane, 'status', '--porcelain')
        const startedMarker = join(w.scratch, 'verify-started')
        const run = await childFold(lane, { FOLD_ROWS_EXIT_ON_FILE: startedMarker }, { verifyCmd: `( (sleep 0.6; echo late > late.txt) & ) ; : > ${shPath(startedMarker)} ; sleep 30` })
        await new Promise(resolve => setTimeout(resolve, 900))
        const recovered = await foldRecover(w.root)
        check('when Mercury exits while the verify command runs, the command and what it started end with it', run.status === 0 && !existsSync(join(lane, 'late.txt')) && recovered.length === 1 && recovered[0].status === 'set_aside' && git(lane, 'status', '--porcelain') === before, `exit ${run.status} signal ${run.signal} late: ${existsSync(join(lane, 'late.txt'))} ${JSON.stringify(recovered).slice(0, 300)} status: ${git(lane, 'status', '--porcelain')}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'fold-rows-ended-')))
        const ended = await startCommandHook({ command: 'exit 0', shell: 'bash', name: 'row', event: 'row', index: 0, payloadJson: '', timeoutMs: 10_000, source: { kind: 'settings' }, cwd: scratch, ownGroup: true })
        await ended.result
        const struck: number[] = []
        const kill = process.kill
        let atBarePid: () => void = () => {}
        const bare = new Promise<void>(resolve => (atBarePid = resolve))
        process.kill = ((pid: number, signal?: string | number) => {
          if (signal === 0 || (pid !== ended.pid && pid !== -ended.pid)) return kill.call(process, pid, signal)
          struck.push(pid)
          if (pid === ended.pid) atBarePid()
          return true
        }) as typeof process.kill
        try {
          ended.kill()
          await Promise.race([bare, new Promise(resolve => setTimeout(resolve, 2000))])
        } finally {
          process.kill = kill
        }
        check('a late kill of a command that led its own group and has ended strikes the group only, never the pid the command had', ended.pid !== undefined && !struck.includes(ended.pid), `struck after the command ended: ${JSON.stringify(struck)}; its pid was ${ended.pid}, which another program may hold by now`)
        rmSync(scratch, { recursive: true, force: true })
      })(),
    ])
  },
  async removed() {
    const { removeEntry } = await import(join(TREE, 'src/crew/fold/git.ts'))
    const w = world('removed', BASE)
    const outside = join(w.scratch, 'outside.txt')
    writeFileSync(outside, 'stands\n')
    put(w.root, 'inside/added.txt', 'added\n')
    const refused = await removeEntry(w.root, '../outside.txt').then(() => null, (error: unknown) => String(error))
    check('removed: a path that leaves the checkout is refused and the file it names stands', refused !== null && existsSync(outside), `refused: ${refused}; ${outside} stands: ${existsSync(outside)}`)
    await removeEntry(w.root, 'inside/added.txt')
    check('removed: a path inside the checkout is removed with the folder it left empty', !existsSync(join(w.root, 'inside')) && existsSync(join(w.root, 'app.txt')), `inside/ stands: ${existsSync(join(w.root, 'inside'))}`)
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async kept() {
    const top = (word: string): string => `${word}\na\nb\nc\nd\ne\nf\ng\nh\n`
    const w = world('kept', BASE)
    const lane = w.lane('l1')
    put(lane, 'app.txt', top('LANE'))
    put(w.root, 'app.txt', top('TARGET'))
    git(w.root, 'add', 'app.txt')
    git(w.root, 'commit', '-qm', 'target edits the top line')
    const before = git(w.root, 'rev-parse', 'working')
    const run = await childFold(lane, { FOLD_ROWS_RECONCILE_PUTS: JSON.stringify({ 'app.txt': top('TARGET LANE') }), MERCURY_FAULT_INJECT: 'fold-cas@l1:kill' })
    rmSync(lane, { recursive: true, force: true })
    const [v] = await foldRecover(w.root)
    const held = gitOk(w.root, 'cat-file', '-e', 'mercury/lane/l1:app.txt') ? git(w.root, 'show', 'mercury/lane/l1:app.txt') : '(no lane branch)'
    check("kept: a reconciled lane whose fold died inside the publish and whose worktree is gone keeps the reconciler's merge on its branch", diedByKill(run) && v?.status === 'set_aside' && v.reason === 'interrupted' && git(w.root, 'rev-parse', 'working') === before && held === top('TARGET LANE').trimEnd() && v.laneTip === git(w.root, 'rev-parse', 'mercury/lane/l1'), `signal ${run.signal}; ${v === undefined ? 'no verdict' : foldVerdictLine(v)}; mercury/lane/l1:app.txt ${JSON.stringify(held)}`)
    rmSync(w.scratch, { recursive: true, force: true })
  },
  async oldGit() {
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    const merged = BASE['app.txt'].replace('a\n', 'the lane\n').replace('h\n', 'the target\n')
    const landsWhole = async (label: string, request: Record<string, unknown>, what: string): Promise<void> => {
      const w = world(label, BASE)
      const bin = join(w.scratch, 'old-git')
      mkdirSync(bin, { recursive: true })
      writeFileSync(join(bin, 'git'), `#!/bin/sh\nfor arg in "$@"; do\n  if [ "$arg" = merge-tree ]; then\n    for other in "$@"; do\n      if [ "$other" = --write-tree ]; then echo "error: unknown option \\\`write-tree'" >&2; exit 129; fi\n    done\n  fi\ndone\nexec ${shPath(real)} "$@"\n`, { mode: 0o755 })
      const lane = w.lane('l1')
      put(lane, 'app.txt', BASE['app.txt'].replace('a\n', 'the lane\n'))
      put(w.root, 'app.txt', BASE['app.txt'].replace('h\n', 'the target\n'))
      git(w.root, 'commit', '-qam', 'the target edits the last line')
      const run = await childFold(lane, { PATH: `${bin}:${process.env.PATH ?? ''}` }, request)
      const at = run.stdout.indexOf('VERDICT ')
      const v = at === -1 ? undefined : JSON.parse(run.stdout.slice(at + 8))
      const files = Object.keys(BASE).sort()
      const tree = git(w.root, 'ls-tree', '-r', '--name-only', 'working').split('\n')
      const gone = files.filter(name => !existsSync(join(w.root, name)))
      const app = gitOk(w.root, 'cat-file', '-e', 'working:app.txt') ? git(w.root, 'show', 'working:app.txt') : '(none)'
      check(`oldGit: on a git older than 2.40, ${what}`, v?.status === 'landed' && v.stage === 'line_merge' && files.every(name => tree.includes(name)) && gone.length === 0 && app === merged.trimEnd(), `${v === undefined ? `no verdict: ${run.stderr.slice(-300)}` : foldVerdictLine(v)}; working holds: ${tree.join(' ')}; gone from the checkout: ${gone.join(' ') || 'nothing'}`)
      rmSync(w.scratch, { recursive: true, force: true })
    }
    await Promise.all([
      landsWhole('old-git-unverified', { verifyCmd: '' }, 'a line merge with no verify command lands a commit that holds every file of the target, and no file leaves its checkout'),
      landsWhole('old-git-verified', {}, 'a line merge with a verify command is verified on the whole tree and lands every file, not refused for a file the merge lost'),
    ])
  },
  async asGit() {
    const windows = process.platform === 'win32'
    const real = windows ? Bun.which('git')! : execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    const shim = (bin: string, refuses: string, version: string, crashes = false): string => {
      mkdirSync(bin, { recursive: true })
      if (windows) {
        const source = join(bin, 'git.mjs')
        const refused = refuses.endsWith('*') ? `arg.startsWith(${JSON.stringify(refuses.slice(0, -1))})` : `arg === ${JSON.stringify(refuses)}`
        writeFileSync(source, `import { spawnSync } from 'node:child_process'\nconst args = process.argv.slice(2)\nif (args.includes('--version')) { console.log(${JSON.stringify(`git version ${version}`)}); process.exit(0) }\nconst asked = args.includes('merge-tree')\nif (asked && args.some(arg => ${refused})) { console.error('error: unknown option'); process.exit(129) }\n${crashes ? "if (asked && process.env.GIT_ATTR_SOURCE) { console.error('Segmentation fault'); process.exit(139) }\n" : ''}process.exit(spawnSync(${JSON.stringify(real)}, args, { stdio: 'inherit' }).status ?? 1)\n`)
        execFileSync(process.execPath, ['build', '--compile', source, '--outfile', join(bin, 'git.exe')], { stdio: 'pipe' })
        return bin
      }
      writeFileSync(join(bin, 'git'), `#!/bin/sh\nfor arg in "$@"; do\n  if [ "$arg" = --version ]; then echo "git version ${version}"; exit 0; fi\ndone\nasked=0\nrefused=0\nfor arg in "$@"; do\n  [ "$arg" = merge-tree ] && asked=1\n  case "$arg" in ${refuses}) refused=1 ;; esac\ndone\nif [ $asked = 1 ] && [ $refused = 1 ]; then echo "error: unknown option" >&2; exit 129; fi\n${crashes ? 'if [ $asked = 1 ] && [ -n "$GIT_ATTR_SOURCE" ]; then echo "Segmentation fault" >&2; exit 139; fi\n' : ''}exec ${shPath(real)} "$@"\n`, { mode: 0o755 })
      return bin
    }
    const reference = (root: string, ours: string, theirs: string): { lands: boolean; tree: string; conflicted: string[] } | null => {
      const asked = ['merge-tree', '--write-tree', '--no-messages', '--name-only']
      let said = spawnSync(real, [...asked, `--merge-base=${git(root, 'merge-base', ours, theirs)}`, ours, theirs], { cwd: root, encoding: 'utf8' })
      if (said.status === 129) {
        const base = git(root, 'commit-tree', '-m', 'base', `${git(root, 'merge-base', ours, theirs)}^{tree}`)
        said = spawnSync(real, [...asked, git(root, 'commit-tree', '-p', base, '-m', 'ours', `${ours}^{tree}`), git(root, 'commit-tree', '-p', base, '-m', 'theirs', `${theirs}^{tree}`)], { cwd: root, encoding: 'utf8' })
      }
      if (said.status !== 0 && said.status !== 1) return null
      const [tree, ...conflicted] = said.stdout.split('\n').filter(Boolean)
      return { lands: said.status === 0, tree: tree ?? '', conflicted }
    }
    type Refusal = 'renamed' | 'folder' | 'attribute' | 'other'
    const SAID: Record<Refusal, string> = { renamed: 'was renamed on one side and changed on the other', folder: 'was added to a folder the other side renamed', attribute: 'has a merge attribute', other: 'changed on both sides in a way the fold cannot merge' }
    const ten = (word: string): string => Array.from({ length: 10 }, (_, at) => `${word} ${at + 1}`).join('\n') + '\n'
    const swap = (path: string, from: string, to: string): void => writeFileSync(path, readFileSync(path, 'utf8').replace(from, to))
    const commitAll = (root: string, what: string): void => {
      git(root, 'add', '--all')
      git(root, 'commit', '-qm', what)
    }
    const relink = (root: string, to: string): void => {
      if (windows) {
        writeFileSync(join(root, 'link'), to)
        return
      }
      rmSync(join(root, 'link'))
      symlinkSync(to, join(root, 'link'))
    }
    const executable = (root: string): void => {
      if (windows) git(root, 'update-index', '--chmod=+x', 'tool.sh')
      else chmodSync(join(root, 'tool.sh'), 0o755)
    }
    const files = { ...BASE, 'doc.txt': ten('doc'), 'tool.sh': '#!/bin/sh\necho one\necho two\necho three\n', 'lib/a.txt': ten('liba'), 'lib/b.txt': ten('libb'), 'lib/c.txt': ten('libc'), 'blob.bin': 'bin\0ary\0one\n', 'data.txt': ten('data'), 'notes.txt': ten('notes'), '.gitattributes': 'data.txt -merge\nnotes.txt merge=union\n' }
    type Case = { name: string; base?: (root: string) => void; lane?: (lane: string) => void; target?: (root: string) => void; both?: (root: string, lane: string) => void; unchecked?: boolean; refused?: Partial<Record<'git 2.39' | 'git 2.37', Refusal>> }
    const cases: Case[] = [
      { name: 'a rename on the lane, an edit on the target', lane: l => git(l, 'mv', 'doc.txt', 'moved.txt'), target: r => swap(join(r, 'doc.txt'), 'doc 1\n', 'target edit\n'), refused: { 'git 2.37': 'renamed' } },
      { name: 'a rename on the target, an edit on the lane', lane: l => swap(join(l, 'doc.txt'), 'doc 1\n', 'lane edit\n'), target: r => git(r, 'mv', 'doc.txt', 'moved.txt'), refused: { 'git 2.37': 'renamed' } },
      { name: 'a delete on the target, an edit on the lane', lane: l => swap(join(l, 'doc.txt'), 'doc 1\n', 'lane edit\n'), target: r => git(r, 'rm', '-q', 'doc.txt') },
      { name: 'a mode change on the target, an edit on the lane', lane: l => swap(join(l, 'tool.sh'), 'echo three', 'echo THREE'), target: r => executable(r) },
      { name: 'an edit on the target, a mode change on the lane', lane: l => executable(l), target: r => swap(join(r, 'tool.sh'), 'echo three', 'echo THREE') },
      { name: 'a binary file changed on both sides', lane: l => put(l, 'blob.bin', 'bin\0ary\0lane\n'), target: r => put(r, 'blob.bin', 'bin\0ary\0target\n') },
      { name: 'a file moved out of a folder that still stands on the lane, a file added to that folder on the target', lane: l => git(l, 'mv', 'lib/a.txt', 'a.txt'), target: r => put(r, 'lib/new.txt', ten('new')) },
      { name: 'a folder renamed on the lane, a file added to it on the target', lane: l => git(l, 'mv', 'lib', 'src'), target: r => put(r, 'lib/new.txt', ten('new')), refused: { 'git 2.37': 'folder' } },
      { name: 'a -merge attribute, both sides edit other lines', lane: l => swap(join(l, 'data.txt'), 'data 9\n', 'lane edit\n'), target: r => swap(join(r, 'data.txt'), 'data 1\n', 'target edit\n'), refused: { 'git 2.39': 'attribute', 'git 2.37': 'attribute' } },
      { name: 'a merge=union attribute, both sides edit line 1', lane: l => swap(join(l, 'notes.txt'), 'notes 1\n', 'lane edit\n'), target: r => swap(join(r, 'notes.txt'), 'notes 1\n', 'target edit\n'), refused: { 'git 2.39': 'attribute', 'git 2.37': 'attribute' } },
      {
        name: 'a criss-cross history with two merge bases',
        both: (r, l) => {
          swap(join(l, 'doc.txt'), 'doc 2\n', 'lane two\n')
          commitAll(l, 'lane one')
          swap(join(r, 'other.txt'), 'other\n', 'target one\n')
          commitAll(r, 'target one')
          const [targetOne, laneOne] = [git(r, 'rev-parse', 'HEAD'), git(l, 'rev-parse', 'HEAD')]
          git(r, 'merge', '-q', '--no-edit', laneOne)
          git(l, 'merge', '-q', '--no-edit', targetOne)
          swap(join(r, 'app.txt'), 'a\n', 'target\n')
          swap(join(l, 'app.txt'), 'a\n', 'lane\n')
        },
      },
      { name: 'a content conflict on one line', lane: l => swap(join(l, 'app.txt'), 'a\n', 'lane\n'), target: r => swap(join(r, 'app.txt'), 'a\n', 'target\n') },
      { name: 'a clean line merge', lane: l => swap(join(l, 'app.txt'), 'a\n', 'lane\n'), target: r => swap(join(r, 'app.txt'), 'h\n', 'target\n') },
      {
        name: 'a link changed on both sides',
        base: r => {
          if (windows) {
            writeFileSync(join(r, 'link'), 'app.txt')
            git(r, 'update-index', '--add', '--cacheinfo', `120000,${git(r, 'hash-object', '-w', 'link')},link`)
          } else {
            symlinkSync('app.txt', join(r, 'link'))
            git(r, 'add', 'link')
          }
        },
        lane: l => relink(l, 'other.txt'),
        target: r => relink(r, 'doc.txt'),
        refused: { 'git 2.37': 'other' },
      },
      {
        name: 'a submodule pointer changed on both sides',
        base: r => {
          mkdirSync(join(r, 'sub'))
          git(r, 'update-index', '--add', '--cacheinfo', `160000,${git(r, 'rev-parse', 'HEAD')},sub`)
        },
        lane: l => git(l, 'update-index', '--cacheinfo', `160000,${git(l, 'commit-tree', '-m', 'lane', 'HEAD^{tree}')},sub`),
        target: r => git(r, 'update-index', '--cacheinfo', `160000,${git(r, 'commit-tree', '-m', 'target', 'HEAD^{tree}')},sub`),
        refused: { 'git 2.37': 'other' },
      },
      {
        name: 'a file one side made a folder, the other side edited',
        lane: l => {
          rmSync(join(l, 'doc.txt'))
          put(l, 'doc.txt/inside.txt', ten('inside'))
        },
        target: r => swap(join(r, 'doc.txt'), 'doc 1\n', 'target edit\n'),
        refused: { 'git 2.37': 'other' },
      },
      { name: 'the same new path added on both sides', lane: l => put(l, 'new.txt', ten('lane')), target: r => put(r, 'new.txt', ten('target')) },
      { name: 'a rename on both sides to different names', lane: l => git(l, 'mv', 'doc.txt', 'lane-doc.txt'), target: r => git(r, 'mv', 'doc.txt', 'target-doc.txt'), refused: { 'git 2.37': 'renamed' } },
      { name: 'a rename that changes case alone, an edit on the other side, onto a target with no checkout', lane: l => git(l, 'mv', 'doc.txt', 'Doc.txt'), target: r => swap(join(r, 'doc.txt'), 'doc 1\n', 'target edit\n'), unchecked: true, refused: { 'git 2.37': 'renamed' } },
    ]
    const RECORDED: Record<string, string> = {
      'a rename on the lane, an edit on the target': '45574cac8c1b3b6c3eaacae2938b9bd38578f974',
      'a rename on the target, an edit on the lane': '4901fdc5d2d224b9e51dd88e8a1187c52ba7ffe3',
      'a delete on the target, an edit on the lane': 'conflict',
      'a mode change on the target, an edit on the lane': 'bb8e44c52bcc3da93af868f2249fdce338922368',
      'an edit on the target, a mode change on the lane': 'bb8e44c52bcc3da93af868f2249fdce338922368',
      'a binary file changed on both sides': 'conflict',
      'a file moved out of a folder that still stands on the lane, a file added to that folder on the target': 'a8f76b4a23b09bb5a49e892147e8198d91d2f813',
      'a folder renamed on the lane, a file added to it on the target': 'conflict',
      'a -merge attribute, both sides edit other lines': 'conflict',
      'a merge=union attribute, both sides edit line 1': 'a27b3886ea527f0b90947adc0c698b6a124ce22e',
      'a criss-cross history with two merge bases': 'conflict',
      'a content conflict on one line': 'conflict',
      'a clean line merge': 'ffea922718d0f0559c5afe38d50ce0c7008343ff',
      'a link changed on both sides': 'conflict',
      'a submodule pointer changed on both sides': 'conflict',
      'a file one side made a folder, the other side edited': 'conflict',
      'the same new path added on both sides': 'conflict',
      'a rename on both sides to different names': 'conflict',
      'a rename that changes case alone, an edit on the other side, onto a target with no checkout': '9e0ab1787b8c7b865a1324b6b27a77fa64035f00',
    }
    const [major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(execFileSync(real, ['--version'], { encoding: 'utf8' }))?.slice(1) ?? []).map(Number)
    const machineAtLeast = (wanted: number): boolean => major > 2 || (major === 2 && minor >= wanted)
    const machine: 'git 2.39' | 'git 2.37' | null = machineAtLeast(43) ? null : machineAtLeast(38) ? 'git 2.39' : 'git 2.37'
    const levels: Array<{ level: 'this git' | 'git 2.42' | 'git 2.39' | 'git 2.37'; refuses?: string; version?: string; crashes?: boolean }> = [
      { level: 'this git' },
      ...(machineAtLeast(38) ? [{ level: 'git 2.42' as const, refuses: '--no-such-option', version: '2.42.0', crashes: true }, { level: 'git 2.39' as const, refuses: '--merge-base=*', version: '2.39.5' }] : []),
      { level: 'git 2.37', refuses: '--write-tree', version: '2.37.0' },
    ]
    const compiled = new Map<string, string>()
    if (windows) {
      const holder = world('as-git-shims', BASE)
      for (const { level, refuses, version, crashes } of levels) if (refuses !== undefined && version !== undefined) compiled.set(level, shim(join(holder.scratch, level.replace(/\W+/g, '-')), refuses, version, crashes))
    }
    const runs = levels.flatMap(({ level, refuses, version, crashes }) => cases.map(one => ({ level, refuses, version, crashes, one })))
    await pool(runs, 4, async ({ level, refuses, version, crashes, one }, at) => {
      const w = world(`as-git-${at}`, files)
      if (one.base !== undefined) {
        one.base(w.root)
        git(w.root, 'commit', '-qm', 'base, more')
      }
      const lane = w.lane('l1')
      one.both?.(w.root, lane)
      one.lane?.(lane)
      one.target?.(w.root)
      for (const side of [lane, w.root]) if (git(side, 'status', '--porcelain') !== '' || git(side, 'diff', '--cached', '--name-only') !== '') {
        git(side, 'add', '--all')
        git(side, 'commit', '-qm', side === lane ? 'lane' : 'target')
      }
      if (one.unchecked === true) git(w.root, 'checkout', '-q', '--detach')
      const before = git(w.root, 'rev-parse', 'working')
      const tip = git(lane, 'rev-parse', 'HEAD')
      const recorded = RECORDED[one.name] ?? 'conflict'
      const wanted = reference(w.root, before, tip) ?? { lands: recorded !== 'conflict', tree: recorded, conflicted: ['as recorded on git 2.54'] }
      if (level === 'this git') console.log(`  git's own answer to ${one.name}: ${wanted.lands ? `clean, tree ${wanted.tree}` : `conflict (${wanted.conflicted.join(' ')})`}${(wanted.lands ? wanted.tree : 'conflict') === recorded ? '' : `, where git 2.54 answered ${recorded}`}`)
      const bin = refuses === undefined || version === undefined ? undefined : compiled.get(level) ?? shim(join(w.scratch, 'old-git'), refuses, version, crashes)
      const run = await childFold(lane, bin === undefined ? {} : { PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` }, { verifyCmd: '' })
      const found = run.stdout.indexOf('VERDICT ')
      const v = found === -1 ? undefined : JSON.parse(run.stdout.slice(found + 8))
      const now = git(w.root, 'rev-parse', 'working')
      const refusal = level === 'this git' ? (machine === null ? undefined : one.refused?.[machine]) : one.refused?.[level === 'git 2.42' ? 'git 2.39' : level]
      const ok = refusal !== undefined
        ? v?.status === 'merge_blocked' && typeof v.next === 'string' && v.next.includes(SAID[refusal]) && now === before
        : wanted.lands ? v?.status === 'landed' && git(w.root, 'rev-parse', 'working^{tree}') === wanted.tree : v !== undefined && v.status !== 'landed' && now === before
      const expected = refusal !== undefined ? `is refused in words: it ${SAID[refusal]}` : wanted.lands ? 'lands the tree git writes' : 'lands nothing, where git reports a conflict'
      check(`asGit: ${one.name}, on ${level}, ${expected}`, ok, `${v === undefined ? `no verdict: ${run.stderr.slice(-300)}` : foldVerdictLine(v)}; git: ${wanted.lands ? `clean, tree ${wanted.tree.slice(0, 10)}` : `conflict (${wanted.conflicted.join(' ')})`}; working ${now === before ? 'did not move' : `moved to tree ${git(w.root, 'rev-parse', 'working^{tree}').slice(0, 10)}`}`)
      rmSync(w.scratch, { recursive: true, force: true })
    })
  },
  async caseOnly() {
    const verdictOf = (stdout: string) => {
      const at = stdout.indexOf('VERDICT ')
      return at === -1 ? undefined : JSON.parse(stdout.slice(at + 8))
    }
    const said = (run: { stdout: string; stderr: string }): string => {
      const v = verdictOf(run.stdout)
      return v === undefined ? `no verdict: ${run.stderr.slice(-300)}` : foldVerdictLine(v)
    }
    await Promise.all([
      (async () => {
        const w = world('case-only', { ...BASE, 'doc.txt': 'doc\n' })
        const lane = w.lane('l1')
        git(lane, 'mv', 'doc.txt', 'Doc.txt')
        git(lane, 'commit', '-qm', 'the lane renames doc.txt by its case alone')
        const run = await childFold(lane, {}, { verifyCmd: '' })
        const v = verdictOf(run.stdout)
        const names = readdirSync(w.root)
        check('caseOnly: a lane that renames doc.txt to Doc.txt lands on a checked-out target, whose checkout then holds Doc.txt and is clean', v?.status === 'landed' && names.includes('Doc.txt') && !names.includes('doc.txt') && git(w.root, 'status', '--porcelain') === '' && git(w.root, 'ls-tree', '--name-only', 'working').split('\n').includes('Doc.txt'), `${said(run)}; the checkout holds ${names.filter(name => name.toLowerCase() === 'doc.txt').join(' ') || 'neither'}; status ${JSON.stringify(git(w.root, 'status', '--porcelain'))}`)
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const w = world('case-only-edited', { ...BASE, 'doc.txt': 'doc\n' })
        const lane = w.lane('l1')
        git(lane, 'mv', 'doc.txt', 'Doc.txt')
        git(lane, 'commit', '-qm', 'the lane renames doc.txt by its case alone')
        put(w.root, 'doc.txt', 'doc\nmine\n')
        const before = git(w.root, 'rev-parse', 'working')
        const run = await childFold(lane, {}, { verifyCmd: '' })
        const v = verdictOf(run.stdout)
        check('caseOnly: uncommitted work on doc.txt in the target\'s checkout still stops a fold that renames it to Doc.txt, naming doc.txt as the disk has it', v?.status === 'set_aside' && v.reason === 'target_overlap' && JSON.stringify(v.paths) === '["doc.txt"]' && git(w.root, 'rev-parse', 'working') === before && readFileSync(join(w.root, 'doc.txt'), 'utf8') === 'doc\nmine\n', said(run))
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
      (async () => {
        const w = world('case-only-untracked', BASE)
        const lane = w.lane('l1')
        put(lane, 'notes.txt', 'the lane\n')
        git(lane, 'add', 'notes.txt')
        git(lane, 'commit', '-qm', 'the lane adds notes.txt')
        put(w.root, 'NOTES.txt', 'mine\n')
        const folds = existsSync(join(w.root, 'notes.txt'))
        const before = git(w.root, 'rev-parse', 'working')
        const run = await childFold(lane, {}, { verifyCmd: '' })
        const v = verdictOf(run.stdout)
        const kept = readFileSync(join(w.root, 'NOTES.txt'), 'utf8') === 'mine\n'
        if (folds) check('caseOnly: on a disk that ignores case, an untracked NOTES.txt in the target\'s checkout stops a fold that adds notes.txt, naming NOTES.txt as the disk has it', v?.status === 'set_aside' && v.reason === 'target_overlap' && JSON.stringify(v.paths) === '["NOTES.txt"]' && git(w.root, 'rev-parse', 'working') === before && kept, said(run))
        else check('caseOnly: on a disk that keeps case apart, an untracked NOTES.txt stands beside the notes.txt a fold lands', v?.status === 'landed' && kept && existsSync(join(w.root, 'notes.txt')), said(run))
        rmSync(w.scratch, { recursive: true, force: true })
      })(),
    ])
  },
  async floor() {
    const w = world('old-floor', BASE)
    const bin = join(w.scratch, 'old-git')
    mkdirSync(bin, { recursive: true })
    if (process.platform === 'win32') {
      const source = join(w.scratch, 'old-git.mjs')
      writeFileSync(source, `import { spawnSync } from 'node:child_process'\nconst args = process.argv.slice(2)\nif (args.includes('--version')) { console.log('git version 2.25.1'); process.exit(0) }\nif (args.includes('--end-of-options')) { console.error('fatal: Needed a single revision'); process.exit(128) }\nprocess.exit(spawnSync(${JSON.stringify(Bun.which('git'))}, args, { stdio: 'inherit' }).status ?? 1)\n`)
      execFileSync(process.execPath, ['build', '--compile', source, '--outfile', join(bin, 'git.exe')], { stdio: 'pipe' })
    } else {
      const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
      writeFileSync(join(bin, 'git'), `#!/bin/sh\nfor arg in "$@"; do\n  if [ "$arg" = --version ]; then echo "git version 2.25.1"; exit 0; fi\n  if [ "$arg" = --end-of-options ]; then echo "fatal: Needed a single revision" >&2; exit 128; fi\ndone\nexec ${shPath(real)} "$@"\n`, { mode: 0o755 })
    }
    const lane = w.lane('l1')
    put(lane, 'app.txt', BASE['app.txt'].replace('a\n', 'the lane\n'))
    const before = git(w.root, 'rev-parse', 'working')
    const run = await childFold(lane, { PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` }, { verifyCmd: '' })
    const at = run.stdout.indexOf('VERDICT ')
    const v = at === -1 ? undefined : JSON.parse(run.stdout.slice(at + 8))
    check('floor: on a git older than 2.30 the fold is refused at its start in one sentence that names both versions, and nothing moves', v?.status === 'set_aside' && v.next === 'The fold needs git 2.30 or later, and this machine has git 2.25.1: update git, then fold again.' && git(w.root, 'rev-parse', 'working') === before, v === undefined ? `no verdict: ${run.stderr.slice(-300)}` : foldVerdictLine(v))
    rmSync(w.scratch, { recursive: true, force: true })
  },
}

const WHERE: Record<string, string> = {
  laneMoves: "asCaptured and landLane in src/crew/fold/queue.ts capture a lane again when it changed while it waited; leftBeyond in src/crew/fold/capture.ts reports what a landed worktree still holds",
  strays: "keepStrays in src/crew/fold/kept.ts keeps what changed in a lane's worktree while it was verified",
  verifyLeft: "keepStrays in src/crew/fold/kept.ts keeps what a verify run wrote, staged or committed, and removes what it made from the lane",
  wordsFit: "withinNext and briefWords in src/crew/fold/queue.ts keep the notes that say where work was kept inside the room next has, shortening the remedy first",
  placed: "laneSnapshot in src/crew/fold/capture.ts leaves out what the lane's spawn tree records; writeWorktreeSpawnTree in src/platform/git/worktree/baseline.ts",
  spawned: "writeWorktreeSpawnTree and isPlacedFile in src/platform/git/worktree/baseline.ts record links and what is placed behind the launch",
  launch: "placeFoldersBehindLaunch, runPostCreationSetup and runWorktreePrepareCommand in src/platform/git/worktree/worktree.ts write the spawn tree; foldFinishedLane in src/crew/fold/door.ts",
  left: "foldLeftIn in src/crew/fold/door.ts and leftBeyond in src/crew/fold/capture.ts; captureIndexOf in src/crew/fold/capture.ts gives each queued fold its own capture",
  rounds: "blockedRoad in src/crew/fold/queue.ts, putRoundAway in src/crew/fold/kept.ts, conflictFacts in src/crew/fold/reconcile.ts and reconcilerBrief in src/crew/fold/reconcilerLaunch.ts",
  groups: "commandVerdict in src/crew/fold/verify.ts asks for ownGroup; startCommandHook in src/integrations/event-hooks/commandRunner.ts ends the group",
  groupEnds: "startCommandHook in src/integrations/event-hooks/commandRunner.ts and endProcessGroupOnly in src/platform/processes/processGroup.ts; commandVerdict in src/crew/fold/verify.ts passes the session's signal",
  removed: "removeEntry in src/crew/fold/git.ts removes only a path inside the root it is given, whatever path git reports",
  kept: "settleLaneWorktree in src/crew/fold/queue.ts moves the lane's branch to a reconciler's kept merge, with or without the lane's worktree",
  oldGit: "mergeTrees in src/crew/fold/git.ts awaits mergeByFile, the road a git older than 2.40 takes, before its finally removes the scratch index",
  asGit: "mergeTrees and mergeTreeOf in src/crew/fold/git.ts take the tree from git's own merge-tree, with the base given by --merge-base or by commits made on the base's tree",
  floor: "foldLane in src/crew/fold/queue.ts refuses at its start on a git older than FOLD_GIT_FLOOR in src/crew/fold/git.ts, the first that has rev-parse --end-of-options",
  caseOnly: "standsInTheWay and overlapping in src/crew/fold/publish.ts read a path the fold adds as the disk spells it, so a case-only rename is not its own obstacle and an obstacle is named as it stands",
}

await runRows(scenarios, WHERE)
