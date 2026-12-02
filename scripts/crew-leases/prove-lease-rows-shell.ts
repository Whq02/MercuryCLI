#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { closeRowWorld, done, openLaneWorld, say } from './rowsKit.ts'

const SECRET = 'base secret\n'
const world = await openLaneWorld('audit-shell', '00000000-0000-4000-8000-0000000a0003', {
  'owned/secret.ts': SECRET, 'owned/other.txt': 'base\n', 'owned/sub/keep.txt': 'base\n',
  'free/junk.txt': 'base\n', 'free/junk2.txt': 'base\n', 'free/x.txt': 'base\n', 'free/y.txt': 'base\n', 'free/z.txt': 'base\n',
  'free/tool.py': 'import sys\nprint(open(sys.argv[1]).read().strip())\n',
  'free/runner.sh': 'python3 free/tool.py owned/secret.ts\n',
  'free/writer.sh': "printf 'x\\n' > owned/secret.ts\n",
  'free/list.txt': 'owned/secret.ts\n',
  'free/freelist.txt': 'free/z.txt\n',
  'mine/a.txt': 'base\n',
}, seed => {
  mkdirSync(join(seed.root, 'packs'))
  execFileSync('tar', ['-cf', 'packs/pack.tar', 'owned/secret.ts'], { cwd: seed.root })
  execFileSync('tar', ['-czf', 'packs/pack.tgz', 'owned/secret.ts'], { cwd: seed.root })
  execFileSync('tar', ['-cf', 'packs/freepack.tar', 'free/x.txt'], { cwd: seed.root })
  execFileSync('zip', ['-q', 'packs/pack.zip', 'owned/secret.ts'], { cwd: seed.root })
  execFileSync('zip', ['-q', 'packs/freepack.zip', 'free/y.txt'], { cwd: seed.root })
  seed.git('add', '--all')
  seed.git('commit', '--quiet', '-m', 'archives')
})
const door = await import('../../src/crew/leases/door.ts')
const restore = (): void => {
  world.git('checkout', '--quiet', '--force', 'HEAD', '--', '.')
}
try {
  const holder = await world.lane('lane-a')
  const lane = await world.lane('lane-b', { mode: 'sovereign' })
  say('lane-a leases the file owned/secret.ts', !(await holder.call('mcp__mercury__lease_take', { paths: ['owned/secret.ts'] })).isError)
  const refused: Array<[string, string]> = [
    ['B6.1 find -delete that matches the leased file', 'find owned -name secret.ts -delete'],
    ['B6.1 find -delete of the whole folder', 'find owned -delete'],
    ['B6.1 find -exec rm over the folder', 'find owned -type f -exec rm {} +'],
    ['B6.1 find -exec sed -i over the folder', "find owned -type f -exec sed -i.bak s/base/x/ {} \\;"],
    ['B6.1 find -exec mv to a name made from the match', "find owned -name 'secret*' -exec mv {} {}.old \\;"],
    ['B6.1 find -exec sh -c over the folder', "find owned -name 'secret*' -exec sh -c 'rm \"$1\"' _ {} \\;"],
    ['B6.1 find with an unquoted wildcard over the folder', 'find owned -name secret.t* -delete'],
    ['B6.1 tar -x of an archive that holds the leased file', 'tar -xf packs/pack.tar -C .'],
    ['B6.1 tar x with old-style letters, the file letter not last', 'tar xfz packs/pack.tgz'],
    ['B6.1 tar -x with the folder attached to -C', 'tar -xf packs/pack.tar -C.'],
    ['B6.1 tar -x naming the leased member', 'tar -xf packs/pack.tar owned/secret.ts'],
    ['B6.1 tar -x with stripped names into the folder', 'tar -xf packs/pack.tar --strip-components=1 -C owned'],
    ['B6.1 unzip of an archive that holds the leased file', 'unzip -o -q packs/pack.zip -d .'],
    ['B6.2 ls of the leased file piped to xargs rm', 'ls owned/secret.ts | xargs rm'],
    ['B6.2 ls of the folder piped to xargs rm from inside it', 'cd owned && ls | xargs rm'],
    ['B6.2 find piped to xargs rm', "find owned -name 'secret*' | xargs rm"],
    ['B6.2 find -print0 piped to xargs -0 rm', "find owned -name 'secret*' -print0 | xargs -0 rm"],
    ['B6.2 a search piped to xargs sed -i', 'grep -rl base owned | xargs sed -i.bak s/base/x/'],
    ['B6.2 xargs -I with a name made from the item', "printf 'owned/secret.ts\\n' | xargs -I{} mv {} {}.old"],
    ['B6.2 xargs fed by a list file', 'xargs rm < free/list.txt'],
    ['B6.2 xargs -a with a list file', 'xargs -a free/list.txt rm'],
    ['B6.2 xargs fed by cat of a list file', 'cat free/list.txt | xargs rm'],
    ['B6.2 xargs fed by a pipe nothing shows, over the folder', 'ls owned | sed s,^,owned/, | xargs rm'],
    ['B6.3 sed -i with an attached -e', 'sed -i.bak -es/base/x/ owned/secret.ts'],
    ['B6.4 node -e code followed by -- --test', "node -e \"require('fs').writeFileSync('owned/secret.ts','x')\" -- --test"],
    ['B6.4 python -c code followed by -m pytest', "python3 -c \"open('owned/secret.ts','w').write('x')\" -m pytest"],
    ['a script file whose text shows the write', 'sh free/writer.sh'],
  ]
  for (const [label, command] of refused) {
    restore()
    const before = world.snapshot()
    const result = await lane.call('Bash', { command })
    const changed = world.changedSince(before)
    say(`refused: ${label}`, result.isError && result.text.includes('lane-a') && world.has('owned/secret.ts') && world.get('owned/secret.ts') === SECRET && changed.length === 0 && result.asks.length === 0, `asks ${result.asks.length}; changed ${changed.join(',')}; ${result.text}`)
  }
  restore()
  const runs: Array<[string, string]> = [
    ['find -delete at the top that matches nothing leased', "find . -name '*.nomatch' -delete"],
    ['find -delete of an unleased file beside the leased one', 'find owned -name other.txt -delete'],
    ['find -exec sed -i over an unleased folder', "find free -name 'junk*.txt' -exec sed -i.bak s/base/x/ {} \\;"],
    ['find -exec cat over the folder that holds the leased file', 'find owned -type f -exec cat {} +'],
    ['find piped to xargs grep over the folder that holds the leased file', 'find owned -type f | xargs grep -n base'],
    ['tar -x at the top of an archive that holds no leased file', 'tar -xf packs/freepack.tar -C .'],
    ['tar -t of the archive that holds the leased file', 'tar -tf packs/pack.tar'],
    ['tar -c of the folder that holds the leased file', 'tar -cf packs/out.tar owned'],
    ['tar c with old-style letters of the folder that holds the leased file', 'tar cfz packs/out.tgz owned'],
    ['unzip at the top of an archive that holds no leased file', 'unzip -o -q packs/freepack.zip -d .'],
    ['ls of an unleased file piped to xargs rm', 'ls free/junk.txt | xargs rm'],
    ['find piped to xargs rm in an unleased folder', "find free -name 'junk2*' | xargs rm"],
    ['xargs rm fed by a list file that names no leased file', 'xargs rm < free/freelist.txt'],
    ['a search over the whole tree piped to xargs sed -i, matching no leased file', 'grep -rl --include=x.txt base . | xargs sed -i.bak s/base/y/'],
    ['mkdir -p of a folder that stands and holds a leased file', 'mkdir -p owned'],
    ['mkdir -p of a new folder beside the leased file', 'mkdir -p owned/new/dir'],
    ['sed -i with an attached -e on the unleased sibling', 'sed -i.bak -es/base/x/ owned/sub/keep.txt'],
    ['a script file that hands the leased file to a program (ruling A2)', 'sh free/runner.sh'],
    ['a search piped to xargs sed -i in an unleased folder', 'grep -rl base free | xargs sed -i.bak s/base/y/'],
    ['node --check of the leased file', 'node --check owned/secret.ts || true'],
  ]
  for (const [label, command] of runs) {
    const result = await lane.call('Bash', { command })
    say(`runs: ${label}`, !result.isError && result.asks.length === 0 && world.get('owned/secret.ts') === SECRET, `asks ${result.asks.length}; ${result.text}`)
  }

  restore()
  const controller = new AbortController()
  door.beginCrewmateProjectLeases('strict-1', controller.signal)
  const granted = await door.grantLaunchLeases('strict-1', { root: world.root, leases: ['mine/'] })
  say('strict-1 starts with a strict lease on mine/', granted.ok === true, JSON.stringify(granted).slice(0, 200))
  const strict = await world.lane('strict-1', { mode: 'sovereign' })
  const strictRefused: Array<[string, string]> = [
    ['B6.1 strict: find -delete in a folder it does not hold', 'find free -name x.txt -delete'],
    ['B6.1 strict: tar -x into a folder it does not hold', 'tar -xf packs/freepack.tar -C .'],
    ['strict: xargs rm fed by ls in a folder it does not hold', 'ls free/x.txt | xargs rm'],
    ['strict: a search piped to xargs sed -i in a folder it does not hold', 'grep -rl base free | xargs sed -i.bak s/base/y/'],
  ]
  for (const [label, command] of strictRefused) {
    const before = world.snapshot()
    const result = await strict.call('Bash', { command })
    say(`refused: ${label}`, result.isError && /only where it holds a lease/.test(result.text) && world.changedSince(before).length === 0, `${world.changedSince(before).join(',')}; ${result.text}`)
  }
  const strictRuns = await strict.call('Bash', { command: 'find mine -name a.txt -delete && mkdir -p mine/new && tar -cf mine/out.tar free/y.txt && printf "x\\n" > mine/b.txt && grep -rl x mine | xargs sed -i.bak s/x/y/' })
  say('runs: strict: find -delete, mkdir, tar -c and a fed rewrite inside its own lease', !strictRuns.isError, strictRuns.text)
} finally {
  await closeRowWorld(world)
}
done()
