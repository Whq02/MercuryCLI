import { z } from 'zod'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { loginDigest, tailscaleStatus } from './reach.ts'

export const MACHINE_PATH = '/phone/machine'
export type SiblingDoor = { readonly id: string; readonly origin: string; readonly online: boolean }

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
    if (!owner || !tail || Self.Tags?.length || (login !== undefined && loginDigest(owner) !== login)) return []
    const siblings: SiblingDoor[] = []
    for (const value of Object.values(Peer)) {
      const read = peer.safeParse(value)
      if (!read.success) continue
      const { ID, UserID, Tags, DNSName, Online } = read.data
      if (ID === Self.ID || UserID !== Self.UserID || Tags?.length) continue
      const host = DNSName.toLowerCase().replace(/\.$/, '')
      if (tailOf(host) !== tail) continue
      const origin = `https://${host}${port === 443 ? '' : `:${port}`}`
      siblings.push({ id: ID, origin, online: Online })
    }
    return siblings
  } catch (error) {
    passedOver(error)
    return []
  }
}
