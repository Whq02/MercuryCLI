import { z } from 'zod'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { loginDigest, tailscaleStatus } from './reach.ts'

export const MACHINE_PATH = '/phone/machine'
export type SiblingDoor = { readonly id: string; readonly origin: string; readonly online: boolean }

export const DOOR_ANSWER_MS = 3000
const FIRST_ANSWER_MS = 500
const RECENT_MISS_MS = 3 * 60_000
let missedUntil = new Map<string, number>()

export function patienceFor(owner: string, peer: SiblingDoor, known: boolean): number {
  if (known) return DOOR_ANSWER_MS
  const until = missedUntil.get(`${owner}:${peer.id}`) ?? 0
  return Date.now() < until ? 0 : FIRST_ANSWER_MS
}

export function answeredWithin(owner: string, peer: SiblingDoor, answered: boolean): void {
  const key = `${owner}:${peer.id}`
  if (missedUntil.has(key)) missedUntil.set(key, answered ? 0 : Date.now() + RECENT_MISS_MS)
}

const node = z.object({
  ID: z.string().min(1),
  UserID: z.int().positive(),
  DNSName: z.string(),
  Tags: z.array(z.string()).nullish(),
})
const peer = node.extend({ Online: z.boolean() })
const tailnet = z.object({
  BackendState: z.literal('Running'),
  Self: node,
  User: z.record(z.string(), z.object({ LoginName: z.string() })),
  Peer: z.record(z.string(), z.unknown()),
})
const tailOf = (name: string) => /^[a-z0-9-]+\.([a-z0-9-]+\.ts\.net)\.?$/.exec(name)?.[1]

export async function siblingDoors(port: number, login?: string): Promise<readonly SiblingDoor[]> {
  try {
    const { Self, User, Peer } = tailnet.parse(await tailscaleStatus())
    const owner = User[Self.UserID]?.LoginName
    const tail = tailOf(Self.DNSName.toLowerCase())
    if (!owner || !tail || Self.Tags?.length) return []
    const digest = loginDigest(owner)
    if (login !== undefined && digest !== login) return []
    const current = new Map<string, number>()
    const siblings: SiblingDoor[] = []
    for (const value of Object.values(Peer)) {
      const read = peer.safeParse(value)
      if (!read.success) continue
      const { ID, UserID, Tags, DNSName, Online } = read.data
      if (ID === Self.ID || UserID !== Self.UserID || Tags?.length) continue
      const host = DNSName.toLowerCase().replace(/\.$/, '')
      if (tailOf(host) !== tail) continue
      const origin = `https://${host}${port === 443 ? '' : `:${port}`}`
      const key = `${digest}:${ID}`
      current.set(key, missedUntil.get(key) ?? 0)
      siblings.push({ id: ID, origin, online: Online })
    }
    missedUntil = current
    return siblings
  } catch (error) {
    passedOver(error)
    return []
  }
}
