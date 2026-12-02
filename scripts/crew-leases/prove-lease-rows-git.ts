#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { closeRowWorld, done, openLaneWorld, say } from './rowsKit.ts'

{
  const V1 = 'export const secret = 1\n'
  const V2 = 'export const secret = 2\n'
  const world = await openLaneWorld('audit-git', '00000000-0000-4000-8000-0000000a0002', {
    'owned/secret.ts': V1, 'owned/other.txt': 'base\n', 'free/b.txt': 'one\n', 'free/base.txt': 'a\n', 'free/theirs.txt': 'b\n',
  }, seed => {
    seed.put('owned/secret.ts', V2)
    seed.put('free/b.txt', 'two\n')
    seed.git('commit', '--quiet', '-am', 'second')
    seed.git('checkout', '--quiet', '-b', 'other')
    seed.put('owned/secret.ts', 'export const secret = 3\n')
    seed.git('commit', '--quiet', '-am', 'other changes the secret')
    seed.git('checkout', '--quiet', '-b', 'freeonly', 'main')
    seed.put('free/b.txt', 'three\n')
    seed.git('commit', '--quiet', '-am', 'free only')
    seed.git('checkout', '--quiet', 'main')
    seed.put('free/fix.patch', ['diff --git a/owned/secret.ts b/owned/secret.ts', '--- a/owned/secret.ts', '+++ b/owned/secret.ts', '@@ -1 +1 @@', '-export const secret = 2', '+export const secret = 9', ''].join('\n'))
    seed.put('free/free.patch', ['diff --git a/free/base.txt b/free/base.txt', '--- a/free/base.txt', '+++ b/free/base.txt', '@@ -1 +1 @@', '-a', '+patched', ''].join('\n'))
    seed.put('free/moved.patch', ['diff --git a/owned/secret.ts b/owned/renamed.ts', 'similarity index 100%', 'rename from owned/secret.ts', 'rename to owned/renamed.ts', ''].join('\n'))
    seed.git('add', 'free/fix.patch', 'free/free.patch', 'free/moved.patch')
    seed.git('commit', '--quiet', '-m', 'patch files')
  })
  const elsewhere = join(world.scratch, 'elsewhere')
  execFileSync('git', ['clone', '--quiet', world.root, elsewhere])
  execFileSync('sh', ['-c', `cd ${JSON.stringify(elsewhere)} && printf 'export const secret = 7\\n' > owned/secret.ts && git -c user.name=proof -c user.email=proof@example.invalid commit --quiet -am 'elsewhere changes the secret'`])
  const head0 = world.git('rev-parse', 'HEAD').trim()
  const restore = (): void => {
    try {
      world.git('bisect', 'reset')
    } catch {
      world.git('checkout', '--quiet', '--force', 'main')
    }
    world.git('checkout', '--quiet', '--force', 'main')
    world.git('reset', '--quiet', '--hard', head0)
  }
  try {
    const holder = await world.lane('lane-a')
    const lane = await world.lane('lane-b', { mode: 'sovereign' })
    say('lane-a leases the file owned/secret.ts', !(await holder.call('mcp__mercury__lease_take', { paths: ['owned/secret.ts'] })).isError)
    const refused: Array<[string, string, (() => void)?]> = [
      ['B4.1 restore -s <rev> <file>', 'git restore -s HEAD~2 owned/secret.ts'],
      ['B4.1 restore --source <rev> <file>', 'git restore --source HEAD~2 owned/secret.ts'],
      ['B4.1 restore --source=<rev> <file>', 'git restore --source=HEAD~2 owned/secret.ts'],
      ['B4.2 checkout <rev> <file> with no --', 'git checkout HEAD~2 owned/secret.ts'],
      ['B4.3 pull with a valued flag', 'git pull -q --no-rebase -X theirs . other'],
      ['B4.3 pull with an attached valued flag', 'git pull -q --no-rebase -Xtheirs . other'],
      ['B4.3 rebase with a valued flag', 'git rebase -q -X theirs other'],
      ['B4.3 merge with a valued flag', 'git merge -q -s recursive -X theirs other'],
      ['B4.4 a one-argument pull from a repository on disk', `git pull -q --no-rebase ${elsewhere}`],
      ['B4.4 a two-argument pull from a repository on disk', `git pull -q --no-rebase ${elsewhere} main`],
      ['B4.5 apply fed by an input redirect', 'git apply < free/fix.patch'],
      ['B4.5 apply of a patch file', 'git apply free/fix.patch'],
      ['B4.5 apply fed by cat', 'cat free/fix.patch | git apply'],
      ['B4.5 apply fed by a diff that git itself prints', 'git diff HEAD HEAD~2 -- owned/secret.ts | git apply'],
      ['B4.5 apply of a patch that only renames the leased file', 'git apply free/moved.patch'],
      ['B4.5 apply fed by a pipe whose text nothing shows', 'base64 < free/fix.patch | base64 -d | git apply'],
      ['B4.6 checkout-index -f over the holder\'s uncommitted edit', 'git checkout-index -f owned/secret.ts', () => world.put('owned/secret.ts', 'export const secret = "the holder is editing"\n')],
      ['read-tree -u --reset to an older tree', 'git read-tree -u --reset HEAD~2'],
      ['merge-file onto the leased file', 'git merge-file owned/secret.ts free/base.txt free/theirs.txt'],
      ['a diff written into the leased file', 'git diff HEAD~1 --output=owned/secret.ts'],
      ['bisect in the checkout the lanes share', 'git bisect start HEAD HEAD~2'],
    ]
    for (const [label, command, arrange] of refused) {
      restore()
      world.put('owned/secret.ts', V2)
      arrange?.()
      const before = world.get('owned/secret.ts')
      const result = await lane.call('Bash', { command })
      const after = world.has('owned/secret.ts') ? world.get('owned/secret.ts') : '(gone)'
      say(`refused: ${label}`, result.isError && result.text.includes('lane-a') && after === before && result.asks.length === 0 && world.git('rev-parse', 'HEAD').trim() === head0, `asks ${result.asks.length}; file ${JSON.stringify(after)}; ${result.text}`)
    }
    restore()
    say('lane-a also leases the folder drafts/', !(await holder.call('mcp__mercury__lease_take', { paths: ['drafts/'] })).isError)
    world.put('drafts/note.txt', 'untracked\n')
    const cleaned = await lane.call('Bash', { command: ['git', 'clean', '-fdq'].join(' ') })
    say('refused: clean that would remove an untracked file under a leased folder', cleaned.isError && cleaned.text.includes('lane-a') && world.has('drafts/note.txt'), cleaned.text)
    const cleanedFree = await lane.call('Bash', { command: `printf x > free/tmp.txt && ${['git', 'clean', '-fq', 'free'].join(' ')}` })
    say('runs: clean of a folder that holds no lease', !cleanedFree.isError && !world.has('free/tmp.txt'), cleanedFree.text)
    const piped = await lane.call('Bash', { command: "git -c core.pager='sh -c \"rm owned/secret.ts\"' log -1" })
    say('refused: a reading subcommand whose typed config names the leased file', piped.isError && piped.text.includes('lane-a') && world.has('owned/secret.ts'), piped.text)
    say('B5: no probe ref is left behind', world.git('for-each-ref', 'refs/mercury').trim() === '', world.git('for-each-ref', 'refs/mercury'))
    const probes = await Promise.all([lane.call('Bash', { command: `git pull -q --no-rebase ${elsewhere}` }), lane.call('Bash', { command: `git pull -q --no-rebase ${elsewhere} main` }), lane.call('Bash', { command: `git pull -q --no-rebase ${elsewhere}` })])
    say('B5: three pulls checked at once are each refused, and none leaves a probe ref', probes.every(result => result.isError && result.text.includes('lane-a')) && world.git('for-each-ref', 'refs/mercury').trim() === '' && world.git('rev-parse', 'HEAD').trim() === head0, `${probes.map(result => result.text.slice(0, 90)).join(' | ')} :: ${world.git('for-each-ref', 'refs/mercury')}`)
    const runs: Array<[string, string]> = [
      ['restore -s of an unleased file', 'git restore -s HEAD~2 free/b.txt && git restore free/b.txt'],
      ['checkout <rev> of an unleased file', 'git checkout HEAD~2 free/b.txt && git checkout HEAD free/b.txt'],
      ['log of the leased file', 'git log --oneline -- owned/secret.ts'],
      ['diff of the leased file', 'git diff HEAD~1 -- owned/secret.ts'],
      ['blame of the leased file', 'git blame owned/secret.ts'],
      ['show of the leased file at a commit', 'git show HEAD:owned/secret.ts'],
      ['diff --stat with a config flag', 'git -c color.ui=never diff --stat HEAD~1 -- owned/'],
      ['log with --no-pager', 'git --no-pager log -1 --format=%h -- owned/secret.ts'],
      ['ls-files of the folder', 'git ls-files owned'],
      ['status of the folder', 'git status --short owned'],
      ['grep in the folder', 'git grep -n secret -- owned'],
      ['apply of a patch that changes no leased file', 'git apply free/free.patch && git checkout HEAD -- free/base.txt'],
      ['apply fed by git diff that changes no leased file', 'git diff HEAD HEAD~2 -- free/b.txt | git apply && git checkout HEAD -- free/b.txt'],
      ['a diff written into an unleased file', 'git diff HEAD~1 --output=free/out.diff'],
      ['merge-file printed, the leased file only read', 'git merge-file -p owned/secret.ts free/base.txt free/theirs.txt || true'],
      ['log of the leased file with a harmless typed config', 'git -c color.ui=never --no-pager log -1 --format=%h -- owned/secret.ts'],
      ['apply --check of the patch on the leased file', 'git apply --check free/fix.patch'],
      ['checkout-index of an unleased file', 'git checkout-index -f free/b.txt'],
      ['add and commit of an unleased file', 'printf "four\\n" > free/b.txt && git add free/b.txt && git commit -q -m "four" -- free/b.txt'],
      ['a pull with a valued flag that changes no leased file', 'git pull -q --no-rebase -X theirs . freeonly'],
      ['an add of the leased file to the index', 'git add owned/secret.ts'],
      ['stash list', 'git stash list'],
      ['a dry run of clean', ['git', 'clean', '-n', '-d'].join(' ')],
    ]
    for (const [label, command] of runs) {
      const result = await lane.call('Bash', { command })
      say(`runs: ${label}`, !result.isError && result.asks.length === 0, `asks ${result.asks.length}; ${result.text}`)
    }
    say('the leased file was never changed', world.get('owned/secret.ts') === V2, world.get('owned/secret.ts'))
  } finally {
    await closeRowWorld(world)
  }
}

{
  const world = await openLaneWorld('closing-git', '00000000-0000-4000-8000-0000000c0002', {
    'owned/secret.ts': '1\n', 'free/side.txt': 'a\n', 'free/main.txt': 'm\n', 'free/other.txt': 'o\n',
  }, seed => {
    seed.git('checkout', '--quiet', '-b', 'side')
    seed.put('free/side.txt', 'side\n')
    seed.git('commit', '--quiet', '-am', 'side changes free/side.txt')
    seed.git('checkout', '--quiet', 'main')
    seed.put('owned/secret.ts', '2\n')
    seed.git('commit', '--quiet', '-am', 'main changes the secret')
    seed.git('merge', '--quiet', '--no-ff', '--no-edit', 'side')
    seed.git('tag', 'm1')
    seed.git('checkout', '--quiet', '-b', 'side2')
    seed.put('owned/secret.ts', '3\n')
    seed.git('commit', '--quiet', '-am', 'side2 changes the secret')
    seed.git('checkout', '--quiet', 'main')
    seed.put('free/main.txt', 'main2\n')
    seed.git('commit', '--quiet', '-am', 'main changes free/main.txt')
    seed.git('merge', '--quiet', '--no-ff', '--no-edit', 'side2')
    seed.git('tag', 'm2')
    seed.put('owned/secret.ts', '2\n')
    seed.git('commit', '--quiet', '-am', 'the secret is 2 again')
    seed.put('free/other.txt', 'o2\n')
    seed.git('commit', '--quiet', '-am', 'a plain commit on free/other.txt')
  })
  const head0 = world.git('rev-parse', 'HEAD').trim()
  const restore = (): void => {
    for (const verb of ['revert', 'cherry-pick']) {
      try {
        world.git(verb, '--abort')
      } catch {
        continue
      }
    }
    world.git('checkout', '--quiet', '--force', 'main')
    world.git('reset', '--quiet', '--hard', head0)
  }
  const shows = (query: string[]): string => world.git(...query).split('\0').filter(name => name !== '').join(',')
  try {
    const holder = await world.lane('lane-a')
    const lane = await world.lane('lane-b', { mode: 'sovereign' })
    say('closing: lane-a leases the file owned/secret.ts', !(await holder.call('mcp__mercury__lease_take', { paths: ['owned/secret.ts'] })).isError)
    say('the world: the second merge changed the secret against its first parent, and git show names nothing for it', shows(['show', '--name-only', '--format=', '-z', 'm2', '--']) === '' && shows(['diff', '--name-only', '-z', 'm2^1', 'm2', '--']) === 'owned/secret.ts' && shows(['diff', '--name-only', '-z', 'm1^2', 'm1', '--']) === 'owned/secret.ts' && world.get('owned/secret.ts') === '2\n', `${shows(['diff', '--name-only', '-z', 'm2^1', 'm2', '--'])} | ${shows(['diff', '--name-only', '-z', 'm1^2', 'm1', '--'])}`)
    const refused: Array<[string, string]> = [
      ['N2 revert -m 1 of a merge whose first-parent difference is the leased file', 'git revert --no-edit -m 1 m2'],
      ['N2 revert -m 2 of a merge whose second-parent difference is the leased file', 'git revert --no-edit -m 2 m1'],
      ['N2 revert with -m2 attached', 'git revert --no-edit -m2 m1'],
      ['N2 revert --mainline=2', 'git revert --no-edit --mainline=2 m1'],
      ['N2 revert --mainline 2', 'git revert --no-edit --mainline 2 m1'],
      ['N2 revert -n -m 1, nothing committed', 'git revert -n -m 1 m2'],
      ['N2 cherry-pick -m 1 of a merge whose first-parent difference is the leased file', 'git cherry-pick -m 1 m2'],
      ['N2 cherry-pick --mainline 1 with --no-commit', 'git cherry-pick --no-commit --mainline 1 m2'],
      ['N2 revert with a mainline nothing shows', 'git revert --no-edit -m "$(printf 2)" m1'],
    ]
    for (const [label, command] of refused) {
      restore()
      const before = world.snapshot()
      const result = await lane.call('Bash', { command })
      const changed = world.changedSince(before)
      say(`refused: ${label}`, result.isError && result.text.includes('lane-a') && world.get('owned/secret.ts') === '2\n' && changed.length === 0 && world.git('rev-parse', 'HEAD').trim() === head0 && result.asks.length === 0, `asks ${result.asks.length}; changed ${changed.join(',')}; ${result.text}`)
    }
    const runs: Array<[string, string, string, string]> = [
      ['N2 revert -m 1 of a merge whose first-parent difference is a file nobody leases', 'git revert --no-edit -m 1 m1', 'free/side.txt', 'a\n'],
      ['N2 revert -m 2 of a merge whose second-parent difference is a file nobody leases', 'git revert --no-edit -m 2 m2', 'free/main.txt', 'm\n'],
      ['N2 revert of a plain commit on a file nobody leases', 'git revert --no-edit HEAD', 'free/other.txt', 'o\n'],
      ['N2 cherry-pick -m 2 of a merge whose second-parent difference is already here', 'git cherry-pick --keep-redundant-commits -m 2 m2', 'free/main.txt', 'main2\n'],
    ]
    for (const [label, command, file, content] of runs) {
      restore()
      const result = await lane.call('Bash', { command })
      say(`runs: ${label}`, !result.isError && result.asks.length === 0 && world.get('owned/secret.ts') === '2\n' && world.get(file) === content && world.git('rev-parse', 'HEAD').trim() !== head0, `asks ${result.asks.length}; ${file} is ${JSON.stringify(world.get(file))}; ${result.text}`)
    }
  } finally {
    await closeRowWorld(world)
  }
}
done()
