import { z } from 'zod'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { DOOR_PATH, namedPeer } from '../requests.ts'
import type { Asked, Door } from '../seam.ts'
import type { MachineId, PairedMachine } from '../wire/pairing.ts'
import { loginDigest } from './reach.ts'
import { MACHINE_PATH, type SiblingDoor, siblingDoors } from './siblings.ts'
import { phoneFile } from './state.ts'

const machine = z.object({ id: z.string().min(1).transform(id => id as MachineId), name: z.string().min(1) })
const byNode = z.record(z.string(), machine)
type ListedMachine = PairedMachine & { readonly reachable: boolean }

function rememberedMachines(folder: string) {
  try {
    return phoneFile(folder, 'machines.json', value => byNode.parse(value), {})
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function rememberedDoors(folder: string, owner: string): ReadonlyMap<string, string> {
  const prefix = `${owner}:`
  const doors = new Map<string, string>()
  for (const [key, door] of Object.entries(rememberedMachines(folder)?.get() ?? {})) {
    if (key.startsWith(prefix)) doors.set(key.slice(prefix.length), door.name)
  }
  return doors
}

async function askMachine(peer: SiblingDoor, withinMs: number): Promise<Door['machine'] | null> {
  if (!peer.online) return null
  try {
    const response = await fetch(peer.origin + MACHINE_PATH, { redirect: 'error', signal: AbortSignal.timeout(withinMs) })
    if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json')) {
      await response.body?.cancel()
      return null
    }
    return machine.parse(await response.json())
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function machineList(door: Door) {
  const local = { ...door.machine, door: DOOR_PATH, reachable: true }
  const saved = rememberedMachines(door.folder)
  const known = new Map(Object.entries(saved?.get() ?? {}))

  door.route('GET', MACHINE_PATH, asked => namedPeer(asked) && asked.origin === null
    ? { status: 200, json: door.machine }
    : { status: 403 })

  return async (asked: Asked): Promise<readonly ListedMachine[]> => {
    if (!namedPeer(asked)) return [local]
    const phone = asked.device
    const owner = loginDigest(phone.login)
    const siblings = await siblingDoors(443, owner)
    const others = siblings.filter(peer => peer.id !== phone.id)
    const answers = await Promise.all(others.map(async peer => {
      const key = `${owner}:${peer.id}`
      const answer = await askMachine(peer, known.has(key) ? 3000 : 1000)
      return { peer, key, answer }
    }))
    const listed = new Map<MachineId, ListedMachine>([[local.id, local]])
    let changed = false
    for (const { peer, key, answer } of answers) {
      const previous = known.get(key)
      const identity = answer ?? previous
      if (!identity || identity.id === local.id) continue
      if (answer && (previous?.id !== answer.id || previous.name !== answer.name)) {
        known.set(key, answer)
        changed = true
      }
      if (!listed.get(identity.id)?.reachable) {
        listed.set(identity.id, { ...identity, door: peer.origin + DOOR_PATH, reachable: answer !== null })
      }
    }
    if (changed) {
      try {
        saved?.set(Object.fromEntries(known))
      } catch (error) {
        passedOver(error)
      }
    }
    return [...listed.values()]
  }
}
