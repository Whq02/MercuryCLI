#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { armLaneEnvironment, openLaneWorld, type Driven, type Lane } from './laneWorld.ts'

armLaneEnvironment()

const SESSION = '00000000-0000-4000-8000-0000000c1f01'
const WHERE = 'fix: a lane launched with leases is strict unless it says otherwise — grantLaunchLeases in src/crew/leases/store.ts marks the run, and the gates refuse (kind unowned) a write inside the repository that no lease of the acting holder covers, in file tools (src/permissions/rules/filesystem.ts) and in the shell (src/tools/shell/leaseTargets.ts); paths outside the repository keep the ordinary rules'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 800)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the strict lease proof ran past 240s. ${WHERE}`)
  process.exit(1)
}, 240_000)
watchdog.unref?.()

const AREAS = ['mine', 'elsewhere', 'loose', 'theirs']
const world = await openLaneWorld('crew-lease-strict', SESSION, Object.assign({}, ...AREAS.map(area => ({ [`${area}/file.ts`]: Array.from({ length: 6 }, (_, slot) => `export const ${area}${slot} = 'base'\n`).join(''), [`${area}/shell.txt`]: 'base\n' }))))
const door = await import('../../src/crew/leases/door.ts').catch(() => null)
const used = new Map<string, number>()
async function edit(lane: Lane, file: string): Promise<Driven> {
  const slot = used.get(file) ?? 0
  used.set(file, slot + 1)
  const name = file.split('/')[0]!
  await lane.call('Read', { file_path: join(world.root, file) })
  return lane.call('Edit', { file_path: join(world.root, file), old_string: `${name}${slot} = 'base'`, new_string: `${name}${slot} = '${lane.agentId}'` })
}
const runs: AbortController[] = []
async function launch(agentId: string, launchLeases: { leases?: string[]; strict_leases?: boolean; seat?: string }): Promise<{ ok: boolean; strict?: boolean; message?: string }> {
  if (door === null) return { ok: false, message: 'src/crew/leases/door.ts is absent' }
  const run = new AbortController()
  runs.push(run)
  door.beginCrewmateProjectLeases(agentId, run.signal)
  return door.grantLaunchLeases(agentId, { root: world.root, ...launchLeases })
}

try {
  check('src/crew/leases/door.ts exports beginCrewmateProjectLeases and grantLaunchLeases', door !== null && typeof door.grantLaunchLeases === 'function', 'the door or the function is absent')

  console.log('\n── a lane launched with leases writes only where it holds one ──')
  const granted = await launch('lane-s', { leases: ['mine/'], seat: 'builder-one' })
  check('the launch\'s leases are granted and the lane is strict without being told', granted.ok && granted.strict === true, JSON.stringify(granted))
  const strict = await world.lane('lane-s', { crewmate: true })
  const inside = await edit(strict, 'mine/file.ts')
  check('it writes under its own lease', !inside.isError && world.get('mine/file.ts').includes("'lane-s'"), inside.text.slice(0, 240))
  const before = world.snapshot()
  const outside = await edit(strict, 'elsewhere/file.ts')
  check('its write to an unleased path of the repository is refused: no byte changes, no ask is raised, and the refusal says the path is not its own and to lease it first', outside.isError && outside.asks.length === 0 && world.changedSince(before).length === 0 && outside.text.includes('elsewhere/file.ts') && /lease_take|lease it|take a lease|leases? (that )?cover/i.test(outside.text), `asks ${outside.asks.length}; changed ${world.changedSince(before).join(', ') || 'nothing'}; it read: ${JSON.stringify(outside.text.slice(0, 300))}`)
  const shellOutside = await strict.call('Bash', { command: "printf 'x\\n' > elsewhere/shell.txt" })
  check('the same holds for a shell redirect', shellOutside.isError && world.get('elsewhere/shell.txt') === 'base\n' && shellOutside.text.includes('elsewhere/'), shellOutside.text.slice(0, 300))
  const shellInside = await strict.call('Bash', { command: "printf 'x\\n' > mine/shell.txt" })
  check('and its shell writes under its own lease', !shellInside.isError && world.get('mine/shell.txt') === 'x\n', shellInside.text.slice(0, 300))
  const outsideRepository = join(world.scratch, 'beside-the-repository')
  mkdirSync(outsideRepository)
  const beyond = await strict.call('Write', { file_path: join(outsideRepository, 'note.txt'), content: 'outside the repository\n' })
  check('a path outside the repository keeps the ordinary rules: asked for, then written', !beyond.isError && beyond.asks.length > 0, `asks ${beyond.asks.length}; ${beyond.text.slice(0, 240)}`)
  const took = await strict.call('mcp__mercury__lease_take', { paths: ['elsewhere/'] })
  const recovered = await edit(strict, 'elsewhere/file.ts')
  check('one turn recovers: the lane leases the path it was refused, and the same write lands', !took.isError && /"ok":\s*true/.test(took.text) && !recovered.isError && world.get('elsewhere/file.ts').includes("'lane-s'"), `lease_take: ${took.text.slice(0, 200)}; write: ${recovered.text.slice(0, 200)}`)

  console.log('\n── who is refused, and under what name ──')
  const other = await world.lane('lane-o')
  const beforeOther = world.snapshot()
  const intrusion = await edit(other, 'mine/file.ts')
  check('another helper is refused under the launch\'s lease, and the refusal names the seat the lane was launched as', intrusion.isError && world.changedSince(beforeOther).length === 0 && intrusion.text.includes('builder-one') && intrusion.text.includes('mine/'), intrusion.text.slice(0, 300))
  const second = await launch('lane-x', { leases: ['mine/'] })
  check('a second launch that asks for a path the first holds is not granted, and is told who holds it', !second.ok && String(second.message).includes('mine/') && (String(second.message).includes('builder-one') || String(second.message).includes('lane-s')), JSON.stringify(second))

  console.log('\n── strict can be lifted, and a lane with no leases is not strict ──')
  const lifted = await launch('lane-l', { leases: ['loose/'], strict_leases: false })
  const loose = await world.lane('lane-l', { crewmate: true })
  const looseElsewhere = await loose.call('Bash', { command: "printf 'by lane-l\\n' > theirs/shell.txt" })
  check('strict_leases: false keeps the lease and lets the lane write unleased paths', lifted.ok && lifted.strict === false && !looseElsewhere.isError && world.get('theirs/shell.txt') === 'by lane-l\n', `${JSON.stringify(lifted)}; ${looseElsewhere.text.slice(0, 200)}`)
  const plain = await launch('lane-p', {})
  const unbound = await world.lane('lane-p', { crewmate: true })
  const plainWrite = await edit(unbound, 'theirs/file.ts')
  check('a launch with no leases is not strict and writes as in 1.1.2', plain.ok && plain.strict === false && !plainWrite.isError && world.get('theirs/file.ts').includes("'lane-p'"), `${JSON.stringify(plain)}; ${plainWrite.text.slice(0, 200)}`)
  const mainAgent = await world.lane(undefined)
  const mainWrite = await mainAgent.call('Bash', { command: "printf 'by main\\n' >> theirs/shell.txt" })
  check('the session\'s main agent, which was launched with nothing, is not strict either', !mainWrite.isError && world.get('theirs/shell.txt').includes('by main'), mainWrite.text.slice(0, 200))

  console.log('\n── leases end with the lane ──')
  runs[0]!.abort()
  let listedAfter = await other.call('mcp__mercury__lease_list', {})
  for (let waited = 0; listedAfter.text.includes('mine/') && waited < 5000; waited += 25) {
    await new Promise(resolve => setTimeout(resolve, 25))
    listedAfter = await other.call('mcp__mercury__lease_list', {})
  }
  const afterRun = await edit(other, 'mine/file.ts')
  check('when the strict lane\'s run ends its leases end with it, and the other helper\'s write lands', !listedAfter.text.includes('mine/') && !afterRun.isError && world.get('mine/file.ts').includes("'lane-o'"), `lease_list: ${listedAfter.text.slice(0, 200)}; edit: ${afterRun.text.slice(0, 300)}`)
} finally {
  for (const run of runs) run.abort()
  await world.close()
  removeScratch(world.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
