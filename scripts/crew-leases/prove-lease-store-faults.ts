#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, readdirSync, readFileSync, truncateSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { posixFileModesApply } from '../../src/platform/host-os/files.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { armLaneEnvironment, openLaneWorld, type Driven, type Lane, type LaneWorld } from './laneWorld.ts'

armLaneEnvironment()

const WHERE = 'fix: a store that is not a database is set aside by the gate that met it and a fresh one started, every holder is told once that its leases are gone, a strict lane then stops as unowned while a plain session writes on; a busy store is waited for and never recorded as damage; a store the process may not read refuses with the file and the fix (src/crew/leases/gate.ts)'
const STORE = ['.mercury', 'project-leases.sqlite']
const STORAGE_NAMES = new Set(['project-leases.sqlite', 'project-leases.sqlite-journal', 'project-leases.sqlite-wal', 'project-leases.sqlite-shm'])

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
function skip(label: string, why: string): void {
  console.log(`  [SKIP] ${label} — ${why}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the lease store faults proof ran past 240s: a write waited on the store and never returned. ${WHERE}`)
  process.exit(1)
}, 240_000)
watchdog.unref?.()

if (process.argv[2] === '--hold') {
  const { Database } = (await import('bun:sqlite')) as { Database: new (file: string) => { exec(sql: string): unknown; close(): unknown } }
  const db = new Database(process.argv[3]!)
  const mode = process.argv[5] === 'EXCLUSIVE' ? 'EXCLUSIVE' : 'IMMEDIATE'
  db.exec(`PRAGMA busy_timeout = 5000; BEGIN ${mode}`)
  console.log('holding')
  await new Promise(resolve => setTimeout(resolve, Number(process.argv[4])))
  db.exec('COMMIT')
  db.close()
  process.exit(0)
}

const door = await import('../../src/crew/leases/door.ts').catch(() => null)
const worlds: LaneWorld[] = []
let sessions = 0
async function scene(label: string): Promise<{ world: LaneWorld; holder: Lane; plain: Lane; strict: Lane; store: string; edit: (lane: Lane, file: string) => Promise<Driven>; endRuns: () => void }> {
  const world = await openLaneWorld(`crew-lease-store-${label}`, `00000000-0000-4000-8000-0000000c2${String(++sessions).padStart(3, '0')}`, Object.assign({}, ...['held', 'open', 'own'].map(area => ({ [`${area}/file.ts`]: Array.from({ length: 6 }, (_, slot) => `export const ${area}${slot} = 'base'\n`).join('') }))))
  worlds.push(world)
  const used = new Map<string, number>()
  const edit = async (lane: Lane, file: string): Promise<Driven> => {
    const slot = used.get(file) ?? 0
    used.set(file, slot + 1)
    const name = file.split('/')[0]!
    await lane.call('Read', { file_path: join(world.root, file) })
    return lane.call('Edit', { file_path: join(world.root, file), old_string: `${name}${slot} = 'base'`, new_string: `${name}${slot} = '${lane.agentId ?? 'main'}'` })
  }
  const holder = await world.lane('lane-a')
  const plain = await world.lane('lane-b')
  const runs: AbortController[] = []
  if (door !== null) {
    const run = new AbortController()
    runs.push(run)
    door.beginCrewmateProjectLeases('lane-s', run.signal)
    await door.grantLaunchLeases('lane-s', { root: world.root, leases: ['own/'] })
  }
  const strict = await world.lane('lane-s', { crewmate: true })
  await holder.call('mcp__mercury__lease_take', { paths: ['held/'] })
  return { world, holder, plain, strict, store: join(world.root, ...STORE), edit, endRuns: () => runs.forEach(run => run.abort()) }
}
const asideFiles = (world: LaneWorld): string[] => readdirSync(join(world.root, '.mercury')).filter(name => name.includes('project-leases') && !STORAGE_NAMES.has(name))
const tellsOfLoss = (text: string): boolean => /set aside|leases? (it held )?(is|are|were) gone|take (its|their|your|the) leases again/i.test(text)

try {
  check('src/crew/leases/door.ts is there to launch a strict lane with', door !== null, 'the door is absent')

  for (const [label, damage] of [
    ['garbage bytes in the store', (file: string) => writeFileSync(file, Buffer.alloc(4096, 0x5a))],
    ['a store cut short', (file: string) => truncateSync(file, 100)],
  ] as const) {
    console.log(`\n── ${label} ──`)
    const { world, holder, plain, strict, store, edit, endRuns } = await scene(label.includes('garbage') ? 'garbage' : 'truncated')
    const refusedFirst = await edit(plain, 'held/file.ts')
    check('before the damage the lease refuses the other helper', refusedFirst.isError && refusedFirst.text.includes('lane-a'), refusedFirst.text.slice(0, 200))
    const strictFirst = await edit(strict, 'own/file.ts')
    check('and the strict lane writes under its own lease', !strictFirst.isError, strictFirst.text.slice(0, 200))
    damage(store)
    const plainWrite = await edit(plain, 'open/file.ts')
    check('a plain session is not stopped by a damaged store: its write lands', !plainWrite.isError && world.get('open/file.ts').includes("'lane-b'"), plainWrite.text.slice(0, 300))
    const aside = asideFiles(world)
    check('the damaged store is kept beside a fresh one, under a name of its own', aside.length === 1 && existsSync(store), `files beside the store: ${readdirSync(join(world.root, '.mercury')).join(' ')}`)
    const strictAfter = await edit(strict, 'own/file.ts')
    check('a strict lane, whose lease went with the store, is refused until it leases again and is told why', strictAfter.isError && tellsOfLoss(strictAfter.text), strictAfter.text.slice(0, 400))
    const retake = await strict.call('mcp__mercury__lease_take', { paths: ['own/'] })
    const strictRetaken = await edit(strict, 'own/file.ts')
    check('it takes its lease again and writes', /"ok":\s*true/.test(retake.text) && !strictRetaken.isError, `lease_take: ${retake.text.slice(0, 200)}; write: ${strictRetaken.text.slice(0, 200)}`)
    const holderNext = await holder.call('mcp__mercury__lease_list', {})
    const holderWrite = await edit(holder, 'held/file.ts')
    check('the holder whose leases were lost is told on its next lease or write call', tellsOfLoss(holderNext.text) || tellsOfLoss(holderWrite.text), `lease_list: ${holderNext.text.slice(0, 300)}; write: ${holderWrite.text.slice(0, 300)}`)
    const holderAgain = await holder.call('mcp__mercury__lease_list', {})
    check('and is told once, not on every call after', !tellsOfLoss(holderAgain.text), holderAgain.text.slice(0, 300))
    const afterLoss = await edit(plain, 'held/file.ts')
    check('the lost lease no longer refuses anyone', !afterLoss.isError, afterLoss.text.slice(0, 300))
    endRuns()
  }

  console.log('\n── a store held by another process ──')
  {
    const { world, plain, store, edit, endRuns } = await scene('busy')
    const hold = spawn(process.execPath, [import.meta.filename, '--hold', store, '1500'], { stdio: ['ignore', 'pipe', 'inherit'] })
    await once(hold.stdout!, 'data')
    const closed = once(hold, 'close')
    const started = performance.now()
    const waited = await edit(plain, 'open/file.ts')
    const took = performance.now() - started
    await closed
    check('a write that meets a busy store waits for it and lands', !waited.isError && took >= 1000 && world.get('open/file.ts').includes("'lane-b'"), `after ${Math.round(took)} ms: ${waited.text.slice(0, 300)}`)
    check('a busy store is never set aside as damage, and the lease it holds still refuses', asideFiles(world).length === 0 && (await edit(plain, 'held/file.ts')).isError, `files beside the store: ${readdirSync(join(world.root, '.mercury')).join(' ')}`)
    for (const [mode, label] of [['IMMEDIATE', 'a write lock held past the wait'], ['EXCLUSIVE', 'an exclusive lock held past the wait']] as const) {
      const long = spawn(process.execPath, [import.meta.filename, '--hold', store, '240000', mode], { stdio: ['ignore', 'pipe', 'inherit'] })
      await once(long.stdout!, 'data')
      const longClosed = once(long, 'close')
      const beforeLong = world.get('open/file.ts')
      const longStarted = performance.now()
      const patient = await edit(plain, 'open/file.ts')
      const longTook = performance.now() - longStarted
      const holding = long.exitCode === null && long.signalCode === null
      check(`${label} never lets a write through unchecked: the write waits, is refused as store_busy, writes nothing, and sets nothing aside`, holding && patient.isError && longTook >= 2500 && /stayed locked by another process/i.test(patient.text) && /write again/i.test(patient.text) && world.get('open/file.ts') === beforeLong && asideFiles(world).length === 0, `after ${Math.round(longTook)} ms, the lock ${holding ? 'still held' : 'already let go'}: ${patient.text.slice(0, 300)}`)
      long.kill('SIGKILL')
      await longClosed
    }
    const afterwards = await edit(plain, 'open/file.ts')
    check('once the other process is gone writes go on', !afterwards.isError, afterwards.text.slice(0, 300))
    endRuns()
  }

  console.log('\n── a store this process may not read ──')
  if (process.getuid?.() === 0) {
    skip('an unreadable store', 'this process is root, which reads any file')
  } else {
    const { world, plain, store, edit, endRuns } = await scene('unreadable')
    const principal = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${userInfo().username}` : userInfo().username
    if (posixFileModesApply()) chmodSync(store, 0o000)
    else execFileSync('icacls', [store, '/deny', `${principal}:(RD)`], { stdio: 'pipe' })
    try {
      const refused = await edit(plain, 'open/file.ts')
      check('the write is refused, naming the store file and how to mend it', refused.isError && refused.text.includes('project-leases.sqlite') && /permission|chmod|read/i.test(refused.text) && world.get('open/file.ts').includes("open0 = 'base'"), refused.text.slice(0, 400))
      check('an unreadable store is not set aside', asideFiles(world).length === 0, readdirSync(join(world.root, '.mercury')).join(' '))
    } finally {
      if (posixFileModesApply()) chmodSync(store, 0o600)
      else execFileSync('icacls', [store, '/remove:d', principal], { stdio: 'pipe' })
    }
    const mended = await edit(plain, 'open/file.ts')
    check('with its permissions back, writes go on and the lease still stands', !mended.isError && (await edit(plain, 'held/file.ts')).isError && readFileSync(store).length > 0, mended.text.slice(0, 300))
    endRuns()
  }
} finally {
  for (const world of worlds) {
    await world.close()
    removeScratch(world.scratch)
  }
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
