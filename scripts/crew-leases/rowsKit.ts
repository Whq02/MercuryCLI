import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import '../lib/hermetic.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { armLaneEnvironment, openLaneWorld, type LaneWorld } from './laneWorld.ts'

export const REPO = realpathSync(join(import.meta.dir, '..', '..'))
export { openLaneWorld }

armLaneEnvironment()
setTimeout(() => {
  console.log('\nTIMEOUT — lease rows proof ran past 280s')
  process.exit(1)
}, 280_000).unref()

let failures = 0
let checks = 0

export function say(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.replace(/\s+/g, ' ').slice(0, 520)}`}`)
}

export async function closeRowWorld(world: LaneWorld): Promise<void> {
  await world.close()
  removeScratch(world.scratch)
}

export function done(): never {
  console.log(`\n${checks} checks, ${failures} failures`)
  process.exit(failures === 0 ? 0 : 1)
}
