import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { sleep } from '../../../platform/async/sleep.js'
import { passedOver, passedOverAs } from '../../../platform/errors/passedOver.js'
import { DOOR_PATH, UNPAIR_PATH, VOUCH_PATH } from '../requests.ts'
import type { Admission, Answer, Asked, Door, Via } from '../seam.ts'
import { pairByCode, PAIRING_PATH, type DeviceId } from '../wire/pairing.ts'
import { REACH_PATH } from '../wire/reach.ts'
import { readJson } from '../wire/shape.ts'
import { rememberedDoors } from './machines.ts'
import { loginDigest, serveReach, tailscaleRunning } from './reach.ts'
import { tellUnpaired, unpairAsked, unpairedNodes, type Vouch, vouchAsked, vouchOf } from './siblingPairing.ts'
import { answeredWithin, patienceFor, type SiblingDoor, siblingDoors } from './siblings.ts'
import { phoneFile } from './state.ts'
import { subscription } from './webPush.ts'

const cookieName = (via: Via) => via === 'serve' ? '__Host-mercury-phone' : 'mercury-phone-local'
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const hash = (value: string) => createHash('sha256').update(value).digest()
const nodeOf = (id: string): string => hash(id).toString('hex')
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

const noEarlierThan = (at: string | undefined, by = 0): string => new Date(Math.max(Date.now(), (Date.parse(at ?? '') || 0) + by)).toISOString()

function withoutNode(saved: ReturnType<typeof phonesIn>, node: string, at: string): readonly Phone[] {
  const gone = saved.get().filter(phone => phone.node?.id === node && !(Date.parse(phone.pairedAt) > Date.parse(at)))
  if (gone.length > 0) saved.set(saved.get().filter(phone => !gone.includes(phone)))
  return gone
}

type Told = { readonly told: readonly string[]; readonly missed: readonly string[] }

async function tellSiblings(folder: string, port: number, login: string, node: string, at: string): Promise<Told> {
  const siblings = (await siblingDoors(port, login)).filter(sibling => nodeOf(sibling.id) !== node)
  const doors = rememberedDoors(folder, login)
  const told = (await Promise.all(siblings.filter(sibling => sibling.online).map(async sibling => {
    const answered = tellUnpaired(sibling, node, at)
    const wait = patienceFor(login, sibling, doors.has(sibling.id))
    return await Promise.race([answered, sleep(wait, undefined, { unref: true })]) === true ? [sibling] : []
  }))).flat()
  const name = (sibling: SiblingDoor) => doors.get(sibling.id) ?? new URL(sibling.origin).hostname.split('.')[0]!
  const read = await tailscaleRunning()
  const stillHis = (id: string) => !read || siblings.some(sibling => sibling.id === id)
  return { told: told.map(name), missed: [...doors].filter(([id]) => stillHis(id) && !told.some(sibling => sibling.id === id)).map(([, door]) => door) }
}

export async function unpairIn(folder: string, device: string, port = 443): Promise<{ readonly removed: boolean } & Partial<Told>> {
  const saved = phonesIn(folder)
  const found = saved.get().find(phone => phone.device === device)
  if (!found) return { removed: false }
  saved.set(saved.get().filter(phone => phone !== found))
  if (!found.node || found.login === null) return { removed: true }
  const at = noEarlierThan(found.pairedAt)
  withoutNode(saved, found.node.id, unpairedNodes(folder).mark(found.node.id, at))
  return { removed: true, ...await tellSiblings(folder, port, found.login, found.node.id, at) }
}

function firstNotNull<T>(answers: readonly Promise<T | null>[]): Promise<T | null> {
  return new Promise(resolve => {
    let waiting = answers.length
    if (waiting === 0) resolve(null)
    for (const answer of answers) {
      void answer.then(value => {
        if (value !== null) resolve(value)
        else if (--waiting === 0) resolve(null)
      })
    }
  })
}

function sent<T>(shape: z.ZodType<T>, body: string): T | null {
  try {
    const read = shape.safeParse(JSON.parse(body))
    return read.success ? read.data : null
  } catch {
    return null
  }
}

type Identity = Pick<Phone, 'origin' | 'login' | 'node'>
type Named = Identity & { readonly login: string; readonly node: NonNullable<Phone['node']> }
type Standing = { readonly device: DeviceId; readonly pairedAt: string }
const named = (who: Identity): who is Named => who.node !== undefined && who.login !== null
type Invitation = { expires: number; setup: Buffer }
type Opening = Invitation & ({ paired: false; digest: Buffer; wrong: number } | { paired: true; device: DeviceId })
const usedBy = ({ expires, setup }: Invitation, device: DeviceId): Opening => ({ expires, setup, paired: true, device })
const setupRead = z.strictObject({ setup: z.string().length(32) })
const AFTER_PAIR_MS = 5 * 60_000
const refused: Answer = { status: 403 }
const notAdmitted: Admission = { admit: false, answer: refused }
const challenge = (pair: 'code' | 'closed'): Answer => ({ status: 401, json: { pair } })

export function pairPhones(door: Door, port = 443) {
  const saved = phonesIn(door.folder)
  const unpaired = unpairedNodes(door.folder)
  door.paired(saved.get().length)
  const serving = serveReach(door, () => {
    for (const phone of saved.get()) if (phone.origin !== door.localOrigin) door.cut(phone.device)
  }, port)
  let opening: Opening | null = null
  door.setUpFragment(async () => {
    opening = null
    const serve = await serving.refresh()
    const code = Array.from(randomBytes(12), byte => ALPHABET[byte & 31]).join('')
    const expires = Date.now() + 10 * 60_000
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
    if (Date.now() >= current.expires + (paired ? AFTER_PAIR_MS : 0)) return { status: 404 }
    const reach = serving.forSetup()
    return reach === undefined
      ? { status: 503, headers: { 'Retry-After': '1' } }
      : { status: 200, json: { reach, paired, expires: new Date(current.expires).toISOString() } }
  })

  function caller(asked: Asked): Identity | null {
    const serve = serving.current()
    const origin = asked.via === 'local' ? door.localOrigin : serve?.address
    if (!origin || asked.host !== new URL(origin).host) return null
    if (asked.via === 'serve' && serve?.kind === 'tcp') {
      const peer = asked.device
      if (!peer || peer.id === serve.id || (peer.login !== null && peer.login !== serve.login)) return null
      return { origin, login: peer.login === null ? null : loginDigest(peer.login), node: { id: nodeOf(peer.id), name: peer.name } }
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

  function identity(asked: Asked): Identity | null {
    const who = caller(asked)
    return who && (asked.origin === null || asked.origin === who.origin) ? who : null
  }

  const nodePhone = (origin: string, login: string | null, node: string) => saved.get().find(phone => phone.origin === origin && phone.login === login && phone.node?.id === node)
  const pairedNode = (who: Identity) => who.node && nodePhone(who.origin, who.login, who.node.id)

  function missing(): Answer {
    if (!opening || opening.paired || Date.now() >= opening.expires) return challenge('closed')
    return challenge('code')
  }

  door.route('POST', PAIRING_PATH, async (asked, body) => {
    const who = identity(asked)
    if (!who || asked.origin !== who.origin) return refused
    if (!opening || opening.paired || Date.now() >= opening.expires) return challenge('closed')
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
      if (attempt !== opening || Date.now() >= attempt.expires) return missing()
    }
    const known = pairedNode(who)
    if (known) {
      opening = usedBy(attempt, known.device)
      return { status: 204 }
    }
    const requested = read.value.device
    const paired = saved.get().some(phone => phone.device === requested) ? randomUUID() as DeviceId : requested
    const secret = randomBytes(32).toString('base64url')
    saved.set([...saved.get(), { device: paired, ...who, pairedAt: noEarlierThan(who.node && unpaired.at(who.node.id), 1), digest: hash(secret).toString('hex') }])
    opening = usedBy(attempt, paired)
    door.paired(saved.get().length)
    return { status: 204, headers: { 'Set-Cookie': `${cookieName(asked.via)}=${secret}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict${asked.via === 'serve' ? '; Secure' : ''}` } }
  })

  function recognised(who: Identity, asked: Asked): Phone | undefined {
    const known = pairedNode(who)
    const secret = asked.cookie(cookieName(asked.via))
    if (!secret) return known
    const digest = hash(secret)
    const previous = saved.get().find(phone => !phone.node && phone.origin === who.origin && phone.login === who.login && timingSafeEqual(digest, Buffer.from(phone.digest, 'hex')))
    if (!previous) return known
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

  function left(gone: readonly Phone[]): void {
    for (const phone of gone) {
      if (opening?.paired && opening.device === phone.device) opening = null
      door.cut(phone.device)
    }
    if (gone.length > 0) door.paired(saved.get().length)
  }
  const unpairNode = (node: string, at: string): void => left(withoutNode(saved, node, unpaired.mark(node, at)))

  function heardUnpaired(node: string, vouch: Vouch | null): void {
    if (vouch?.device === null && vouch.unpaired !== null) unpairNode(node, vouch.unpaired)
  }

  function standing(node: string, vouch: Vouch | null): Standing | null {
    if (!vouch || vouch.device === null) return null
    const read = device.safeParse(vouch.device)
    const since = unpaired.at(node)
    if (!read.success || (since !== undefined && !(Date.parse(vouch.pairedAt) > Date.parse(since)))) return null
    return { device: read.data, pairedAt: vouch.pairedAt }
  }

  function adopt(who: Named, vouched: Standing): Phone {
    const taken = saved.get().some(phone => phone.device === vouched.device)
    const phone: Phone = { device: taken ? randomUUID() as DeviceId : vouched.device, ...who, pairedAt: vouched.pairedAt, digest: randomBytes(32).toString('hex') }
    saved.set([...saved.get(), phone])
    door.paired(saved.get().length)
    return phone
  }

  const asking = new Map<string, Promise<Phone | null>>()
  function bySiblings(who: Named, peer: string): Promise<Phone | null> {
    const node = who.node.id
    const begun = asking.get(node)
    if (begun) return begun
    const said = (async () => {
      const siblings = (await siblingDoors(port, who.login)).filter(sibling => sibling.online && sibling.id !== peer)
      const met = rememberedDoors(door.folder, who.login)
      const taken = (vouch: Vouch | null): Phone | null => {
        const stands = standing(node, vouch)
        return stands && (pairedNode(who) ?? adopt(who, stands))
      }
      const heard = siblings.map(sibling => ({
        sibling,
        known: met.has(sibling.id),
        vouch: vouchOf(sibling, node).then(vouch => {
          answeredWithin(who.login, sibling, vouch !== null)
          heardUnpaired(node, vouch)
          return vouch
        }).catch(passedOverAs(null)),
      }))
      const doors = Promise.all(heard.filter(one => one.known).map(one => one.vouch))
      const strangers = heard.filter(one => !one.known).map(async ({ sibling, vouch }) => {
        const wait = patienceFor(who.login, sibling, false)
        const phone = vouch.then(async said => {
          await doors
          return taken(said)
        }).catch(passedOverAs(null))
        const waited = await Promise.race([phone, sleep(wait, undefined, { unref: true })])
        if (waited === undefined && wait > 0) answeredWithin(who.login, sibling, false)
        return waited ?? null
      })
      return (await doors).map(taken).find(phone => phone !== null) ?? firstNotNull(strangers)
    })().finally(() => asking.delete(node))
    asking.set(node, said)
    return said
  }

  async function authenticated(asked: Asked): Promise<Phone | Answer> {
    const who = identity(asked)
    if (!who) return refused
    const found = recognised(who, asked)
    const peer = asked.device
    if (!peer || !named(who)) return found ?? missing()
    if (found) {
      void bySiblings(who, peer.id).catch(passedOver)
      return found
    }
    return await bySiblings(who, peer.id) ?? missing()
  }

  async function fromSiblingPage(asked: Asked): Promise<Admission> {
    const peer = asked.device
    const who = caller(asked)
    if (serving.current()?.kind !== 'tcp' || asked.path !== DOOR_PATH || asked.origin === null || !peer || !who || !named(who)) return notAdmitted
    const page = (await siblingDoors(port, who.login)).find(sibling => sibling.origin === asked.origin)
    if (!page || page.id === peer.id) return notAdmitted
    const vouch = await vouchOf(page, who.node.id)
    heardUnpaired(who.node.id, vouch)
    const vouched = standing(who.node.id, vouch)
    if (!vouched) return notAdmitted
    const phone = pairedNode(who) ?? adopt(who, vouched)
    void bySiblings(who, peer.id).catch(passedOver)
    return { admit: true, paired: phone.device, helloDevice: vouched.device }
  }

  door.gate(async asked => {
    if (asked.via === 'serve' && asked.origin !== null && asked.origin !== serving.current()?.address) return fromSiblingPage(asked)
    const found = await authenticated(asked)
    return 'device' in found ? { admit: true, paired: found.device } : { admit: false, answer: found }
  })

  function sibling(asked: Asked): { readonly address: string; readonly login: string; readonly node: string } | null {
    const serve = serving.current()
    const peer = asked.device
    if (asked.via !== 'serve' || serve?.kind !== 'tcp' || asked.origin !== null || asked.host !== new URL(serve.address).host) return null
    if (!peer || peer.id === serve.id || peer.login !== serve.login) return null
    return { address: serve.address, login: loginDigest(serve.login), node: nodeOf(peer.id) }
  }

  door.route('POST', VOUCH_PATH, (asked, body) => {
    const from = sibling(asked)
    if (!from) return refused
    const read = sent(vouchAsked, body)
    if (!read) return { status: 400 }
    if (read.node === from.node) return refused
    const known = nodePhone(from.address, from.login, read.node)
    return { status: 200, json: (known ? { device: known.device, pairedAt: known.pairedAt } : { device: null, unpaired: unpaired.at(read.node) ?? null }) satisfies Vouch }
  })

  door.route('POST', UNPAIR_PATH, async (asked, body) => {
    const from = sibling(asked)
    if (!from) return refused
    const read = sent(unpairAsked, body)
    if (!read) return { status: 400 }
    const { node } = read
    if (saved.get().some(phone => phone.node?.id === node) || (await siblingDoors(port, from.login)).some(peer => nodeOf(peer.id) === node)) unpairNode(node, read.at)
    return { status: 204 }
  })

  door.route('GET', REACH_PATH, async asked => {
    const found = await authenticated(asked)
    if (!('device' in found)) return found
    const addresses: string[] = []
    const serve = serving.current()
    if (serve) addresses.push(serve.address)
    if (asked.via === 'local') addresses.push(door.localOrigin)
    return { status: 200, json: { addresses } }
  })
  door.operatorAct('phones', () => ({ phones: listed(saved.get()) }))
  door.operatorAct('unpair', async ({ device }) => {
    const found = saved.get().find(phone => phone.device === device)
    if (!found) return { removed: false }
    saved.set(saved.get().filter(phone => phone !== found))
    left([found])
    if (!found.node || found.login === null) return { removed: true }
    const at = noEarlierThan(found.pairedAt)
    unpairNode(found.node.id, at)
    return { removed: true, ...await tellSiblings(door.folder, port, found.login, found.node.id, at) }
  })
  return { saved, authenticated }
}
