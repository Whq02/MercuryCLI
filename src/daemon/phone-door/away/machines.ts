import { z } from 'zod'
import { sleep } from '../../../platform/async/sleep.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { DOOR_PATH, namedPeer } from '../requests.ts'
import type { Asked, Door } from '../seam.ts'
import type { MachineId, PairedMachine } from '../wire/pairing.ts'
import { loginDigest } from './reach.ts'
import { answeredWithin, DOOR_ANSWER_MS, MACHINE_PATH, patienceFor, type SiblingDoor, siblingDoors } from './siblings.ts'
import { phoneFile } from './state.ts'

const MISSED_DOOR_MS = 3 * 60_000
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

async function askMachine(peer: SiblingDoor): Promise<Door['machine'] | null> {
  try {
    const response = await fetch(peer.origin + MACHINE_PATH, { redirect: 'error', signal: AbortSignal.timeout(DOOR_ANSWER_MS) })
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
  const pending = new Map<string, Promise<Door['machine'] | null>>()
  const missedUntil = new Map<string, number>()

  function contact(owner: string, peer: SiblingDoor, key: string) {
    const asking = pending.get(key)
    if (asking) return asking
    const reply = askMachine(peer).then(answer => {
      pending.delete(key)
      answeredWithin(owner, peer, answer !== null)
      const previous = known.get(key)
      if (!answer || answer.id === local.id) {
        if (previous) missedUntil.set(key, Date.now() + MISSED_DOOR_MS)
        return null
      }
      missedUntil.delete(key)
      if (previous?.id !== answer.id || previous.name !== answer.name) {
        known.set(key, answer)
        try {
          saved?.set(Object.fromEntries(known))
        } catch (error) {
          passedOver(error)
        }
      }
      return answer
    })
    pending.set(key, reply)
    return reply
  }

  async function listedMachine(owner: string, peer: SiblingDoor): Promise<ListedMachine | null> {
    const key = `${owner}:${peer.id}`
    const previous = known.get(key)
    let answer: Door['machine'] | null = null
    if (peer.online) {
      const wait = patienceFor(owner, peer, previous !== undefined)
      const reply = contact(owner, peer, key)
      if (wait === 0) return null
      if (previous) {
        if (!missedUntil.has(key)) answer = await reply
      } else {
        const first = await Promise.race([reply, sleep(wait, undefined, { unref: true })])
        if (first === undefined) answeredWithin(owner, peer, false)
        answer = first ?? null
      }
    }
    const identity = answer ?? previous
    if (!identity || identity.id === local.id) return null
    return { ...identity, door: peer.origin + DOOR_PATH, reachable: answer !== null }
  }

  door.route('GET', MACHINE_PATH, asked => namedPeer(asked) && asked.origin === null
    ? { status: 200, json: door.machine }
    : { status: 403 })

  return async (asked: Asked): Promise<readonly ListedMachine[]> => {
    if (!namedPeer(asked)) return [local]
    const phone = asked.device
    const owner = loginDigest(phone.login)
    const siblings = await siblingDoors(443, owner)
    const others = siblings.filter(peer => peer.id !== phone.id)
    if (missedUntil.size) {
      const present = new Set(others.map(peer => `${owner}:${peer.id}`))
      const now = Date.now()
      for (const [key, until] of missedUntil) {
        if (until <= now || !present.has(key)) missedUntil.delete(key)
      }
    }
    const answers = await Promise.all(others.map(peer => listedMachine(owner, peer)))
    const listed = new Map<MachineId, ListedMachine>([[local.id, local]])
    for (const answer of answers) {
      if (answer && !listed.get(answer.id)?.reachable) listed.set(answer.id, answer)
    }
    return [...listed.values()]
  }
}
