import { z } from 'zod'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { UNPAIR_PATH, VOUCH_PATH } from '../requests.ts'
import type { SiblingDoor } from './siblings.ts'
import { phoneFile } from './state.ts'

const ANSWERS_WITHIN_MS = 2500
const UNPAIRINGS_KEPT = 64

const node = z.string().regex(/^[a-f0-9]{64}$/)
const instant = z.string().refine(value => !Number.isNaN(Date.parse(value)))
const unpairings = z.array(z.object({ node, at: instant }))
const vouch = z.union([
  z.object({ device: z.null(), unpaired: instant.nullable() }),
  z.object({ device: z.string(), pairedAt: instant }),
])

export const vouchAsked = z.strictObject({ node })
export const unpairAsked = z.strictObject({ node, at: instant })
export type Vouch = z.infer<typeof vouch>
export type Vouched = Extract<Vouch, { pairedAt: string }>

export const heardAt = (at: string): string => new Date(Math.min(Date.parse(at), Date.now())).toISOString()

export function unpairedNodes(folder: string) {
  const saved = phoneFile(folder, 'unpaired.json', value => unpairings.parse(value), [])
  const at = (id: string) => saved.get().find(row => row.node === id)?.at
  return {
    at,
    mark(id: string, when: string): string {
      const known = at(id)
      if (known !== undefined && Date.parse(known) >= Date.parse(when)) return known
      saved.set([...saved.get().filter(row => row.node !== id), { node: id, at: when }].slice(-UNPAIRINGS_KEPT))
      return when
    },
  }
}

function ask(door: SiblingDoor, path: string, body: unknown): Promise<Response> {
  return fetch(door.origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(ANSWERS_WITHIN_MS) })
}

export async function vouchOf(door: SiblingDoor, phone: string): Promise<Vouch | null> {
  try {
    const response = await ask(door, VOUCH_PATH, { node: phone } satisfies z.infer<typeof vouchAsked>)
    if (response.ok) return vouch.parse(await response.json())
    await response.body?.cancel()
  } catch (error) {
    passedOver(error)
  }
  return null
}

export async function tellUnpaired(doors: readonly SiblingDoor[], phone: string, at: string): Promise<string[]> {
  const told = await Promise.all(doors.filter(door => door.online).map(async door => {
    try {
      const response = await ask(door, UNPAIR_PATH, { node: phone, at } satisfies z.infer<typeof unpairAsked>)
      await response.body?.cancel()
      if (response.status === 204) return [new URL(door.origin).hostname.split('.')[0]!]
    } catch (error) {
      passedOver(error)
    }
    return []
  }))
  return told.flat()
}
