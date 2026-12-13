import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { Answer, Asked, Door, Via } from '../seam.ts'
import { pairByCode, PAIRING_PATH, type DeviceId } from '../wire/pairing.ts'
import { REACH_PATH } from '../wire/reach.ts'
import { readJson } from '../wire/shape.ts'
import { loginDigest, serveReach } from './reach.ts'
import { phoneFile } from './state.ts'
import { subscription } from './webPush.ts'

const cookieName = (via: Via) => via === 'serve' ? '__Host-mercury-phone' : 'mercury-phone-local'
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const hash = (value: string) => createHash('sha256').update(value).digest()
const device = z.custom<DeviceId>(value => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,64}$/.test(value))
const phones = z.array(z.object({
  device,
  pairedAt: z.string(),
  push: subscription.optional(),
  muted: z.array(z.string()).optional(),
  muteRequests: z.array(z.object({ id: z.string(), chat: z.string(), muted: z.boolean() })).optional(),
  origin: z.string(),
  login: z.string().nullable(),
  node: z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), name: z.string().regex(/^[a-z0-9-]{1,63}$/) }).optional(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
}))

type Phone = z.infer<typeof phones>[number]
export type PairedPhone = { readonly device: DeviceId; readonly name: string; readonly pairedAt: string; readonly by: 'code' | 'tailscale'; readonly earlierBrowser?: true }
function listed(phones: readonly Phone[]): PairedPhone[] {
  const labels = phones.map(phone => phone.node?.name ?? phone.device)
  return phones.map(({ device, pairedAt, login, node, origin }, index) => {
    const label = labels[index]!
    const name = labels.indexOf(label) === labels.lastIndexOf(label) ? label : `${label}:${device}`
    return { device, name, pairedAt, by: node || login !== null ? 'tailscale' : 'code', ...(!node && origin.startsWith('https:') ? { earlierBrowser: true } : {}) }
  })
}
const phonesIn = (folder: string) => phoneFile(folder, 'phones.json', value => phones.parse(value), [])

export function pairedPhonesIn(folder: string): readonly PairedPhone[] {
  return listed(phonesIn(folder).get())
}

export function unpairIn(folder: string, device: string): boolean {
  const saved = phonesIn(folder)
  const kept = saved.get().filter(phone => phone.device !== device)
  if (kept.length === saved.get().length) return false
  saved.set(kept)
  return true
}
type Identity = Pick<Phone, 'origin' | 'login' | 'node'>
type Invitation = { expires: number; setup: Buffer }
type Opening = Invitation & ({ paired: false; digest: Buffer; wrong: number } | { paired: true; device: DeviceId })
const usedBy = ({ expires, setup }: Invitation, device: DeviceId): Opening => ({ expires, setup, paired: true, device })
const setupRead = z.strictObject({ setup: z.string().length(32) })
const AFTER_PAIR_MS = 5 * 60_000
const refused: Answer = { status: 403 }
const challenge = (pair: 'code' | 'closed'): Answer => ({ status: 401, json: { pair } })

export function pairPhones(door: Door, port = 443, now: () => number = Date.now) {
  const saved = phonesIn(door.folder)
  door.paired(saved.get().length)
  const serving = serveReach(door, () => {
    for (const phone of saved.get()) if (phone.origin !== door.localOrigin) door.cut(phone.device)
  }, port)
  let opening: Opening | null = null
  door.setUpFragment(async () => {
    opening = null
    const serve = await serving.refresh()
    const code = Array.from(randomBytes(12), byte => ALPHABET[byte & 31]).join('')
    const expires = now() + 10 * 60_000
    const setup = randomBytes(24).toString('base64url')
    opening = { expires, setup: hash(setup), paired: false, digest: hash(code), wrong: 0 }
    const fragment = new URLSearchParams({ pair: code, expires: new Date(expires).toISOString() })
    if (serve) fragment.set('address', serve.address)
    fragment.set('setup', setup)
    return fragment.toString()
  })
  door.onEnd(() => { opening = null })

  door.route('POST', '/phone/setup', (asked, body) => {
    if (asked.via !== 'local' || asked.origin !== door.localOrigin) return refused
    if (asked.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return { status: 415 }
    let input: unknown
    try {
      input = JSON.parse(body)
    } catch {
      return { status: 404 }
    }
    const read = setupRead.safeParse(input)
    const current = opening
    if (!read.success || !current || !timingSafeEqual(hash(read.data.setup), current.setup)) return { status: 404 }
    const { paired } = current
    if (now() >= current.expires + (paired ? AFTER_PAIR_MS : 0)) return { status: 404 }
    const reach = serving.forSetup()
    return reach === undefined
      ? { status: 503, headers: { 'Retry-After': '1' } }
      : { status: 200, json: { reach, paired, expires: new Date(current.expires).toISOString() } }
  })

  function identity(asked: Asked): Identity | null {
    const serve = serving.current()
    const origin = asked.via === 'local' ? door.localOrigin : serve?.address
    if (!origin || asked.host !== new URL(origin).host || (asked.origin !== null && asked.origin !== origin)) return null
    if (asked.via === 'serve' && serve?.kind === 'tcp') {
      const peer = asked.device
      if (!peer || peer.id === serve.id || (peer.login !== null && peer.login !== serve.login)) return null
      return { origin, login: peer.login === null ? null : loginDigest(peer.login), node: { id: hash(peer.id).toString('hex'), name: peer.name } }
    }
    if (asked.device) return null
    if (asked.via === 'serve') {
      if (asked.header('tailscale-funnel-request') !== null) return null
      const peer = asked.header('x-forwarded-for')
      if (peer && peer.split(',').some(ip => serve?.addresses.includes(ip.trim()))) return null
    }
    const login = asked.header('tailscale-user-login')
    if (login === null) return { origin, login: null }
    if (asked.via !== 'serve' || login !== serve?.login) return null
    return { origin, login: loginDigest(login) }
  }

  const pairedNode = (who: Identity) => who.node && saved.get().find(phone => phone.origin === who.origin && phone.login === who.login && phone.node?.id === who.node?.id)

  function missing(): Answer {
    if (!opening || opening.paired || now() >= opening.expires) return challenge('closed')
    return challenge('code')
  }

  door.route('POST', PAIRING_PATH, async (asked, body) => {
    const who = identity(asked)
    if (!who || asked.origin !== who.origin) return refused
    if (!opening || opening.paired || now() >= opening.expires) return challenge('closed')
    const attempt = opening
    if (asked.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return { status: 415 }
    const read = readJson(pairByCode, body, 'pairing')
    if (!read.ok || !device.safeParse(read.value.device).success) return { status: 400 }
    const code = read.value.code.replace(/[ -]/g, '').toUpperCase().replaceAll('O', '0').replace(/[IL]/g, '1')
    if (!timingSafeEqual(hash(code), attempt.digest)) {
      if (++attempt.wrong >= 20) opening = null
      return missing()
    }
    if (asked.via === 'serve') {
      if (!await serving.confirmPairing()) return refused
      const fresh = identity(asked)
      if (!fresh || fresh.login !== who.login || fresh.origin !== who.origin || fresh.node?.id !== who.node?.id) return refused
      if (attempt !== opening || now() >= attempt.expires) return missing()
    }
    const known = pairedNode(who)
    if (known) {
      opening = usedBy(attempt, known.device)
      return { status: 204 }
    }
    const requested = read.value.device
    const paired = saved.get().some(phone => phone.device === requested) ? randomUUID() as DeviceId : requested
    const secret = randomBytes(32).toString('base64url')
    saved.set([...saved.get(), { device: paired, ...who, pairedAt: new Date().toISOString(), digest: hash(secret).toString('hex') }])
    opening = usedBy(attempt, paired)
    door.paired(saved.get().length)
    return { status: 204, headers: { 'Set-Cookie': `${cookieName(asked.via)}=${secret}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict${asked.via === 'serve' ? '; Secure' : ''}` } }
  })

  function authenticated(asked: Asked): Phone | Answer {
    const who = identity(asked)
    if (!who) return refused
    const known = pairedNode(who)
    const secret = asked.cookie(cookieName(asked.via))
    if (!secret) return known ?? missing()
    const digest = hash(secret)
    const previous = saved.get().find(phone => !phone.node && phone.origin === who.origin && phone.login === who.login && timingSafeEqual(digest, Buffer.from(phone.digest, 'hex')))
    if (!previous) return known ?? missing()
    if (!who.node) return previous
    if (known) {
      saved.set(saved.get().filter(phone => phone !== previous))
      if (opening?.paired && opening.device === previous.device) opening = usedBy(opening, known.device)
      door.cut(previous.device)
      door.paired(saved.get().length)
      return known
    }
    const bound = { ...previous, node: who.node }
    saved.set(saved.get().map(phone => phone === previous ? bound : phone))
    return bound
  }
  door.gate(asked => {
    const found = authenticated(asked)
    return 'device' in found ? { admit: true, paired: found.device } : { admit: false, answer: found }
  })
  door.route('GET', REACH_PATH, asked => {
    const found = authenticated(asked)
    if (!('device' in found)) return found
    const addresses: string[] = []
    const serve = serving.current()
    if (serve) addresses.push(serve.address)
    if (asked.via === 'local') addresses.push(door.localOrigin)
    return { status: 200, json: { addresses } }
  })
  door.operatorAct('phones', () => ({ phones: listed(saved.get()) }))
  door.operatorAct('unpair', ({ device }) => {
    const found = saved.get().find(phone => phone.device === device)
    if (!found) return { removed: false }
    saved.set(saved.get().filter(phone => phone !== found))
    if (opening?.paired && opening.device === found.device) opening = null
    door.cut(found.device)
    door.paired(saved.get().length)
    return { removed: true }
  })
  return { saved, authenticated }
}
