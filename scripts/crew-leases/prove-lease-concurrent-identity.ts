#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { armLaneEnvironment, openLaneWorld, type Driven } from './laneWorld.ts'

armLaneEnvironment()

const SESSION = '00000000-0000-4000-8000-0000000c1a11'
const LANES = ['lane-a', 'lane-b', 'lane-c', 'lane-d']
const ROUNDS = 12
const WHERE = 'fix: the acting holder of a lease call is the agent whose tool call it is, however many agents of one process call at once — the holder set in runToolUse (src/engine/tool-dispatch/toolExecution.ts) must reach the in-process mercury server\'s handler for that very call (src/integrations/mcp/mercuryServer.ts, src/integrations/mcp/client.ts), not whichever call the transport served last'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the concurrent identity proof ran past 240s. ${WHERE}`)
  process.exit(1)
}, 240_000)
watchdog.unref?.()

const files = Object.assign({}, ...LANES.flatMap(lane => Array.from({ length: ROUNDS }, (_, round) => ({ [`${lane}/file-${round}.ts`]: `export const value = 'base'\n` }))))
const world = await openLaneWorld('crew-lease-identity', SESSION, files)
const holdersIn = (text: string): string[] => [...text.matchAll(/"agentId":\s*"([^"]+)"/g)].map(match => match[1]!)

try {
  const lanes = await Promise.all(LANES.map(agentId => world.lane(agentId)))

  console.log('\n── four agents of one process take leases at the same moment ──')
  const takes: Array<{ lane: string; path: string; result: Driven }> = []
  await Promise.all(lanes.map(async lane => {
    for (let round = 0; round < ROUNDS; round++) {
      const path = `${lane.agentId}/file-${round}.ts`
      takes.push({ lane: lane.agentId!, path, result: await lane.call('mcp__mercury__lease_take', { paths: [path] }) })
    }
  }))
  const misheld = takes.filter(take => take.result.isError || holdersIn(take.result.text).some(holder => holder !== take.lane))
  check(`each of the ${takes.length} takes is granted to the agent that called it`, misheld.length === 0, `${misheld.length} take(s) answered for another agent, e.g. ${misheld[0]?.lane} took ${misheld[0]?.path} and was answered: ${misheld[0]?.result.text.slice(0, 260)}`)
  const main = await world.lane(undefined)
  const wrongRows: string[] = []
  for (const lane of LANES) {
    const listed = await main.call('mcp__mercury__lease_list', { agentId: lane })
    const paths = [...listed.text.matchAll(/"path":\s*"([^"]+)"/g)].map(match => match[1]!)
    for (const path of paths) if (!path.startsWith(`${lane}/`)) wrongRows.push(`${lane} holds ${path}`)
    if (paths.filter(path => path.startsWith(`${lane}/`)).length !== ROUNDS) wrongRows.push(`${lane} holds ${paths.filter(path => path.startsWith(`${lane}/`)).length} of its ${ROUNDS} paths`)
  }
  check('the store holds every path under the agent that asked for it and no other', wrongRows.length === 0, wrongRows.slice(0, 8).join('; '))

  console.log('\n── and write at the same moment ──')
  const writes: Array<{ lane: string; target: string; own: boolean; result: Driven }> = []
  await Promise.all(lanes.map(async (lane, at) => {
    for (let round = 0; round < ROUNDS; round++) {
      const own = round % 2 === 0
      const owner = own ? lane.agentId! : LANES[(at + 1) % LANES.length]!
      const target = `${owner}/file-${round}.ts`
      await lane.call('Read', { file_path: join(world.root, target) })
      writes.push({ lane: lane.agentId!, target, own, result: await lane.call('Edit', { file_path: join(world.root, target), old_string: "'base'", new_string: `'${lane.agentId}'` }) })
    }
  }))
  const wronglyRefused = writes.filter(write => write.own && write.result.isError)
  const wronglyLanded = writes.filter(write => !write.own && (!write.result.isError || !world.get(write.target).includes("'base'")))
  check('every write an agent made under its own lease landed', wronglyRefused.length === 0, `${wronglyRefused.length} refused, e.g. ${wronglyRefused[0]?.lane} on ${wronglyRefused[0]?.target}: ${wronglyRefused[0]?.result.text.slice(0, 260)}`)
  check('every write an agent made under another agent\'s lease was refused and changed nothing', wronglyLanded.length === 0, `${wronglyLanded.length} landed, e.g. ${wronglyLanded[0]?.lane} wrote ${wronglyLanded[0]?.target}: ${wronglyLanded[0]?.result.text.slice(0, 200)}`)

  console.log('\n── and release at the same moment ──')
  await Promise.all(lanes.map(lane => lane.call('mcp__mercury__lease_release', { paths: [`${lane.agentId}/file-0.ts`] })))
  const left: string[] = []
  for (const lane of LANES) {
    const listed = await main.call('mcp__mercury__lease_list', { agentId: lane })
    const paths = [...listed.text.matchAll(/"path":\s*"([^"]+)"/g)].map(match => match[1]!)
    if (paths.includes(`${lane}/file-0.ts`) || paths.length !== ROUNDS - 1) left.push(`${lane} holds ${paths.length} path(s)${paths.includes(`${lane}/file-0.ts`) ? ', its released path among them' : ''}`)
  }
  check('each release took exactly the path its caller named from its caller', left.length === 0, left.join('; '))
} finally {
  await world.close()
  removeScratch(world.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
