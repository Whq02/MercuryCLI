#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { armLaneEnvironment, openLaneWorld, type Driven, type Lane } from './laneWorld.ts'

armLaneEnvironment()

const SESSION = '00000000-0000-4000-8000-0000000c1b01'
const FAR_SESSION = '00000000-0000-4000-8000-0000000c1b02'
const WHERE = 'fix: the store is keyed by the canonical repository root and repository-relative path (src/crew/leases/store.ts), a refusal is issued only for a holder proven alive at that moment, a release or a death moves the store generation so no gate answers from a stale reading, and transferProjectLeases moves every row in one transaction (src/crew/leases/door.ts)'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 800)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the lease holders proof ran past 240s: a holder process or a lease call never returned; the last section printed above names the step. ${WHERE}`)
  process.exit(1)
}, 240_000)
watchdog.unref?.()

const AREAS = ['far', 'tree', 'dead', 'freed', 'moved', 'kept'] as const
const SLOTS = 6
const slotted = (name: string): string => Array.from({ length: SLOTS }, (_, slot) => `export const ${name}${slot} = 'base'\n`).join('')
const world = await openLaneWorld('crew-lease-holders', SESSION, Object.assign({}, ...AREAS.map(area => ({ [`${area}/file.ts`]: slotted(area), [`${area}/second.ts`]: `export const ${area}Second = 'base'\n` }))))
const abs = (rel: string): string => join(world.root, rel)
const used = new Map<string, number>()

async function edit(lane: Lane, file: string, root = world.root): Promise<Driven> {
  const slot = used.get(file) ?? 0
  used.set(file, slot + 1)
  const name = file.split('/')[0]!
  await lane.call('Read', { file_path: join(root, file) })
  return lane.call('Edit', { file_path: join(root, file), old_string: `${name}${slot} = 'base'`, new_string: `${name}${slot} = '${lane.agentId ?? 'main'}'` })
}
function names(result: Driven, wanted: Record<string, string>): string[] {
  return Object.entries(wanted).filter(([, value]) => !result.text.includes(value)).map(([what, value]) => `${what} ${value}`)
}
async function refusedBy(label: string, result: Driven, changed: string[], wanted: Record<string, string>): Promise<void> {
  const absent = names(result, wanted)
  check(label, result.isError && changed.length === 0 && absent.length === 0, `changed on disk: ${changed.join(', ') || 'nothing'}; the result lacks ${absent.join('; ') || 'nothing'}; it read: ${JSON.stringify(result.text.slice(0, 260))}`)
}

try {
  const lead = await world.lane(undefined)
  const intruder = await world.lane('lane-b')

  console.log('\n── a live holder in another process ──')
  const far = await world.holder({ sessionId: FAR_SESSION, paths: ['far/'] })
  check('another session, in its own process, leases far/ through lease_take', far.took.includes('far/') && !far.took.startsWith('ERROR'), far.took)
  for (const [who, lane] of [['a helper of this session', intruder], ['this session\'s own main agent', lead]] as const) {
    const before = world.snapshot()
    const result = await edit(lane, 'far/file.ts')
    await refusedBy(`${who} is refused under the other process's lease, by its session, agent and pid`, result, world.changedSince(before), { 'the holding session': FAR_SESSION, 'the holding agent': 'main', 'the holding pid': String(far.pid), 'the leased path': 'far/' })
  }

  console.log('\n── one store for every worktree of a repository ──')
  const linked = world.worktree('linked')
  const inTree = await world.holder({ sessionId: FAR_SESSION, agentId: 'tree-lane', paths: ['tree/'], cwd: linked })
  check('a lane working in a linked worktree leases tree/ there', inTree.took.includes('tree/') && !inTree.took.startsWith('ERROR'), inTree.took)
  const beforeTree = world.snapshot()
  await refusedBy('a write to the same repository path in the main checkout is refused by that lease', await edit(intruder, 'tree/file.ts'), world.changedSince(beforeTree), { 'the holding agent': 'tree-lane', 'the holding pid': String(inTree.pid), 'the leased path': 'tree/' })
  const worker = await world.lane('lane-w', { cwd: linked, crewmate: true })
  const farInLinked = await edit(worker, 'far/file.ts', linked)
  check('a write in the linked worktree to a path leased from the main checkout is refused too', farInLinked.isError && farInLinked.text.includes(FAR_SESSION) && farInLinked.text.includes('far/') && world.git('-C', linked, 'status', '--porcelain').trim() === '', `${farInLinked.text.slice(0, 260)}; the worktree's status: ${world.git('-C', linked, 'status', '--porcelain').trim() || 'clean'}`)
  const ownInLinked = await edit(worker, 'kept/file.ts', linked)
  check('the same lane writes an unleased path in its worktree', !ownInLinked.isError && world.git('-C', linked, 'status', '--porcelain').includes('kept/file.ts'), ownInLinked.text.slice(0, 260))

  console.log('\n── a release frees the path at once ──')
  const freed = await world.holder({ sessionId: FAR_SESSION, agentId: 'freed-lane', paths: ['freed/'] })
  const refusedFirst = await edit(intruder, 'freed/file.ts')
  check('the write is refused while the lease stands', refusedFirst.isError && refusedFirst.text.includes('freed-lane'), refusedFirst.text.slice(0, 260))
  const released = await freed.say('release')
  const afterRelease = await edit(intruder, 'freed/file.ts')
  check('the same write lands the moment the holder releases', !released.startsWith('ERROR') && !afterRelease.isError && world.get('freed/file.ts').includes("'lane-b'"), `release: ${released}; write: ${afterRelease.text.slice(0, 260)}`)

  console.log('\n── a holder that died never blocks ──')
  const doomed = await world.holder({ sessionId: FAR_SESSION, agentId: 'doomed-lane', paths: ['dead/'] })
  const whileAlive = await edit(intruder, 'dead/file.ts')
  check('the write is refused while the holder lives', whileAlive.isError && whileAlive.text.includes('doomed-lane'), whileAlive.text.slice(0, 260))
  await doomed.kill()
  const afterDeath = await edit(intruder, 'dead/file.ts')
  check('the same write lands once the holder is killed without releasing', !afterDeath.isError && world.get('dead/file.ts').includes("'lane-b'"), afterDeath.text.slice(0, 260))
  const second = await lead.call('Read', { file_path: abs('dead/second.ts') }).then(() => lead.call('Write', { file_path: abs('dead/second.ts'), content: 'export const deadSecond = \'main\'\n' }))
  check('and so does the main agent\'s, through another tool', !second.isError && world.get('dead/second.ts').includes("'main'"), second.text.slice(0, 260))
  const listed = await lead.call('mcp__mercury__lease_list', {})
  check('the dead holder\'s lease is reaped: lease_list no longer names it', !listed.isError && !listed.text.includes('doomed-lane') && !listed.text.includes(`"pid": ${doomed.pid}`), listed.text.slice(0, 400))

  console.log('\n── a handoff is atomic under a concurrent taker ──')
  const giver = await world.lane('lane-a')
  const took = await giver.call('mcp__mercury__lease_take', { paths: ['moved/', 'kept/second.ts'] })
  check('lane-a leases moved/ and kept/second.ts', !took.isError && took.text.includes('moved/'), took.text.slice(0, 260))
  const stolen = await intruder.call('mcp__mercury__lease_transfer', { paths: ['moved/'], toAgentId: 'lane-b' })
  check('a seat that does not hold a lease cannot hand it to itself', (stolen.isError || /"ok":\s*false/.test(stolen.text)) && !(await lead.call('mcp__mercury__lease_list', { agentId: 'lane-b' })).text.includes('moved/'), stolen.text.slice(0, 300))
  const toNobody = await giver.call('mcp__mercury__lease_transfer', { paths: ['moved/'], toAgentId: 'ghost-lane' })
  check('a handoff to an agent that is not running is refused by name and moves nothing', (toNobody.isError || /"ok":\s*false/.test(toNobody.text)) && toNobody.text.includes('ghost-lane') && (await lead.call('mcp__mercury__lease_list', { agentId: 'lane-a' })).text.includes('moved/'), toNobody.text.slice(0, 300))
  let grabbing = true
  const grabs: Driven[] = []
  const grabber = (async () => {
    while (grabbing) grabs.push(await intruder.call('mcp__mercury__lease_take', { paths: ['moved/'] }))
  })()
  const handed = await giver.call('mcp__mercury__lease_transfer', { paths: ['moved/'], toAgentId: 'main' })
  for (let extra = 0; extra < 20; extra++) grabs.push(await intruder.call('mcp__mercury__lease_take', { paths: ['moved/'] }))
  grabbing = false
  await grabber
  const won = grabs.filter(grab => !grab.isError && /"ok":\s*true/.test(grab.text))
  check('lease_transfer hands moved/ from lane-a to the main agent', !handed.isError && !/"ok":\s*false/.test(handed.text), handed.text.slice(0, 400))
  check(`none of the intruder's ${grabs.length} takes during the handoff won the path`, grabs.length > 20 && won.length === 0, `${won.length} take(s) answered ok: ${won[0]?.text.slice(0, 200)}`)
  check('the handoff answers with an observed lease_handoff record naming the path and both seats', handed.text.includes('lease_handoff') && handed.text.includes('observed') && handed.text.includes('moved/') && handed.text.includes('lane-a') && handed.text.includes('main'), handed.text.slice(0, 500))
  const beforeHandoffWrites = world.snapshot()
  await refusedBy('after the handoff the old holder is refused by the new one', await edit(giver, 'moved/file.ts'), world.changedSince(beforeHandoffWrites), { 'the new holder': 'main', 'the leased path': 'moved/' })
  const newOwner = await edit(lead, 'moved/file.ts')
  check('the new holder writes under the lease it was handed', !newOwner.isError && world.get('moved/file.ts').includes("'main'"), newOwner.text.slice(0, 260))
  await giver.call('Read', { file_path: abs('kept/second.ts') })
  const keptOwner = await giver.call('Edit', { file_path: abs('kept/second.ts'), old_string: "'base'", new_string: "'lane-a'" })
  check('a lease the giver did not hand over is still its own', !keptOwner.isError && world.get('kept/second.ts').includes("'lane-a'"), keptOwner.text.slice(0, 260))
} finally {
  await world.close()
  removeScratch(world.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
