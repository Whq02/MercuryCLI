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
  origin: z.string(),
  login: z.string().nullable(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
}))

type Phone = z.infer<typeof phones>[number]
export type PairedPhone = { readonly device: DeviceId; readonly pairedAt: string; readonly by: 'code' | 'tailscale' }
const listed = ({ device, pairedAt, login }: Phone): PairedPhone => ({ device, pairedAt, by: login === null ? 'code' : 'tailscale' })
const phonesIn = (folder: string) => phoneFile(folder, 'phones.json', value => phones.parse(value), [])

export function pairedPhonesIn(folder: string): readonly PairedPhone[] {
  return phonesIn(folder).get().map(listed)
}

export function unpairIn(folder: string, device: string): boolean {
  const saved = phonesIn(folder)
  const kept = saved.get().filter(phone => phone.device !== device)
  if (kept.length === saved.get().length) return false
  saved.set(kept)
  return true
}
type Identity = Pick<Phone, 'origin' | 'login'>
type Opening = { expires: number; digest: Buffer; wrong: number }
const refused: Answer = { status: 403 }
const challenge = (pair: 'code' | 'closed'): Answer => ({ status: 401, json: { pair } })

export function pairPhones(door: Door) {
  const saved = phonesIn(door.folder)
  door.paired(saved.get().length)
  const serving = serveReach(door, () => {
    for (const phone of saved.get()) if (phone.origin !== door.localOrigin) door.cut(phone.device)
  })
  let opening: Opening | null = null
  door.setUpFragment(async () => {
    opening = null
    const serve = await serving.refresh()
    const code = Array.from(randomBytes(12), byte => ALPHABET[byte & 31]).join('')
    const expires = Date.now() + (saved.get().length === 0 ? 10 : 2) * 60_000
    opening = { expires, digest: hash(code), wrong: 0 }
    const fragment = new URLSearchParams({ pair: code, expires: new Date(expires).toISOString() })
    if (serve) fragment.set('address', serve.address)
    return fragment.toString()
  })
  door.onEnd(() => { opening = null })

  function identity(asked: Asked): Identity | null {
    const serve = serving.current()
    const origin = asked.via === 'local' ? door.localOrigin : serve?.address
    if (!origin || asked.host !== new URL(origin).host || (asked.origin !== null && asked.origin !== origin)) return null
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

  function missing(): Answer {
    if (!opening || Date.now() >= opening.expires) return challenge('closed')
    return challenge('code')
  }

  door.route('POST', PAIRING_PATH, async (asked, body) => {
    const who = identity(asked)
    if (!who || asked.origin !== who.origin) return refused
    if (!opening || Date.now() >= opening.expires) return challenge('closed')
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
      if (!fresh || fresh.login !== who.login || fresh.origin !== who.origin) return refused
      if (attempt !== opening || Date.now() >= attempt.expires) return missing()
    }
    const requested = read.value.device
    const paired = saved.get().some(phone => phone.device === requested) ? randomUUID() as DeviceId : requested
    const secret = randomBytes(32).toString('base64url')
    saved.set([...saved.get(), { device: paired, ...who, pairedAt: new Date().toISOString(), digest: hash(secret).toString('hex') }])
    opening = null
    door.paired(saved.get().length)
    return { status: 204, headers: { 'Set-Cookie': `${cookieName(asked.via)}=${secret}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict${asked.via === 'serve' ? '; Secure' : ''}` } }
  })

  function authenticated(asked: Asked): Phone | Answer {
    const who = identity(asked)
    if (!who) return refused
    const secret = asked.cookie(cookieName(asked.via))
    if (!secret) return missing()
    const digest = hash(secret)
    return saved.get().find(phone => phone.origin === who.origin && phone.login === who.login && timingSafeEqual(digest, Buffer.from(phone.digest, 'hex'))) ?? missing()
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
  door.operatorAct('phones', () => ({ phones: saved.get().map(listed) }))
  door.operatorAct('unpair', ({ device }) => {
    const found = saved.get().find(phone => phone.device === device)
    if (!found) return { removed: false }
    saved.set(saved.get().filter(phone => phone !== found))
    door.cut(found.device)
    door.paired(saved.get().length)
    return { removed: true }
  })
  return { saved, authenticated }
}
