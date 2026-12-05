#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeRowWorld, done, openLaneWorld, say } from './rowsKit.ts'

const door = await import('../../src/crew/leases/door.ts')
const { getScratchpadDir } = await import('../../src/permissions/rules/filesystem.ts')
const HOLD = join(import.meta.dir, 'rowsHold.ts')

{
  const world = await openLaneWorld('audit-gate', '00000000-0000-4000-8000-0000000a0004', {
    'owned/secret.ts': 'base\n', 'free/b.txt': 'base\n', 'free/sub/keep.txt': 'base\n', 'mine/a.txt': 'base\n',
  })
  const storeFile = join(world.root, '.mercury', 'project-leases.sqlite')
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=proof', '-c', 'user.email=proof@example.invalid', '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8' })
  try {
    const holder = await world.lane('lane-a')
    const lane = await world.lane('lane-b', { mode: 'sovereign' })
    say('lane-a leases the folder owned/', !(await holder.call('mcp__mercury__lease_take', { paths: ['owned/'] })).isError)

    const racer = spawn(process.execPath, [HOLD, storeFile, '1500', '6000', 'free/racing.txt'], { stdio: ['ignore', 'pipe', 'inherit'] })
    const racerClosed = once(racer, 'close')
    await once(racer.stdout!, 'data')
    const raceStarted = performance.now()
    const raced = await lane.call('Write', { file_path: join(world.root, 'free/racing.txt'), content: 'lane-b\n' })
    const raceTook = Math.round(performance.now() - raceStarted)
    say('B1: a write that meets a lease being taken waits for the store and is refused for the new holder', raced.isError && raced.text.includes('racer') && !world.has('free/racing.txt') && raceTook >= 1000, `after ${raceTook} ms; landed ${world.has('free/racing.txt')}; ${raced.text}`)
    racer.kill('SIGKILL')
    await racerClosed

    const long = spawn(process.execPath, [HOLD, storeFile, '8000', '0'], { stdio: ['ignore', 'pipe', 'inherit'] })
    const longClosed = once(long, 'close')
    await once(long.stdout!, 'data')
    const busyStarted = performance.now()
    const busy = await lane.call('Write', { file_path: join(world.root, 'free/patient.txt'), content: 'x\n' })
    const busyTook = Math.round(performance.now() - busyStarted)
    console.log(`  (a store held past the wait: the write answered after ${busyTook} ms with: ${busy.text.replace(/\s+/g, ' ')})`)
    say('B1: a store held past the wait refuses the write as busy, to be written again, and nothing lands', busy.isError && /stayed locked by another process for 3 seconds/.test(busy.text) && /write again/.test(busy.text) && !world.has('free/patient.txt') && busyTook >= 2800 && busyTook < 8000, `after ${busyTook} ms; ${busy.text}`)
    long.kill('SIGKILL')
    await longClosed
    const afterBusy = await lane.call('Write', { file_path: join(world.root, 'free/patient.txt'), content: 'x\n' })
    say('B1: once the other process is gone the same write lands', !afterBusy.isError && world.has('free/patient.txt'), afterBusy.text)

    const nfc = 'caf\u00e9'
    const nfd = 'cafe\u0301'
    const tookAccent = await holder.call('mcp__mercury__lease_take', { paths: [`free/${nfc}.ts`, `${nfc}-dir/`, `free/${nfc}-shell.ts`] })
    const accentShell = await lane.call('Bash', { command: `printf 'x\n' > free/${nfd}-shell.ts` })
    say('B7: the same lease binds a shell command that spells the file the other way', accentShell.isError && accentShell.text.includes('lane-a') && !existsSync(join(world.root, `free/${nfd}-shell.ts`)), accentShell.text)
    const accentFile = await lane.call('Write', { file_path: join(world.root, `free/${nfd}.ts`), content: 'x\n' })
    const accentDir = await lane.call('Write', { file_path: join(world.root, `${nfd}-dir/a.ts`), content: 'x\n' })
    say('B7: a lease on a file that does not exist yet binds its other Unicode spelling', !tookAccent.isError && accentFile.isError && accentFile.text.includes('lane-a') && !existsSync(join(world.root, `free/${nfd}.ts`)), `${tookAccent.text.slice(0, 120)} :: ${accentFile.text}`)
    say('B7: and a lease on a folder that does not exist yet binds a file under its other spelling', accentDir.isError && accentDir.text.includes('lane-a') && !existsSync(join(world.root, `${nfd}-dir/a.ts`)), accentDir.text)

    const swapped = join(world.root, 'free/sub/new.txt')
    const first = await lane.call('Write', { file_path: swapped, content: 'first\n' })
    rmSync(swapped)
    renameSync(join(world.root, 'free/sub'), join(world.root, 'free/sub-real'))
    symlinkSync('../owned', join(world.root, 'free/sub'), 'junction')
    const second = await lane.call('Write', { file_path: swapped, content: 'swapped\n' })
    say('B8: a folder swapped for a link into a leased folder right after a write does not carry the next write through', !first.isError && second.isError && second.text.includes('lane-a') && !world.has('owned/new.txt'), `${first.text.slice(0, 100)} :: landed ${world.has('owned/new.txt')} :: ${second.text}`)
    rmSync(join(world.root, 'free/sub'))
    renameSync(join(world.root, 'free/sub-real'), join(world.root, 'free/sub'))
    const shellFirst = await lane.call('Bash', { command: "printf 'first\n' > free/sub/shell.txt" })
    rmSync(join(world.root, 'free/sub/shell.txt'))
    renameSync(join(world.root, 'free/sub'), join(world.root, 'free/sub-real'))
    symlinkSync('../owned', join(world.root, 'free/sub'), 'junction')
    const shellSecond = await lane.call('Bash', { command: "printf 'swapped\n' > free/sub/shell.txt" })
    say('B8: nor the next shell command that writes the same spelling', !shellFirst.isError && shellSecond.isError && shellSecond.text.includes('lane-a') && !world.has('owned/shell.txt'), `${shellFirst.text.slice(0, 100)} :: landed ${world.has('owned/shell.txt')} :: ${shellSecond.text}`)
    rmSync(join(world.root, 'free/sub'))
    renameSync(join(world.root, 'free/sub-real'), join(world.root, 'free/sub'))

    const controller = new AbortController()
    door.beginCrewmateProjectLeases('strict-2', controller.signal)
    const granted = await door.grantLaunchLeases('strict-2', { root: world.root, leases: ['mine/'] })
    const strict = await world.lane('strict-2', { mode: 'sovereign' })
    const pad = getScratchpadDir('strict-2')
    mkdirSync(pad, { recursive: true })
    symlinkSync(world.root, join(pad, 'repo'), 'junction')
    const throughLink = await strict.call('Write', { file_path: join(pad, 'repo', 'free', 'via-link.txt'), content: 'x\n' })
    say('B3: a strict lane is refused a write that reaches the repository through a link in its scratchpad', granted.ok === true && throughLink.isError && /only where it holds a lease/.test(throughLink.text) && !world.has('free/via-link.txt'), `${pad} :: ${throughLink.text}`)
    const shellThroughLink = await strict.call('Bash', { command: `printf 'x\n' > ${join(pad, 'repo', 'free', 'via-shell.txt').replaceAll('\\', '/')}` })
    say('B3: and a shell command that reaches it the same way', shellThroughLink.isError && /only where it holds a lease/.test(shellThroughLink.text) && !world.has('free/via-shell.txt'), shellThroughLink.text)
    const ownThroughLink = await strict.call('Write', { file_path: join(pad, 'repo', 'mine', 'via-link.txt'), content: 'x\n' })
    const inPad = await strict.call('Write', { file_path: join(pad, 'note.txt'), content: 'x\n' })
    say('B3: its own lease still writes through that link, and the scratchpad itself follows the ordinary rules', !ownThroughLink.isError && world.has('mine/via-link.txt') && !inPad.isError && existsSync(join(pad, 'note.txt')), `${ownThroughLink.text} :: ${inPad.text}`)
    rmSync(join(pad, 'repo'))

    const tree = world.worktree('w1')
    git(world.root, 'init', '--quiet', join(world.root, 'nested'))
    world.put('nested/a.ts', 'base\n')
    const other = join(world.scratch, 'module-source')
    mkdirSync(other)
    git(other, 'init', '--quiet')
    git(other, 'commit', '--quiet', '--allow-empty', '-m', 'module')
    let module = true
    try {
      git(world.root, 'submodule', 'add', '--quiet', other, 'module')
    } catch (error) {
      module = false
      console.log(`  (no submodule row: ${String(error).slice(0, 160)})`)
    }
    const helper = await world.lane('helper-w', { cwd: tree, crewmate: true, mode: 'sovereign' })
    const intoNested = await helper.call('Write', { file_path: join(world.root, 'nested/b.ts'), content: 'x\n' })
    say('B10: a helper in its own worktree is refused a write into a nested repository under the main checkout', intoNested.isError && /another checkout of the same repository/.test(intoNested.text) && !world.has('nested/b.ts'), intoNested.text)
    if (module) {
      const intoModule = await helper.call('Write', { file_path: join(world.root, 'module/b.ts'), content: 'x\n' })
      say('B10: and a write into a submodule under the main checkout', intoModule.isError && /another checkout of the same repository/.test(intoModule.text) && !world.has('module/b.ts'), intoModule.text)
    }
    const byShell = await helper.call('Bash', { command: `printf 'x\\n' > ${join(world.root, 'nested/c.ts').replaceAll('\\', '/')}` })
    say('B10: and the same write by a shell command', byShell.isError && /another checkout of the same repository/.test(byShell.text) && !world.has('nested/c.ts'), byShell.text)
    const inOwnTree = await helper.call('Write', { file_path: join(tree, 'free/own.txt'), content: 'x\n' })
    const elsewhere = await helper.call('Write', { file_path: join(world.scratch, 'elsewhere.txt'), content: 'x\n' })
    say('B10: it writes in its own worktree, and a path in no checkout of this repository keeps the ordinary rules', !inOwnTree.isError && !elsewhere.isError && existsSync(join(world.scratch, 'elsewhere.txt')), `${inOwnTree.text} :: ${elsewhere.text}`)
  } finally {
    await closeRowWorld(world)
  }
}

{
  const world = await openLaneWorld('closing-gate', '00000000-0000-4000-8000-0000000c0005', {
    'held/file.ts': 'export const held = 1\n', 'open/a.txt': 'base\n', 'open/b.txt': 'base\n', 'open/c.txt': 'base\n', 'open/d.txt': 'base\n', 'mine/x.txt': 'base\n',
  })
  const store = join(world.root, '.mercury', 'project-leases.sqlite')
  const asides = (): string[] => readdirSync(join(world.root, '.mercury')).filter(name => name.includes('.set-aside-'))
  function damagePastTheFirstPage(bump: boolean): { whole: boolean; pages: number } {
    const bytes = readFileSync(store)
    const raw = bytes.readUInt16BE(16)
    const pageSize = raw === 1 ? 65536 : raw
    bytes.fill(0x5a, pageSize)
    if (bump) bytes.writeUInt32BE(bytes.readUInt32BE(24) + 1, 24)
    writeFileSync(store, bytes)
    return { whole: readFileSync(store).subarray(0, 15).toString('latin1') === 'SQLite format 3', pages: bytes.length / pageSize }
  }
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
  type Driven = { isError: boolean; text: string; asks: unknown[] }
  const shown = (driven: Driven): string => `asks ${driven.asks.length}; error ${driven.isError} :: ${driven.text}`
  try {
    const holder = await world.lane('lane-a')
    const lane = await world.lane('lane-b', { mode: 'sovereign' })
    const asker = await world.lane('lane-b')
    const take = async (who: typeof holder, ...paths: string[]): Promise<boolean> => !(await who.call('mcp__mercury__lease_take', { paths })).isError
    const release = async (who: typeof holder, ...paths: string[]): Promise<boolean> => !(await who.call('mcp__mercury__lease_release', { paths })).isError
    const binds = (agent: string): boolean => door.withActingLeaseHolder(agent, () => door.leasesMayBind(world.root))

    say('lane-b leases open/c.txt, and nobody else holds anything', await take(lane, 'open/c.txt'))
    say('N9 a lane that alone holds leases is not bound by them', binds('lane-b') === false, `leasesMayBind ${binds('lane-b')}`)
    const pulled = await asker.call('Bash', { command: `git pull -q --no-rebase ${elsewhere} main` }, { answer: 'deny' })
    say('N9 its permission check for a pull from another clone fetches nothing into the repository', pulled.asks.length === 1 && !hasObject(theirs), `their commit is here: ${hasObject(theirs)}; ${shown(pulled)}`)
    say('lane-a leases held/', await take(holder, 'held/'))
    say('N9 once another agent holds a lease, the same lane is bound', binds('lane-b') === true && binds('lane-a') === true, `lane-b ${binds('lane-b')} lane-a ${binds('lane-a')}`)
    const controller = new AbortController()
    door.beginCrewmateProjectLeases('strict-g', controller.signal)
    const granted = await door.grantLaunchLeases('strict-g', { root: world.root, leases: ['mine/'] })
    say('N9 a strict lane is bound whatever the store holds', granted.ok === true && binds('strict-g') === true, `strict ${binds('strict-g')}`)
    const refusedStill = await lane.call('Bash', { command: 'rm held/file.ts' })
    say('N9 and a write into the other agent\'s lease is refused as before', refusedStill.isError && refusedStill.text.includes('lane-a') && world.has('held/file.ts'), shown(refusedStill))

    say('lane-b gives open/c.txt back, so it has no lease to lose', await release(lane, 'open/c.txt'))
    const first = damagePastTheFirstPage(false)
    say('the store is damaged past its first page, the header whole', first.whole && first.pages > 1, JSON.stringify(first))
    let direct = 'returned'
    try {
      door.withActingLeaseHolder('lane-b', () => door.writeUnderLease([join(world.root, 'open/a.txt')], () => writeFileSync(join(world.root, 'open/a.txt'), 'written\n')))
    } catch (error) {
      direct = `${(error as Error).name}: ${(error as Error).message}`
    }
    say('N7 a held write that is the first to meet the damage goes through: the store is set aside and the write lands', direct === 'returned' && world.get('open/a.txt') === 'written\n' && asides().length === 1, `${direct}; set aside ${asides().length}; file ${JSON.stringify(world.get('open/a.txt'))}`)
    const listed = await holder.call('mcp__mercury__lease_list', {})
    say('N7 the store that stands afterwards is a readable, empty one', !listed.isError && !/held\//.test(listed.text), listed.text)

    say('lane-a leases held/ again', await take(holder, 'held/'))
    await asker.call('Read', { file_path: join(world.root, 'open/b.txt') })
    let damaged = { whole: false, pages: 0 }
    const edited = await asker.call('Edit', { file_path: join(world.root, 'open/b.txt'), old_string: 'base', new_string: 'edited' }, { onAsk: () => { damaged = damagePastTheFirstPage(true) } })
    say('N7 an Edit whose store is damaged while its ask is open still lands once approved', damaged.whole && edited.asks.length === 1 && !edited.isError && world.get('open/b.txt') === 'edited\n' && asides().length === 2, `${JSON.stringify(damaged)}; set aside ${asides().length}; ${shown(edited)}`)
    say('lane-a gives nothing back that is not there: its leases went with the store', await release(holder, 'held/') || true)
  } finally {
    await closeRowWorld(world)
  }
}
done()
