#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeRowWorld, done, openLaneWorld, say } from './rowsKit.ts'

{
  const world = await openLaneWorld('closing-fence', '00000000-0000-4000-8000-0000000c0003', {
    'free/a.txt': 'base\n', 'free/y.txt': 'base\n',
    'free/free.patch': ['--- a/free/a.txt', '+++ b/free/a.txt', '@@ -1 +1 @@', '-base', '+patched', ''].join('\n'),
  }, seed => {
    mkdirSync(join(seed.root, 'packs'))
    execFileSync('zip', ['-q', 'packs/freepack.zip', 'free/y.txt'], { cwd: seed.root })
    execFileSync('tar', ['-cf', 'packs/freepack.tar', 'free/y.txt'], { cwd: seed.root })
    seed.git('add', '--all')
    seed.git('commit', '--quiet', '-m', 'archives')
  })
  const web = join(world.scratch, 'web')
  mkdirSync(web)
  for (const name of ['y.txt', 'dl.txt']) writeFileSync(join(web, name), `from the web: ${name}\n`)
  const url = (name: string): string => `file://${web}/${name}`
  try {
    const tree = world.worktree('wf')
    const helper = await world.lane('helper-f', { cwd: tree, crewmate: true, mode: 'sovereign' })
    const main = world.root
    const refused: Array<[string, string]> = [
      ['unzip -d into the main checkout', `unzip -o -q packs/freepack.zip -d ${main}/free/out`],
      ['unzip -j -d into the main checkout', `unzip -o -q -j packs/freepack.zip -d ${main}/free`],
      ['tar -x -C into the main checkout', `tar -xf packs/freepack.tar -C ${main}`],
      ['curl -O after cd into the main checkout', `cd ${main}/free && curl -s -O ${url('dl.txt')}`],
      ['curl --output-dir into the main checkout', `curl -s --output-dir ${main}/free -O ${url('dl.txt')}`],
      ['curl -o into the main checkout', `curl -s -o ${main}/free/dl.txt ${url('dl.txt')}`],
      ['patch -d into the main checkout', `patch -s -p1 -d ${main} < free/free.patch`],
      ['patch after cd into the main checkout', `cd ${main} && patch -s -p1 < free/free.patch`],
    ]
    for (const [label, command] of refused) {
      const before = world.snapshot()
      const result = await helper.call('Bash', { command })
      const changed = world.changedSince(before)
      say(`refused, no lease anywhere: a helper in its own worktree, ${label}`, result.isError && /another checkout of the same repository/.test(result.text) && changed.length === 0 && result.asks.length === 0, `asks ${result.asks.length}; changed ${changed.join(',')}; ${result.text}`)
    }
    const runs: Array<[string, string, string]> = [
      ['unzip -d inside its own worktree', 'unzip -o -q packs/freepack.zip -d free/out', 'free/out/free/y.txt'],
      ['tar -x inside its own worktree', 'tar -xf packs/freepack.tar -C free', 'free/free/y.txt'],
      ['curl -O inside its own worktree', `cd free && curl -s -O ${url('dl.txt')}`, 'free/dl.txt'],
      ['patch inside its own worktree', 'patch -s -p1 < free/free.patch', 'free/a.txt'],
    ]
    for (const [label, command, landed] of runs) {
      const before = world.snapshot()
      const result = await helper.call('Bash', { command })
      const there = execFileSync('sh', ['-c', `test -e ${JSON.stringify(join(tree, landed))} && echo yes || echo no`], { encoding: 'utf8' }).trim()
      say(`runs: a helper in its own worktree, ${label}`, !result.isError && result.asks.length === 0 && there === 'yes' && world.changedSince(before).length === 0, `landed ${there}; main changed ${world.changedSince(before).join(',')}; ${result.text}`)
    }
  } finally {
    await closeRowWorld(world)
  }
}

{
  const world = await openLaneWorld('closing-fence-bind', '00000000-0000-4000-8000-0000000c000b', {
    'free/y.txt': 'base\n', 'free/z.txt': 'base\n', 'free/w.txt': 'base\n', 'free/v.txt': 'base\n', 'free/u.txt': 'base\n', 'mine/a.txt': 'base\n', 'open/d.txt': 'base\n',
  })
  const elsewhere = join(world.scratch, 'elsewhere')
  execFileSync('git', ['clone', '--quiet', world.root, elsewhere])
  execFileSync('sh', ['-c', `cd ${JSON.stringify(elsewhere)} && printf 'x\\n' > open/d.txt && git -c user.name=proof -c user.email=proof@example.invalid commit --quiet -am 'elsewhere changes open/d.txt' && git rev-parse HEAD > ../elsewhere.sha`])
  const theirs = readFileSync(join(world.scratch, 'elsewhere.sha'), 'utf8').trim()
  const hasObject = (sha: string): boolean => {
    try {
      world.git('cat-file', '-e', `${sha}^{commit}`)
      return true
    } catch {
      return false
    }
  }
  try {
    const tree = world.worktree('wb')
    const helper = await world.lane('helper-b', { cwd: tree, crewmate: true, mode: 'sovereign' })
    const asker = await world.lane('helper-b', { cwd: tree, crewmate: true })
    const main = world.root
    writeFileSync(join(tree, 'wipe.sh'), `rm ${main}/free/v.txt\n`)
    writeFileSync(join(tree, 'tidy.sh'), 'rm free/v.txt\n')
    const refused: Array<[string, string]> = [
      ['rm of a file in the main checkout', `rm ${main}/free/y.txt`],
      ['find -delete over the main checkout', `find ${main}/free -name y.txt -delete`],
      ['find -exec rm over the main checkout', `find ${main}/free -name z.txt -exec rm {} \\;`],
      ['printf piped to xargs rm, a file in the main checkout', `printf '%s\\n' ${main}/free/w.txt | xargs rm`],
      ['ls piped to xargs rm, a file of the main checkout', `ls ${main}/free/u.txt | xargs rm`],
      ['a script of its own, run by sh, that removes a file in the main checkout', 'sh wipe.sh'],
    ]
    const runs: Array<[string, string, string]> = [
      ['find -delete inside its own worktree', 'find free -name y.txt -delete', 'free/y.txt'],
      ['find -exec rm inside its own worktree', 'find free -name z.txt -exec rm {} \\;', 'free/z.txt'],
      ['printf piped to xargs rm, a file of its own worktree', "printf '%s\\n' free/w.txt | xargs rm", 'free/w.txt'],
      ['a script of its own, run by sh, that removes a file of its own worktree', 'sh tidy.sh', 'free/v.txt'],
    ]
    for (const state of ['no lease anywhere', 'only its own lease']) {
      if (state === 'only its own lease') say('the helper leases mine/ and nobody else holds anything', !(await helper.call('mcp__mercury__lease_take', { paths: ['mine/'] })).isError)
      for (const [label, command] of refused) {
        const before = world.snapshot()
        const result = await helper.call('Bash', { command })
        const changed = world.changedSince(before)
        say(`refused, ${state}: a helper in its own worktree, ${label}`, result.isError && /another checkout of the same repository/.test(result.text) && changed.length === 0 && result.asks.length === 0, `main changed: ${changed.join(',') || 'nothing'}; ${result.text}`)
        world.git('checkout', '--quiet', '--force', 'HEAD', '--', '.')
      }
      for (const [label, command, gone] of runs) {
        const before = world.snapshot()
        const result = await helper.call('Bash', { command })
        say(`runs, ${state}: a helper in its own worktree, ${label}`, !result.isError && result.asks.length === 0 && !existsSync(join(tree, gone)) && world.changedSince(before).length === 0, `still there: ${existsSync(join(tree, gone))}; main changed: ${world.changedSince(before).join(',') || 'nothing'}; ${result.text}`)
        execFileSync('git', ['checkout', '--quiet', '--force', 'HEAD', '--', '.'], { cwd: tree })
      }
      const pulled = await asker.call('Bash', { command: `git pull -q --no-rebase ${elsewhere} main` }, { answer: 'deny' })
      say(`N9, ${state}: the helper's permission check for a pull from another clone fetches nothing into the repository`, pulled.asks.length === 1 && !hasObject(theirs), `their commit is here: ${hasObject(theirs)}; asks ${pulled.asks.length}; ${pulled.text}`)
    }
  } finally {
    await closeRowWorld(world)
  }
}
done()
