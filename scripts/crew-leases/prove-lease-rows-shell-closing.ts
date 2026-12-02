#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeRowWorld, done, openLaneWorld, say } from './rowsKit.ts'

const SECRET = 'base secret\n'
const world = await openLaneWorld('closing-shell', '00000000-0000-4000-8000-0000000c0001', {
  'owned/secret.ts': SECRET, 'owned/other.txt': 'base\n',
  'free/x.txt': 'base\n', 'free/y.txt': 'base\n', 'free/a.txt': 'base\n', 'free/b.txt': 'base\n', 'free/c.txt': 'base\n',
  'sub/secret.ts': 'deep\n', 'secret.ts': 'top\n', 'mine/a.txt': 'base\n', 'top.txt': 'top\n',
  'free/fix.patch': ['--- a/owned/secret.ts', '+++ b/owned/secret.ts', '@@ -1 +1 @@', '-base secret', '+patched secret', ''].join('\n'),
  'free/free.patch': ['--- a/free/a.txt', '+++ b/free/a.txt', '@@ -1 +1 @@', '-base', '+patched', ''].join('\n'),
  'free/mine.patch': ['--- a/mine/a.txt', '+++ b/mine/a.txt', '@@ -1 +1 @@', '-base', '+patched', ''].join('\n'),
}, seed => {
  mkdirSync(join(seed.root, 'packs'))
  execFileSync('zip', ['-q', 'packs/deep.zip', 'sub/secret.ts'], { cwd: seed.root })
  execFileSync('zip', ['-q', 'packs/flat.zip', 'secret.ts'], { cwd: seed.root })
  execFileSync('zip', ['-q', 'packs/pack.zip', 'owned/secret.ts'], { cwd: seed.root })
  execFileSync('zip', ['-q', 'packs/freepack.zip', 'free/y.txt'], { cwd: seed.root })
  seed.git('add', '--all')
  seed.git('commit', '--quiet', '-m', 'archives')
})
const web = join(world.scratch, 'web')
mkdirSync(web)
for (const name of ['secret.ts', 'new.ts', 'y.txt', 'dl.txt']) writeFileSync(join(web, name), `from the web: ${name}\n`)
const url = (name: string): string => `file://${web}/${name}`
const door = await import('../../src/crew/leases/door.ts')
const floor = await import('../../src/tools/shell/leaseTargets.ts')
const restore = (): void => {
  world.git('checkout', '--quiet', '--force', 'HEAD', '--', '.')
  for (const left of ['owned/new.ts', 'owned/y.txt', 'owned/secret.ts.orig', 'packs/held.zip', 'packs/log.zip']) rmSync(join(world.root, left), { force: true })
}
type Row = [string, string]
try {
  const holder = await world.lane('lane-a')
  const lane = await world.lane('lane-b', { mode: 'sovereign' })
  say('lane-a leases the files owned/secret.ts, owned/new.ts, packs/held.zip and top.txt', !(await holder.call('mcp__mercury__lease_take', { paths: ['owned/secret.ts', 'owned/new.ts', 'packs/held.zip', 'top.txt'] })).isError)
  const refused: Row[] = [
    ['N1 xargs -I with a static target, fed by a program nothing reads', 'seq 1 | xargs -I{} rm owned/secret.ts'],
    ['N1 xargs with a static target, fed by a two-stage pipe', 'echo a | cat | xargs rm owned/secret.ts'],
    ['N1 xargs with a static target, fed by sort', 'sort free/x.txt | xargs rm owned/secret.ts'],
    ['N1 find with two -exec, the second with a static target', 'find free -name x.txt -exec true \\; -exec rm owned/secret.ts \\;'],
    ['N1 xargs -I mv of each item onto a static target', "printf 'free/x.txt\\n' | cat | xargs -I{} mv {} owned/secret.ts"],
    ['N1 xargs mv of a static source to whatever is fed', "printf 'free/x.txt\\n' | cat | xargs mv owned/secret.ts"],
    ['N3 unzip -j into the folder of the leased file', 'unzip -o -q -j packs/deep.zip -d owned'],
    ['N3 unzip -qoj, the letters in one word', 'unzip -qoj packs/deep.zip -d owned'],
    ['N3 unzip -P <password> before the archive', 'unzip -o -q -P pass packs/pack.zip -d .'],
    ['N3 unzip -P with the password attached', 'unzip -o -q -Ppass packs/pack.zip -d .'],
    ['N3 unzip with the folder attached to -d', 'unzip -o -q packs/flat.zip -downed'],
    ['N3 unzip with -d before the archive', 'unzip -o -q -d owned packs/flat.zip'],
    ['N3 zip -b <folder> before the archive', `zip -q -b ${world.scratch} owned/secret.ts free/x.txt`],
    ['N3 zip of an archive named without its .zip', 'zip -q packs/held free/x.txt'],
    ['N3 zip --out onto the leased file', 'zip -q packs/freepack.zip free/x.txt --out owned/secret.ts'],
    ['N3 zip -lf with its log on the leased file', 'zip -q packs/log.zip free/x.txt -lf owned/secret.ts'],
    ['N6 curl -O inside the folder of the leased file', `cd owned && curl -s -O ${url('secret.ts')}`],
    ['N6 curl -sSLO, the letters in one word', `cd owned && curl -sSLO ${url('secret.ts')}`],
    ['N6 curl --output-dir with -O', `curl -s --output-dir owned -O ${url('secret.ts')}`],
    ['N6 curl --remote-name-all over two addresses', `cd owned && curl -s --remote-name-all ${url('y.txt')} ${url('secret.ts')}`],
    ['N6 curl -o onto a leased name that does not exist yet, with no folder in it', `cd owned && curl -s -o new.ts ${url('new.ts')}`],
    ['N6 curl --output-dir with -o', `curl -s --output-dir owned -o new.ts ${url('new.ts')}`],
    ['N8 touch -t on the leased file', 'touch -t 202601010000 owned/secret.ts'],
    ['X1 patch fed a patch of the leased file', 'patch -s -p1 < free/fix.patch'],
    ['X1 patch -i with a patch of the leased file', 'patch -s -p1 -i free/fix.patch'],
    ['X1 cat of a patch of the leased file piped to patch', 'cat free/fix.patch | patch -s -p1'],
    ['N8 touch -r with the leased file as the one touched', 'touch -r free/x.txt owned/secret.ts'],
  ]
  for (const [label, command] of refused) {
    restore()
    const before = world.snapshot()
    const result = await lane.call('Bash', { command })
    const changed = world.changedSince(before)
    say(`refused: ${label}`, result.isError && result.text.includes('lane-a') && world.has('owned/secret.ts') && world.get('owned/secret.ts') === SECRET && !world.has('owned/new.ts') && !world.has('packs/held.zip') && changed.length === 0 && result.asks.length === 0, `asks ${result.asks.length}; changed ${changed.join(',')}; ${result.text}`)
  }
  restore()
  const runs: Array<[string, string, string[]]> = [
    ['N1 xargs -I cp of the leased file to names made from the items', 'seq 1 2 | xargs -I{} cp owned/secret.ts free/copy-{}.txt', ['free/copy-1.txt', 'free/copy-2.txt']],
    ['N1 xargs cp of the leased file onto whatever is fed', "printf 'free/fed.txt\\n' | cat | xargs cp owned/secret.ts", ['free/fed.txt']],
    ['N1 find with two -exec, the second a copy of the leased file', 'find free -name a.txt -exec true \\; -exec cp owned/secret.ts free/found.txt \\;', ['free/found.txt']],
    ['N1 xargs -I touch of names made from the items', 'seq 1 | xargs -I{} touch free/made-{}.txt', ['free/made-1.txt']],
    ['FLOOR the last stage of a pipe writes a bare name after cd, and another agent leases that name at the top', "cd free && printf 'x\\n' | tee top.txt", ['free/top.txt']],
    ['N3 unzip -j of an archive that holds no leased name', 'unzip -o -q -j packs/freepack.zip -d free/flat', ['free/flat/y.txt']],
    ['N3 unzip -P of an archive that holds no leased name', 'unzip -o -q -P pass packs/freepack.zip -d free/out', ['free/out/free/y.txt']],
    ['N3 unzip -j of the deep archive into a folder nobody leases', 'unzip -o -q -j packs/deep.zip -d free/deep', ['free/deep/secret.ts']],
    ['N3 zip -r of the leased folder with -x after it', "zip -q -r free/arch.zip owned -x '*.log'", ['free/arch.zip']],
    ['N3 zip -b of the leased file into an archive nobody leases', `zip -q -b ${world.scratch} free/arch2.zip owned/secret.ts`, ['free/arch2.zip']],
    ['N3 zip of an archive named without its .zip, nobody leasing it', 'zip -q free/plain owned/secret.ts', ['free/plain.zip']],
    ['N3 unzip -l, -Z1 and -p of the archive that holds the leased file', 'unzip -l packs/pack.zip && unzip -Z1 packs/pack.zip && unzip -p packs/pack.zip owned/secret.ts', []],
    ['N6 curl -O in a folder nobody leases', `cd free && curl -s -O ${url('secret.ts')}`, ['free/secret.ts']],
    ['N6 curl -O at the top, where another agent leases files further down', `curl -s -O ${url('y.txt')}`, ['y.txt']],
    ['N6 curl -o onto a file nobody leases', `curl -s -o free/dl.txt ${url('secret.ts')}`, ['free/dl.txt']],
    ['N6 curl to standard output, and -o -', `curl -s ${url('secret.ts')} && curl -s -o - ${url('secret.ts')}`, []],
    ['N8 touch -r with the leased file as the reference only', 'touch -r owned/secret.ts free/b.txt', []],
    ['N8 mkdir -m and touch -t in a folder nobody leases', 'mkdir -p -m 0755 free/nd && touch -t 202601010000 free/c.txt', ['free/nd']],
    ['X1 patch fed a patch of a file nobody leases', 'patch -s -p1 < free/free.patch', []],
    ['X1 patch --dry-run of the patch of the leased file', 'patch -s -p1 --dry-run < free/fix.patch', []],
    ['X1 patch -R of a file nobody leases, named as the original', 'patch -s -R free/a.txt free/free.patch', []],
    ['X1 patch -o: the patch of the leased file written out elsewhere', 'patch -s -p1 -o free/patched-copy.txt < free/fix.patch', ['free/patched-copy.txt']],
  ]
  for (const [label, command, landed] of runs) {
    const result = await lane.call('Bash', { command })
    const missing = landed.filter(file => !world.has(file))
    say(`runs: ${label}`, !result.isError && result.asks.length === 0 && world.get('owned/secret.ts') === SECRET && world.get('top.txt') === 'top\n' && missing.length === 0, `asks ${result.asks.length}; missing ${missing.join(',')}; ${result.text}`)
  }

  const judged: Array<[string, string, boolean, boolean]> = [
    ['FLOOR xargs alone, nothing shown feeding it, a leased file it would only read', 'xargs cp owned/secret.ts', false, false],
    ['FLOOR xargs alone, nothing shown feeding it, a leased file it would remove', 'xargs rm owned/secret.ts', true, false],
    ['N6 curl -OJ in the folder of the leased file, the name not shown', `cd owned && curl -s -OJ ${url('y.txt')}`, true, false],
    ['N6 curl -O of an address with a range in it, in the folder of the leased file', 'cd owned && curl -s -O "https://example.invalid/part[1-3].ts"', true, false],
    ['N6 curl -O of an address with no file part, in the folder of the leased file', 'cd owned && curl -s -O https://example.invalid/', true, false],
    ['N6 curl -O with a header whose value looks like a path, in a folder nobody leases', 'cd free && curl -s -H Accept:application/json -x http://proxy.invalid:3128 -O https://example.invalid/data.json', false, false],
    ['N6 curl -d @file reading the leased file, the output elsewhere', 'curl -s --data-binary @free/x.txt -o free/reply.txt https://example.invalid/post', false, false],
    ['N6 PowerShell Expand-Archive into the folder of the leased file', 'Expand-Archive packs/freepack.zip -DestinationPath owned', true, true],
    ['X1 patch -p0, where the reader cannot be exact, in a tree where another agent holds a lease', 'patch -s -p0 < free/free.patch', true, false],
    ['X1 patch with the leased file named as the original', 'patch -s owned/secret.ts free/fix.patch', true, false],
    ['X1 patch alone, nothing shown feeding it', 'patch -s -p1', true, false],
    ['X1 patch -o onto the leased file', 'patch -s -p1 -o owned/secret.ts < free/free.patch', true, false],
    ['X1 patch -r: the reject file is the leased file', 'patch -s -p1 -r owned/secret.ts < free/free.patch', true, false],
    ['X1 patch --reject-file onto the leased file, the result to standard output', 'patch -s -p1 -o - --reject-file=owned/secret.ts < free/free.patch', true, false],
    ['X1 patch -r onto a file nobody leases, and -r - which keeps no rejects', 'patch -s -p1 -r free/rejects.txt < free/free.patch && patch -s -R -p1 -r - < free/free.patch', false, false],
    ['N6 PowerShell Invoke-WebRequest -OutFile onto a leased name', 'Invoke-WebRequest -Uri https://example.invalid/x -OutFile owned/new.ts', true, true],
    ['N6 PowerShell Invoke-WebRequest -OutFile onto a file nobody leases', 'Invoke-WebRequest -Uri https://example.invalid/x -OutFile free/ps.txt', false, true],
  ]
  for (const [label, command, refuses, powershell] of judged) {
    const denial = await door.withActingLeaseHolder('lane-b', () => floor.shellLeaseDenial(command, powershell, world.root))
    say(`${refuses ? 'refused' : 'passes'} at the floor: ${label}`, refuses ? denial !== null && denial.message.includes('lane-a') : denial === null, denial === null ? 'no refusal' : denial.message)
  }

  restore()
  const controller = new AbortController()
  door.beginCrewmateProjectLeases('strict-c', controller.signal)
  const granted = await door.grantLaunchLeases('strict-c', { root: world.root, leases: ['mine/'] })
  say('strict-c starts with a strict lease on mine/', granted.ok === true, JSON.stringify(granted).slice(0, 200))
  const strict = await world.lane('strict-c', { mode: 'sovereign' })
  const strictRefused: Row[] = [
    ['N6 strict: curl -o into a folder it does not hold', `curl -s -o free/strict-dl.txt ${url('y.txt')}`],
    ['N6 strict: curl -O in a folder it does not hold', `cd free && curl -s -O ${url('dl.txt')}`],
    ['N8 strict: mkdir -m in a folder it does not hold', 'mkdir -m 0755 free/strict-dir'],
    ['N8 strict: touch -t on a file it does not hold', 'touch -t 202601010000 free/x.txt'],
    ['N3 strict: unzip -j into a folder it does not hold', 'unzip -o -q -j packs/freepack.zip -d free/strict-flat'],
    ['N1 strict: xargs -I with a static target it does not hold', 'seq 1 | xargs -I{} rm free/x.txt'],
    ['X1 strict: patch of a file it does not hold', 'patch -s -p1 < free/free.patch'],
    ['X1 strict: patch of a file it holds, the reject file outside its lease', 'patch -s -p1 -r free/rejects.txt < free/mine.patch'],
    ['N1 strict: find with two -exec, the second with a static target it does not hold', 'find mine -name a.txt -exec true \\; -exec rm free/y.txt \\;'],
  ]
  for (const [label, command] of strictRefused) {
    const before = world.snapshot()
    const result = await strict.call('Bash', { command })
    say(`refused: ${label}`, result.isError && /only where it holds a lease/.test(result.text) && world.changedSince(before).length === 0, `${world.changedSince(before).join(',')}; ${result.text}`)
  }
  const strictJudged: Array<[string, string, boolean]> = [
    ['N6 strict: PowerShell Invoke-WebRequest -OutFile outside its lease', 'Invoke-WebRequest -Uri https://example.invalid/x -OutFile free/ps.txt', true],
    ['N6 strict: PowerShell Invoke-WebRequest -OutFile inside its lease', 'Invoke-WebRequest -Uri https://example.invalid/x -OutFile mine/ps.txt', false],
    ['N6 strict: PowerShell Expand-Archive outside its lease', 'Expand-Archive packs/freepack.zip -DestinationPath free/unpacked', true],
    ['N6 strict: PowerShell Expand-Archive inside its lease', 'Expand-Archive packs/freepack.zip -DestinationPath mine/unpacked', false],
  ]
  for (const [label, command, refuses] of strictJudged) {
    const denial = await door.withActingLeaseHolder('strict-c', () => floor.shellLeaseDenial(command, true, world.root))
    say(`${refuses ? 'refused' : 'passes'} at the floor: ${label}`, refuses ? denial !== null && /only where it holds a lease/.test(denial.message) : denial === null, denial === null ? 'no refusal' : denial.message)
  }
  const strictRuns: Array<[string, string, string[]]> = [
    ['N8 strict: mkdir -p -m inside its own lease', 'mkdir -p -m 0755 mine/sub', ['mine/sub']],
    ['N8 strict: touch -t inside its own lease', 'touch -t 202601010000 mine/a.txt', []],
    ['N8 strict: touch -r with a reference outside its lease', 'touch -r free/x.txt mine/a.txt', []],
    ['N8 strict: touch -d inside its own lease', 'touch -d 2026-01-01T00:00:00 mine/a.txt', []],
    ['N6 strict: curl -o inside its own lease', `curl -s -o mine/dl.txt ${url('y.txt')}`, ['mine/dl.txt']],
    ['N6 strict: curl -O inside its own lease', `cd mine && curl -s -O ${url('y.txt')}`, ['mine/y.txt']],
    ['N3 strict: unzip -j inside its own lease', 'unzip -o -q -j packs/freepack.zip -d mine/flat', ['mine/flat/y.txt']],
    ['X1 strict: patch of a file it holds, the reject file inside its lease', 'patch -s -p1 -r mine/rejects.txt < free/mine.patch', []],
  ]
  for (const [label, command, landed] of strictRuns) {
    const result = await strict.call('Bash', { command })
    const missing = landed.filter(file => !world.has(file))
    say(`runs: ${label}`, !result.isError && missing.length === 0, `missing ${missing.join(',')}; ${result.text}`)
  }
} finally {
  await closeRowWorld(world)
}
done()
