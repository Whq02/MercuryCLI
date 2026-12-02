#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeRowWorld, done, openLaneWorld, say } from './rowsKit.ts'

const door = await import('../../src/crew/leases/door.ts')
const storeMod = await import('../../src/crew/leases/store.ts')
const state = await import('../../src/boot/process-state/processState.ts')

{
  const world = await openLaneWorld('audit-store', '00000000-0000-4000-8000-0000000a0001', { 'owned/a.txt': 'base\n', 'free/b.txt': 'base\n' })
  const storeFile = join(world.root, '.mercury', 'project-leases.sqlite')
  const CLEAN = ['git', 'clean', '-fdxq'].join(' ')
  try {
    const controller = new AbortController()
    const end = door.beginCrewmateProjectLeases('helper-1', controller.signal)
    const granted = await door.grantLaunchLeases('helper-1', { root: world.root })
    say('B9: a launch with no leases is granted', granted.ok === true, JSON.stringify(granted))
    await door.settleLaneLeases(world.root, 'helper-1')
    await end()
    say('B9: after a plain helper run and its settle, no lease store exists', !existsSync(storeFile), `found ${storeFile}`)
    say('B9: and no .mercury folder was made for it', !existsSync(join(world.root, '.mercury')), readdirSync(world.root).join(','))
    const listed = await door.listProjectLeases(world.root)
    const described = await door.describeProjectLeases(world.root)
    const released = await door.releaseProjectLeases(world.root)
    const refusal = await door.projectLeaseRefusal(world.root, ['owned/a.txt'])
    say('B9: list, describe, release and the refusal test answer empty with no store', listed.length === 0 && described.total === 0 && released.released === 0 && refusal === null, JSON.stringify({ listed, described, released, refusal }))
    say('B9: and none of them made the store', !existsSync(storeFile), `found ${storeFile}`)
    const main = await world.lane(undefined)
    const viaTool = await main.call('mcp__mercury__lease_list', {})
    say('B9: lease_list through the tool makes no store either', !viaTool.isError && !existsSync(storeFile), viaTool.text)
    const freed = await main.call('mcp__mercury__lease_release', {})
    say('B9: lease_release through the tool makes no store either', !freed.isError && !existsSync(storeFile), freed.text)

    const holder = await world.lane('lane-a')
    const took = await holder.call('mcp__mercury__lease_take', { paths: ['owned/'] })
    say('lane-a leases owned/', !took.isError && existsSync(storeFile), took.text)
    const lane = await world.lane('lane-b', { mode: 'sovereign' })

    const beforeStore = world.snapshot()
    const atDoor = door.withActingLeaseHolder('lane-b', () => door.leaseRefusalFor(world.root, [storeFile]))
    say('B2: the door refuses a write onto the lease store while another holder has a lease in it', atDoor !== null && atDoor.message.includes('lane-a') && atDoor.message.includes('lease store'), JSON.stringify(atDoor))
    const journal = await lane.call('Write', { file_path: `${storeFile}-journal`, content: 'not a journal\n' })
    say('B2: Write of a journal beside the store is refused the same way', journal.isError && journal.text.includes('lane-a') && !existsSync(`${storeFile}-journal`), journal.text)
    const stillHeld = await lane.call('Write', { file_path: join(world.root, 'owned/a.txt'), content: 'taken\n' })
    say('B2: and the lease still binds afterwards', stillHeld.isError && stillHeld.text.includes('lane-a') && world.get('owned/a.txt') === 'base\n', `${stillHeld.text} :: ${world.get('owned/a.txt')}`)
    const removed = await lane.call('Bash', { command: 'rm -f .mercury/project-leases.sqlite' })
    say('B2: rm of the lease store by a shell command is refused the same way', removed.isError && removed.text.includes('lane-a') && existsSync(storeFile), removed.text)
    const wiped = await lane.call('Bash', { command: 'rm -rf .mercury' })
    say('B2: rm -rf of the folder that holds the store is refused', wiped.isError && wiped.text.includes('lane-a') && existsSync(storeFile), wiped.text)
    const cleaned = await lane.call('Bash', { command: CLEAN })
    say('B2: git clean -x, which would delete the ignored store, is refused', cleaned.isError && cleaned.text.includes('lane-a') && existsSync(storeFile), cleaned.text)
    const listing = await lane.call('Bash', { command: 'ls -la .mercury && wc -c .mercury/project-leases.sqlite' })
    say('B2: looking at the store and its folder is not refused', !listing.isError, listing.text)
    const beside = await lane.call('Write', { file_path: join(world.root, '.mercury', 'notes.md'), content: 'a note\n' })
    say('B2: another file in the folder that holds the store is not refused', !beside.isError, beside.text)
    say('B2: nothing else changed in the tree', world.changedSince(beforeStore).every(file => file === '.mercury/notes.md'), world.changedSince(beforeStore).join(','))
    const ownStore = await holder.call('mcp__mercury__lease_release', {})
    const mine = await lane.call('Bash', { command: 'rm -f .mercury/project-leases.sqlite' })
    say('B2: with no other holder left, removing the store is not refused', !ownStore.isError && !mine.isError, `${ownStore.text} :: ${mine.text}`)

    const again = await holder.call('mcp__mercury__lease_take', { paths: ['owned/'] })
    say('lane-a leases owned/ again', !again.isError, again.text)
    writeFileSync(storeFile, 'this is not a database, it is damage\n')
    const afterDamage = await holder.call('mcp__mercury__lease_take', { paths: ['owned/'] })
    say('B13: lease_take on a damaged store sets it aside and takes the lease in a new one', !afterDamage.isError && readdirSync(join(world.root, '.mercury')).some(name => name.includes('set-aside')), `${afterDamage.text} :: ${readdirSync(join(world.root, '.mercury')).join(',')}`)
    writeFileSync(storeFile, 'damage again\n')
    const listedDamaged = await lane.call('mcp__mercury__lease_list', {})
    say('B13: lease_list on a damaged store answers, it does not throw a database error', !listedDamaged.isError && !/not a database|malformed/i.test(listedDamaged.text), listedDamaged.text)
    const named = await holder.call('mcp__mercury__lease_take', { paths: ['free/malformed-not-a-database.txt'] })
    const asides = readdirSync(join(world.root, '.mercury')).filter(name => name.includes('set-aside')).length
    const refusedByName = await lane.call('mcp__mercury__lease_take', { paths: ['free/malformed-not-a-database.txt'] })
    const asidesAfter = readdirSync(join(world.root, '.mercury')).filter(name => name.includes('set-aside')).length
    say('B13: a refusal whose text names a path spelled like damage sets no store aside', !named.isError && /malformed-not-a-database/.test(refusedByName.text) && /lane-a/.test(refusedByName.text) && asidesAfter === asides, `${named.isError} ${refusedByName.isError} ${asides}->${asidesAfter} :: ${refusedByName.text}`)

    const c3 = await world.lane('lane-c', { mode: 'sovereign' })
    const c3took = await c3.call('mcp__mercury__lease_take', { paths: ['free/b.txt'] })
    const c3gave = await c3.call('mcp__mercury__lease_release', {})
    writeFileSync(storeFile, 'damage a third time\n')
    const trigger = await lane.call('Write', { file_path: join(world.root, 'free/other.txt'), content: 'x\n' })
    const c3write = await c3.call('Write', { file_path: join(world.root, 'free/c3.txt'), content: 'x\n' })
    say('C3: an agent that released every lease is not held back for leases lost in a later set-aside', !c3took.isError && !c3gave.isError && !c3write.isError, `${c3write.text} (trigger: ${trigger.text.slice(0, 120)})`)
  } finally {
    await closeRowWorld(world)
  }
}

{
  const FIRST = '00000000-0000-4000-8000-0000000c0006'
  const SECOND = '00000000-0000-4000-8000-0000000c0007'
  const world = await openLaneWorld('closing-store', FIRST, { 'open/a.txt': 'base\n', 'open/b.txt': 'base\n' })
  const settled = async (test: () => Promise<boolean>): Promise<boolean> => {
    for (let turn = 0; turn < 60; turn++) {
      if (await test()) return true
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    return false
  }
  type Driven = { isError: boolean; text: string; asks: unknown[] }
  const shown = (driven: Driven): string => `asks ${driven.asks.length}; error ${driven.isError} :: ${driven.text}`
  try {
    const laneA = await world.lane('lane-a', { mode: 'sovereign' })
    const laneB = await world.lane('lane-b', { mode: 'sovereign' })
    say('in the first session lane-b leases open/a.txt', !(await laneB.call('mcp__mercury__lease_take', { paths: ['open/a.txt'] })).isError)
    const first = door.projectLeaseHolder('lane-b')
    say('the store remembers that holder', storeMod.leaseHolderSince(world.root, first) !== undefined && first.sessionId === FIRST, JSON.stringify(first))

    state.switchSession(SECOND as never, world.root)
    const gone = await settled(async () => !(await door.listProjectLeases(world.root)).some((lease: { holder: { sessionId: string } }) => lease.holder.sessionId === FIRST))
    say('after a switch to a second session the first session\'s lease leaves the store', gone)
    const forgotten = await settled(async () => storeMod.leaseHolderSince(world.root, first) === undefined)
    say('S3 and the first session\'s holder is no longer remembered', forgotten, `since ${String(storeMod.leaseHolderSince(world.root, first))}`)
    const other = await laneA.call('Bash', { command: "printf 'second\\n' > open/a.txt" })
    say('in the second session another agent writes the path freely', !other.isError && world.get('open/a.txt') === 'second\n', shown(other))

    state.switchSession(FIRST as never, world.root)
    const again = await laneB.call('mcp__mercury__lease_take', { paths: ['open/a.txt'] })
    say('back in the first session lane-b can take the path again', !again.isError, again.text)
    say('S3 its holder is live, not held for ended', storeMod.leaseHolderEndedHere(world.root, first) === false && storeMod.leaseHolderSince(world.root, first) !== undefined, `ended ${String(storeMod.leaseHolderEndedHere(world.root, first))}`)
    const refused = await laneA.call('Bash', { command: "printf 'third\\n' > open/a.txt" })
    say('and its lease binds: another agent is refused the path', refused.isError && refused.text.includes('lane-b') && world.get('open/a.txt') === 'second\n', shown(refused))

    state.switchSession(SECOND as never, world.root)
    const goneAgain = await settled(async () => (await door.listProjectLeases(world.root)).length === 0 && storeMod.leaseHolderSince(world.root, first) === undefined)
    say('S3 a second switch away releases and forgets it again', goneAgain, `since ${String(storeMod.leaseHolderSince(world.root, first))}`)
    state.switchSession(FIRST as never, world.root)
  } finally {
    await closeRowWorld(world)
  }
}
done()
