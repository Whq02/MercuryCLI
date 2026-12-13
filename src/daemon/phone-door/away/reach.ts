import { createHash } from 'node:crypto'
import { get } from 'node:https'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { z } from 'zod'
import { isProofShapeRun, proofShapeReason } from '../../../models/roads/privacyLevel.js'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { execFileNoThrowWithCwd } from '../../../platform/processes/execFileNoThrow.js'
import { resolveExecutable } from '../../../platform/processes/which.js'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { PHONE_GLANCE_MS, PHONE_IDLE_MS, type PhoneGlance } from '../glance.ts'
import { DOOR_HOST, listensAt } from '../place.ts'
import { type Door, type Forwarder, OPEN_ON_PHONE } from '../seam.ts'
import { phoneFile } from './state.ts'

type Handler = 'web' | 'tcp'
type Self = { address: string; login: string; addresses: readonly string[]; id?: string }
type Serve = Self & { kind: Handler; answer?: true | Promise<boolean> }
export type TailscaleLack = 'app' | 'running' | 'sign-in' | 'approval' | 'names' | 'fenced'
type Status = { state: 'off' | 'on' | 'busy' | 'unavailable' | 'consent' | 'lacking' | 'lost'; address?: string; answered?: boolean; reason?: string; consent?: string; lacks?: TailscaleLack }

const ANSWER_WITHIN_MS = 4000

async function answersAt({ address, addresses }: Self, closing: AbortSignal): Promise<boolean> {
  const hostname = addresses.find(ip => isIP(ip) !== 0)
  if (!hostname) return false
  const url = new URL(address)
  const signal = AbortSignal.any([closing, AbortSignal.timeout(ANSWER_WITHIN_MS)])
  try {
    return await new Promise<boolean>((done, reject) => {
      get({ hostname, port: Number(url.port || 443), servername: url.hostname, headers: { Host: url.host }, agent: false, signal }, response => {
        const expected = `${OPEN_ON_PHONE}\n`
        let body = ''
        response.on('error', reject)
        response.setEncoding('utf8').on('data', text => {
          body += text
          if (!expected.startsWith(body)) response.destroy()
        })
        response.once('close', () => done(response.complete && response.statusCode === 403 && body === expected))
      }).once('error', reject)
    })
  } catch (error) {
    passedOver(error)
    return false
  }
}

function reachAtGlance(status: Status): PhoneGlance['reach'] {
  if (status.state === 'on') return 'ready'
  if (status.state === 'consent' || status.state === 'off') return status.state
  return 'unreachable'
}

class TailscaleLacking extends Error {
  constructor(readonly lacks: TailscaleLack, why: string) {
    super(why)
  }
}

const MAC_APP_CLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
const WINDOWS_INSTALLER_CLI = ['Tailscale', 'tailscale.exe'] as const
const owned = z.object({ kind: z.literal('tcp').optional(), login: z.string().regex(/^[a-f0-9]{64}$/).optional(), address: z.string().regex(/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(?::[0-9]+)?$/), target: z.string().regex(/^http:\/\/127\.0\.0\.1:\d+$/) }).nullable()
const machine = z.object({
  BackendState: z.literal('Running'),
  Self: z.object({ ID: z.string().min(1).optional(), DNSName: z.string(), UserID: z.int().positive(), TailscaleIPs: z.array(z.string()) }),
  User: z.record(z.string(), z.object({ LoginName: z.string() })),
})
const ports = z.object({
  TCP: z.record(z.string(), z.looseObject({ HTTPS: z.boolean().optional(), TCPForward: z.string().optional(), TerminateTLS: z.string().optional() })).optional(),
  Web: z.record(z.string(), z.looseObject({ Handlers: z.record(z.string(), z.looseObject({ Proxy: z.string().optional() })) })).optional(),
  AllowFunnel: z.record(z.string(), z.boolean()).optional(),
})
const config = ports.extend({ Foreground: z.record(z.string(), ports).optional() }).nullable()

function installedCli(): string | null {
  if (process.platform === 'darwin') return resolveExecutable(MAC_APP_CLI)
  if (process.platform === 'win32') return resolveExecutable(join(hostEnv().ProgramFiles ?? 'C:\\Program Files', ...WINDOWS_INSTALLER_CLI))
  return null
}

function tailscaleArgv(): string[] {
  const pinned = flagEnv('MERCURY_TAILSCALE_CMD')
  if (pinned !== undefined) {
    let argv: unknown
    try {
      argv = JSON.parse(pinned)
    } catch (error) {
      passedOver(error)
    }
    if (!Array.isArray(argv) || argv.length === 0 || !argv.every(part => typeof part === 'string' && part !== '')) throw new TailscaleLacking('fenced', 'MERCURY_TAILSCALE_CMD is not a JSON list of strings, so no Tailscale was started.')
    const [program, ...prefix] = argv as string[]
    const found = resolveExecutable(program!)
    if (found === null) throw new TailscaleLacking('app', `${program} is not there.`)
    return [found, ...prefix]
  }
  if (isProofShapeRun()) throw new TailscaleLacking('fenced', `No Tailscale was started: ${proofShapeReason()}, and MERCURY_TAILSCALE_CMD names no stand-in for it.`)
  const found = resolveExecutable('tailscale') ?? installedCli()
  if (found === null) throw new TailscaleLacking('app', 'Tailscale is not installed.')
  return [found]
}

async function run(args: string[], timeout = 900) {
  const [program, ...prefix] = tailscaleArgv()
  return execFileNoThrowWithCwd(program!, [...prefix, ...args], { env: { TAILSCALE_BE_CLI: '1' }, stdin: 'ignore', timeout, maxBuffer: 4 * 1024 * 1024 })
}

async function status(args: string[]): Promise<unknown> {
  const result = await run([...args, 'status', '--json'])
  if (result.code !== 0) throw new TailscaleLacking('running', 'Tailscale is not running.')
  return JSON.parse(result.stdout)
}

async function self(port: number): Promise<Self> {
  const read = await status([])
  const backend = typeof read === 'object' && read !== null ? (read as { BackendState?: unknown }).BackendState : undefined
  if (backend === 'NeedsMachineAuth') throw new TailscaleLacking('approval', 'Tailscale needs approval for this computer.')
  if (backend === 'NeedsLogin') throw new TailscaleLacking('sign-in', 'Tailscale is not signed in.')
  if (backend !== 'Running') throw new TailscaleLacking('running', 'Tailscale is not connected.')
  const { Self, User } = machine.parse(read)
  const dns = Self.DNSName.replace(/\.$/, '').toLowerCase()
  const login = User[Self.UserID]?.LoginName
  if (!login || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(dns)) throw new TailscaleLacking('names', 'Tailscale gives this computer no name a phone can reach.')
  return { address: `https://${dns}${port === 443 ? '' : `:${port}`}`, login, addresses: Self.TailscaleIPs, id: Self.ID }
}

const who = z.object({
  Node: z.object({ StableID: z.string().min(1), Name: z.string(), Tags: z.array(z.string().min(1)).nullish() }),
  UserProfile: z.object({ LoginName: z.string() }).nullish(),
})

async function identify(sourcePort: number): Promise<Forwarder> {
  if (!Number.isInteger(sourcePort) || sourcePort <= 0 || sourcePort > 65535) return 'refused'
  try {
    const reply = await run(['whois', '--json', '--proto=tcp', `127.0.0.1:${sourcePort}`])
    if (reply.timedOut) return 'retry'
    if (reply.code !== 0) return undefined
    const { Node, UserProfile } = who.parse(JSON.parse(reply.stdout))
    const name = Node.Name.split('.')[0]?.toLowerCase()
    const login = Node.Tags?.length ? null : UserProfile?.LoginName
    if (!name || !/^[a-z0-9-]{1,63}$/.test(name) || login === undefined || login === '') return 'refused'
    return { id: Node.StableID, name, login }
  } catch (error) {
    passedOver(error)
    return 'refused'
  }
}

type Occupied = { description: string; remedy: string; holdsPhone: boolean }
type Mapping = 'free' | Handler | Occupied

function blockedOn({ description, remedy }: Occupied): Status {
  return { state: 'busy', reason: `${description} Mercury left it alone. ${remedy}` }
}

function leftAlone({ description, holdsPhone }: Omit<Occupied, 'remedy'>, recorded: boolean): Status {
  if (holdsPhone) return { state: 'busy', reason: 'The phone’s address is still published, but another service answers there, so Mercury left it alone.' }
  return recorded ? { state: 'busy', reason: `${description} Mercury left it alone.` } : { state: 'off' }
}

function destination(forward: string): string {
  try {
    return new URL(forward.includes('://') ? forward : `tcp://${forward}`).host || 'another service'
  } catch {
    return 'another service'
  }
}

async function mapping(address: string | undefined, target: string): Promise<Mapping> {
  const read = config.parse(await status(['serve']))
  if (!read) return 'free'
  const url = address ? new URL(address) : undefined
  const port = url?.port || '443'
  const where = address ?? 'this computer’s Tailscale address'
  const here = (name: string) => name.endsWith(`:${port}`)
  const shared = (part: z.infer<typeof ports>) => Object.entries(part.AllowFunnel ?? {}).some(([name, on]) => on && here(name))
  const sites = (part: z.infer<typeof ports>) => Object.keys(part.Web ?? {}).filter(here)
  const occupied = (description: string, remedy: string, holdsPhone = false): Occupied => ({ description, remedy, holdsPhone })
  const foreground = Object.values(read.Foreground ?? {})
  if (shared(read) || foreground.some(shared)) return occupied(`Tailscale Funnel uses ${where}.`, 'Stop that Funnel where you started it, then type /phone on.')
  const service = (part: z.infer<typeof ports>): Mapping => {
    const names = sites(part)
    const tcp = part.TCP?.[port]
    if (!tcp && names.length === 0) return 'free'
    const elsewhere = (forward: string, flag: string) => occupied(`Tailscale forwards ${where} to ${destination(forward)}.`, `If you no longer need that service, run tailscale serve --${flag}=${port} off, then type /phone on.`)
    if (tcp?.TCPForward && names.length === 0 && Object.keys(tcp).length === (tcp.TerminateTLS ? 2 : 1)) {
      if (tcp.TerminateTLS && (!url || tcp.TerminateTLS === url.hostname) && tcp.TCPForward === new URL(target).host) return 'tcp'
      return elsewhere(tcp.TCPForward, tcp.TerminateTLS ? 'tls-terminated-tcp' : 'tcp')
    }
    const host = url ? `${url.hostname}:${port}` : names[0]
    const site = host ? part.Web?.[host] : undefined
    const root = site?.Handlers['/']
    if (tcp?.HTTPS && Object.keys(tcp).length === 1 && names.length === 1 && site && Object.keys(site).length === 1 && Object.keys(site.Handlers).length === 1 && root?.Proxy && Object.keys(root).length === 1) {
      return root.Proxy === target ? 'web' : elsewhere(root.Proxy, 'https')
    }
    return occupied(`Tailscale has more than one setting or a different service on ${where}.`, 'Run tailscale serve status to see what uses the address and stop it before typing /phone on.')
  }
  for (const part of foreground) {
    const held = service(part)
    if (held !== 'free') return occupied(`A foreground Tailscale service uses ${where}.`, 'Press Ctrl+C in the terminal running it, then type /phone on.', held === 'tcp' || held === 'web')
  }
  return service(read)
}

function serveCommand(kind: Handler, address: string, target: string, action: 'publish' | 'remove'): string[] {
  const port = new URL(address).port || '443'
  if (kind === 'web') return ['serve', '--bg', `--https=${port}`, target, ...(action === 'remove' ? ['off'] : [])]
  const tls = `--tls-terminated-tcp=${port}`
  return action === 'remove' ? ['serve', tls, 'off'] : ['serve', '--bg', tls, `tcp://${new URL(target).host}`]
}

const TAILSCALE_UNREAD = 'Check that Tailscale is installed, running and signed in, then type /phone on again.'
const EARLIER_DOOR: Status = { state: 'busy', reason: 'Tailscale still points this computer’s address at an earlier phone door: type /phone off, then /phone on again.' }
const savedMapping = (folder: string) => phoneFile(folder, 'serve.json', value => owned.parse(value), null)

async function removeMapping(saved: ReturnType<typeof savedMapping>, vacantPort?: number): Promise<Status> {
  const previous = saved.get()
  if (!previous && vacantPort === undefined) return { state: 'off' }
  let address = previous?.address
  try {
    const target = previous?.target ?? `http://${DOOR_HOST}:${vacantPort}`
    if (!address) {
      const candidate = await mapping(undefined, target)
      if (candidate === 'free') return { state: 'off' }
      if (typeof candidate === 'object') return leftAlone(candidate, false)
      address = (await self(443)).address
    }
    const current = await mapping(address, target)
    if (typeof current === 'object') return leftAlone(current, previous !== null)
    if (!previous && current === 'free') return { state: 'off' }
    if (current !== 'free') {
      if (!previous && vacantPort !== undefined && await listensAt(vacantPort)) {
        return { state: 'busy', reason: `The phone’s address is still published, but another program answers on port ${vacantPort}, so Mercury left it alone.` }
      }
      const answer = await run(serveCommand(current, address, target, 'remove'))
      const remaining = await mapping(address, target)
      if (remaining !== 'free') {
        if (typeof remaining === 'object') return leftAlone(remaining, previous !== null)
        if (remaining !== current) return { state: 'busy', reason: `The service on ${address} changed. Check tailscale serve status, then type /phone off again.` }
        const subject = answer.code !== 0 && !answer.timedOut ? `Tailscale refused to remove ${address}. It` : `The address ${address}`
        return { state: 'unavailable', address, reason: `${subject} is still published and points at the closed door. Type /phone off again to remove it.` }
      }
    }
    if (!previous) return { state: 'off', reason: `The phone’s address ${address} was still published from an earlier Mercury home and is now taken down.` }
    saved.set(null)
    return { state: 'off' }
  } catch (error) {
    passedOver(error)
    if (!address) return { state: 'off' }
    if (error instanceof TailscaleLacking && error.lacks === 'running') return { state: 'unavailable', address, reason: `Tailscale could not be reached to remove ${address}. Start Tailscale, then type /phone off.` }
    return { state: 'unavailable', address }
  }
}

export function rememberedPhoneReach(folder: string): string | null {
  return savedMapping(folder).get()?.address ?? null
}

export async function closePhoneReach(folder: string, vacantPort?: number): Promise<string | void> {
  const result = await removeMapping(savedMapping(folder), vacantPort)
  if (result.state === 'off' || result.state === 'busy') return result.reason
  const reason = result.reason ?? `Mercury could not confirm whether Tailscale removed ${result.address}. Check Tailscale, then type /phone off again.`
  return `The door is closed on this computer. ${reason}`
}

export const loginDigest = (login: string): string => createHash('sha256').update(login).digest('hex')

export function serveReach(door: Door, disconnected: () => void, port: number) {
  const saved = savedMapping(door.folder)
  let active: Serve | null = null
  let removeOrigin: (() => void) | undefined
  const switchTo = (next: Serve | null) => {
    if (active?.address === next?.address && active?.login === next?.login && active?.kind === next?.kind && active?.id === next?.id) {
      if (active && next) active.addresses = next.addresses
      return
    }
    removeOrigin?.()
    if (active) disconnected()
    active = next
    removeOrigin = next ? door.ownOrigin(next.address, peer => next.kind === 'web'
      ? peer === 'web'
      : typeof peer === 'object' && next.id !== undefined && peer.id !== next.id && (peer.login === null || peer.login === next.login)) : undefined
  }
  let transport: Handler | undefined = saved.get() ? saved.get()?.kind ?? 'web' : undefined
  let localId: string | undefined
  door.identifyForwarder(async sourcePort => {
    if (transport !== 'tcp') return transport
    const peer = await identify(sourcePort)
    return typeof peer === 'object' && peer.id === localId ? 'self' : peer
  })
  let owner = saved.get()?.login
  let enabled = saved.get() !== null
  const closing = new AbortController()
  let ended = false
  let idle: ReturnType<typeof startTimeout> | undefined
  let last: PhoneGlance | undefined
  let queue = Promise.resolve()
  type Action = 'on' | 'off' | 'look'
  const update = async (action: Action): Promise<Status> => {
    if (action === 'off') return removeMapping(saved)
    const previous = saved.get()
    if (action === 'look' && (!enabled || !previous)) return { state: 'off' }
    const node = await self(port)
    localId = node.id
    const login = loginDigest(node.login)
    if (previous && previous.address !== node.address) return { state: 'busy', reason: `Tailscale no longer points ${previous.address} at the phone’s door: type /phone off, then /phone on again.` }
    if (owner && owner !== login) return { state: 'busy', reason: 'Tailscale is signed in to a different account: sign back in, or type /phone off and then /phone on to use the new account.' }
    const target = previous?.target ?? door.localOrigin
    const current = await mapping(node.address, target)
    if (typeof current === 'object') return blockedOn(current)
    if (current !== 'free' && target !== door.localOrigin) return EARLIER_DOOR
    if (action === 'look' && current === 'free') return { state: 'lost', reason: 'Tailscale no longer publishes the phone’s address: type /phone on again.' }
    if ((action === 'on' || current === 'tcp') && !node.id) return { state: 'unavailable', reason: TAILSCALE_UNREAD }
    const webRemains = (): Status => {
      if (!previous) saved.set({ address: node.address, target: door.localOrigin, login })
      transport = 'web'
      switchTo({ ...node, kind: 'web' })
      return { state: 'on', address: node.address, reason: 'The earlier address still works. Each browser needs its own code until Tailscale can identify the phone.' }
    }
    let kind: Handler = current === 'web' ? 'web' : 'tcp'
    if (action === 'on' && current !== 'tcp') {
      const address = node.address
      const local = door.localOrigin
      if (current === 'web') {
        switchTo(null)
        transport = undefined
        await run(serveCommand('web', address, local, 'remove'))
        const left = await mapping(address, local)
        if (left !== 'free') {
          if (typeof left === 'object') return blockedOn(left)
          return left === 'web' ? webRemains() : { state: 'busy', reason: 'The address changed. Type /phone on again.' }
        }
      }
      if (active) delete active.answer
      transport = 'tcp'
      const result = await run(serveCommand('tcp', address, local, 'publish'), 5000)
      const published = await mapping(address, local)
      if (published !== 'tcp') {
        if (published === 'free' && current === 'web') {
          await run(serveCommand('web', address, local, 'publish'), 5000)
          if (await mapping(address, local) === 'web') return webRemains()
        }
        const message = `${result.stdout}\n${result.stderr}`
        const consent = /https:\/\/(?:login|console)\.tailscale\.com\/[^\s]+/.exec(message)?.[0]
        if (consent) return { state: 'consent', consent }
        if (/\bhttps(?: cert(?:ificate)?s?)? (?:is |are )?(?:disabled|off|not enabled)\b/i.test(message)) {
          return { state: 'unavailable', reason: 'HTTPS certificates are off for this Tailscale network. On the DNS page of the Tailscale admin console, under HTTPS Certificates, select Enable HTTPS, then type /phone on again.' }
        }
        return typeof published === 'object' ? blockedOn(published) : { state: 'unavailable', reason: 'Tailscale did not publish the phone’s address: type /phone on again in a moment.' }
      }
      kind = 'tcp'
    }
    if (action === 'on' && (current !== 'tcp' || !previous?.login)) saved.set({ address: node.address, target: door.localOrigin, login, kind: 'tcp' })
    transport = kind
    owner = login
    if (ended) return { state: 'off' }
    switchTo({ ...node, kind })
    return { state: 'on', address: node.address }
  }

  function request(action: Action): Promise<Status> {
    const result = queue.then(async (): Promise<Status> => {
      if (ended) return { state: 'off' }
      if (idle) stopTimeout(idle)
      if (action === 'off') {
        enabled = false
        transport = undefined
        switchTo(null)
      }
      let state: Status
      try {
        state = await update(action)
      } catch (error) {
        if (error instanceof TailscaleLacking) state = { state: 'lacking', lacks: error.lacks, reason: error.message }
        else {
          passedOver(error)
          state = { state: 'unavailable', reason: TAILSCALE_UNREAD }
        }
      }
      if (state.state === 'busy' || state.state === 'lost') switchTo(null)
      if (action === 'on') {
        enabled = saved.get() !== null
        if (state.state !== 'on') switchTo(null)
      }
      if (action === 'off' && !saved.get()) owner = undefined
      last = { at: Date.now(), reach: reachAtGlance(state) }
      if (!ended && enabled) idle = startTimeout(() => void glance(), PHONE_IDLE_MS).unref()
      return state
    })
    queue = result.then(() => {})
    return result
  }

  const checked = async (action: 'on' | 'look'): Promise<Status> => {
    const status = await request(action)
    const publication = active
    if (ended || status.state !== 'on' || !publication || publication.kind !== 'tcp') return status
    if (publication.answer === true) return { ...status, answered: true }
    if (!publication.answer) {
      const checking = answersAt(publication, closing.signal)
      publication.answer = checking
      void checking.then(answered => {
        if (publication.answer !== checking) return
        if (answered) publication.answer = true
        else delete publication.answer
      })
    }
    if (action === 'look') return { ...status, answered: false }
    const answered = await publication.answer
    if (publication !== active) return { state: 'unavailable', reason: TAILSCALE_UNREAD }
    return { ...status, answered }
  }

  let reading: Promise<void> | undefined
  const glance = async (): Promise<PhoneGlance | undefined> => {
    await queue
    if (last === undefined || Date.now() < last.at || Date.now() - last.at >= PHONE_GLANCE_MS) {
      reading ??= checked('look').then(() => { reading = undefined })
      await reading
    }
    return last?.reach === 'ready' ? { ...last, answered: active?.answer === true } : last
  }
  door.operatorAct('serve-on', () => checked('on'))
  door.operatorAct('serve-look', () => checked('look'))
  door.operatorAct('serve-glance', glance)
  door.operatorAct('serve-off', () => request('off'))
  door.onApproach(async host => {
    const previous = saved.get()
    if (!enabled || previous?.target !== door.localOrigin || new URL(previous.address).host !== host) return
    await glance()
  })
  door.onEnd(async why => {
    ended = true
    closing.abort()
    if (idle) stopTimeout(idle)
    await queue
    switchTo(null)
    if (why === 'off') return closePhoneReach(door.folder)
  })
  const refresh = async () => {
    if (!enabled) return null
    const state = await request('look')
    return state.state === 'on' ? active : null
  }
  let checking: Promise<boolean> | undefined
  async function confirm(expected: Serve): Promise<boolean> {
    try {
      const node = await self(port)
      const same = node.address === expected.address && node.login === expected.login && node.id === expected.id && await mapping(node.address, door.localOrigin) === expected.kind
      if (active !== expected) return false
      switchTo(same ? { ...node, kind: expected.kind } : null)
      return same
    } catch (error) {
      passedOver(error)
      return false
    }
  }
  function confirmPairing() {
    if (!active) return false
    checking ??= confirm(active).finally(() => { checking = undefined })
    return checking
  }
  function forSetup(): PhoneGlance['reach'] | undefined {
    if (!enabled) return 'off'
    if (last && Date.now() >= last.at && Date.now() - last.at < PHONE_GLANCE_MS) return last.reach
    void glance()
    return undefined
  }
  void refresh()
  return { refresh, confirmPairing, forSetup, current: () => active }
}
