import { z } from 'zod'
import { isProofShapeRun, proofShapeReason } from '../../../models/roads/privacyLevel.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { execFileNoThrowWithCwd } from '../../../platform/processes/execFileNoThrow.js'
import { resolveExecutable } from '../../../platform/processes/which.js'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { PHONE_GLANCE_MS, type PhoneGlance } from '../glance.ts'
import type { Door } from '../seam.ts'
import { phoneFile } from './state.ts'

type Serve = { address: string; login: string; addresses: readonly string[] }
export type TailscaleLack = 'app' | 'running' | 'sign-in' | 'names' | 'fenced'
type Status = { state: 'off' | 'on' | 'busy' | 'unavailable' | 'consent' | 'lacking'; address?: string; reason?: string; consent?: string; lacks?: TailscaleLack }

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
const owned = z.object({ address: z.string().regex(/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/), target: z.string().regex(/^http:\/\/127\.0\.0\.1:\d+$/) }).nullable()
const machine = z.object({
  BackendState: z.literal('Running'),
  Self: z.object({ DNSName: z.string(), UserID: z.int().positive(), TailscaleIPs: z.array(z.string()) }),
  User: z.record(z.string(), z.object({ LoginName: z.string() })),
})
const ports = z.object({
  TCP: z.record(z.string(), z.object({ HTTPS: z.boolean().optional() })).optional(),
  Web: z.record(z.string(), z.object({ Handlers: z.record(z.string(), z.object({ Proxy: z.string().optional() })) })).optional(),
  AllowFunnel: z.record(z.string(), z.boolean()).optional(),
})
const config = ports.extend({ Foreground: z.record(z.string(), ports).optional() }).nullable()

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
  const found = resolveExecutable('tailscale') ?? (process.platform === 'darwin' ? resolveExecutable(MAC_APP_CLI) : null)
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

const SIGNED_OUT = new Set(['NeedsLogin', 'NeedsMachineAuth', 'NoState'])

async function self(): Promise<Serve> {
  const read = await status([])
  const backend = typeof read === 'object' && read !== null ? (read as { BackendState?: unknown }).BackendState : undefined
  if (typeof backend === 'string' && SIGNED_OUT.has(backend)) throw new TailscaleLacking('sign-in', 'Tailscale is not signed in.')
  if (backend !== 'Running') throw new TailscaleLacking('running', 'Tailscale is not connected.')
  const { Self, User } = machine.parse(read)
  const dns = Self.DNSName.replace(/\.$/, '').toLowerCase()
  const login = User[Self.UserID]?.LoginName
  if (!login || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(dns)) throw new TailscaleLacking('names', 'Tailscale gives this computer no name a phone can reach.')
  return { address: `https://${dns}`, login, addresses: Self.TailscaleIPs }
}

async function mapping(address: string, target: string): Promise<'free' | 'matches' | 'busy'> {
  const read = config.parse(await status(['serve']))
  if (!read) return 'free'
  const host = `${new URL(address).hostname}:443`
  const at443 = (name: string) => name.endsWith(':443')
  const shared = (part: z.infer<typeof ports>) => Object.entries(part.AllowFunnel ?? {}).some(([name, on]) => on && at443(name))
  const sites = (part: z.infer<typeof ports>) => Object.keys(part.Web ?? {}).filter(at443)
  if (shared(read) || Object.values(read.Foreground ?? {}).some(part => shared(part) || part.TCP?.['443'] || sites(part).length)) return 'busy'
  const names = sites(read)
  const tcp = read.TCP?.['443']
  if (!tcp && names.length === 0) return 'free'
  const handlers = read.Web?.[host]?.Handlers
  if (!tcp?.HTTPS || names.length !== 1 || !handlers || Object.keys(handlers).length !== 1 || handlers['/']?.Proxy !== target) return 'busy'
  return 'matches'
}

const flags = ['serve', '--bg', '--https=443']
const busy: Status = { state: 'busy', reason: 'Another service already uses this computer’s Tailscale address, so Mercury left its settings alone.' }
const TAILSCALE_UNREAD = 'Check that Tailscale is installed, running and signed in, then type /phone on again.'
const EARLIER_DOOR: Status = { state: 'busy', reason: 'Tailscale still points this computer’s address at an earlier phone door: type /phone off, then /phone on again.' }
const savedMapping = (folder: string) => phoneFile(folder, 'serve.json', value => owned.parse(value), null)

async function removeMapping(saved: ReturnType<typeof savedMapping>): Promise<Status> {
  const previous = saved.get()
  if (!previous) return { state: 'off' }
  const { address, target } = previous
  try {
    const current = await mapping(address, target)
    if (current === 'busy') return { ...busy, reason: `Tailscale no longer points ${address} at the phone’s door, so Mercury left its settings alone.` }
    if (current === 'matches') {
      await run([...flags, target, 'off'])
      if (await mapping(address, target) !== 'free') return { state: 'unavailable', address }
    }
    saved.set(null)
    return { state: 'off' }
  } catch (error) {
    passedOver(error)
    return { state: 'unavailable', address }
  }
}

export function rememberedPhoneReach(folder: string): string | null {
  return savedMapping(folder).get()?.address ?? null
}

export async function closePhoneReach(folder: string): Promise<string | void> {
  const result = await removeMapping(savedMapping(folder))
  if (result.state === 'off') return
  const reason = result.reason ?? `Its Tailscale address ${result.address} could not be removed. Start Tailscale, then type /phone off.`
  return `The door is closed on this computer. ${reason}`
}

export function serveReach(door: Door, disconnected: () => void) {
  const saved = savedMapping(door.folder)
  let active: Serve | null = null
  let removeOrigin: (() => void) | undefined
  const switchTo = (next: Serve | null) => {
    if (active?.address === next?.address && active?.login === next?.login) {
      active = next
      return
    }
    removeOrigin?.()
    if (active) disconnected()
    active = next
    removeOrigin = next ? door.ownOrigin(next.address) : undefined
  }
  const update = async (action: 'on' | 'off' | 'status'): Promise<Status> => {
    if (action === 'off') return removeMapping(saved)
    const previous = saved.get()
    const node = await self()
    const target = previous?.target ?? door.localOrigin
    if (previous && previous.address !== node.address) return busy
    const current = await mapping(node.address, target)
    if (current === 'busy' || (current === 'matches' && !previous)) return busy
    if (current === 'matches' && target !== door.localOrigin) return EARLIER_DOOR
    if (current === 'free') {
      if (previous) saved.set(null)
      if (action === 'status') return { state: 'off', address: node.address }
      const result = await run([...flags, door.localOrigin], 5000)
      if (await mapping(node.address, door.localOrigin) !== 'matches') {
        const consent = /https:\/\/(?:login|console)\.tailscale\.com\/[^\s]+/.exec(`${result.stdout}\n${result.stderr}`)?.[0]
        if (consent) return { state: 'consent', consent }
        return { state: 'unavailable', reason: 'Tailscale did not publish the phone’s address: type /phone on again in a moment.' }
      }
      saved.set({ address: node.address, target: door.localOrigin })
    }
    switchTo(node)
    return { state: 'on', address: node.address }
  }
  let last: PhoneGlance | null = null
  const note = (status: Status): Status => {
    last = { at: Date.now(), reach: reachAtGlance(status) }
    return status
  }
  let queue = Promise.resolve()
  function request(action: 'on' | 'off' | 'status'): Promise<Status> {
    const result = queue.then(async () => {
      if (action === 'off') switchTo(null)
      try {
        const state = await update(action)
        if (state.state !== 'on') switchTo(null)
        return state
      } catch (error) {
        switchTo(null)
        if (error instanceof TailscaleLacking) return { state: 'lacking', lacks: error.lacks, reason: error.message } as const
        passedOver(error)
        return { state: 'unavailable', reason: TAILSCALE_UNREAD } as const
      }
    }).then(note)
    queue = result.then(() => {})
    return result
  }
  const look = async (): Promise<Status> => {
    const previous = saved.get()
    if (!previous) return { state: 'off' }
    try {
      const node = await self()
      if (node.address !== previous.address) return { state: 'busy', reason: `Tailscale no longer points ${previous.address} at the phone’s door: type /phone off, then /phone on again.` }
      const current = await mapping(node.address, previous.target)
      if (current === 'matches' && previous.target !== door.localOrigin) return EARLIER_DOOR
      if (current === 'matches') return active?.address === node.address && active.login === node.login ? { state: 'on', address: node.address } : { state: 'unavailable', reason: 'Tailscale publishes the phone’s address again, and the door takes it back when you type /phone on.' }
      return current === 'busy' ? busy : { state: 'unavailable', reason: 'Tailscale no longer publishes the phone’s address: type /phone on again.' }
    } catch (error) {
      if (error instanceof TailscaleLacking) return { state: 'lacking', lacks: error.lacks, reason: error.message }
      passedOver(error)
      return { state: 'unavailable', reason: TAILSCALE_UNREAD }
    }
  }
  const looked = (): Promise<Status> => {
    const result = queue.then(look).then(note)
    queue = result.then(() => {})
    return result
  }
  door.operatorAct('serve-on', () => request('on'))
  door.operatorAct('serve-status', () => request('status'))
  door.operatorAct('serve-look', looked)
  door.operatorAct('serve-glance', async () => {
    await queue
    if (last === null || Date.now() - last.at >= PHONE_GLANCE_MS) await looked()
    return last
  })
  door.operatorAct('serve-off', () => request('off'))
  door.onEnd(async why => {
    await queue
    switchTo(null)
    if (why === 'off') return closePhoneReach(door.folder)
  })
  const refresh = async () => {
    if (saved.get()) await request('status')
    return active
  }
  let checking: Promise<boolean> | undefined
  async function confirm(expected: Serve): Promise<boolean> {
    try {
      const node = await self()
      const same = node.address === expected.address && node.login === expected.login && await mapping(node.address, door.localOrigin) === 'matches'
      if (active !== expected) return false
      switchTo(same ? node : null)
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
  void refresh()
  return { refresh, confirmPairing, current: () => active }
}
