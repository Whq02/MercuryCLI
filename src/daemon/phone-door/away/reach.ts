import { z } from 'zod'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { execFileNoThrowWithCwd } from '../../../platform/processes/execFileNoThrow.js'
import { resolveExecutable } from '../../../platform/processes/which.js'
import type { Door } from '../seam.ts'
import { phoneFile } from './state.ts'

type Serve = { address: string; login: string; addresses: readonly string[] }
type Status = { state: 'off' | 'on' | 'busy' | 'unavailable' | 'consent'; address?: string; reason?: string; consent?: string }
const owned = z.object({ address: z.string(), target: z.string() }).nullable()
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

async function run(args: string[], timeout = 900) {
  const cli = resolveExecutable('tailscale') ?? (process.platform === 'darwin' ? resolveExecutable('/Applications/Tailscale.app/Contents/MacOS/Tailscale') : null)
  if (cli === null) throw new Error('Install Tailscale first.')
  return execFileNoThrowWithCwd(cli, args, { env: { TAILSCALE_BE_CLI: '1' }, stdin: 'ignore', timeout, maxBuffer: 4 * 1024 * 1024 })
}

async function status(args: string[]): Promise<unknown> {
  const result = await run([...args, 'status', '--json'])
  if (result.code !== 0) throw new Error('Check that Tailscale is running.')
  return JSON.parse(result.stdout)
}

async function self(): Promise<Serve> {
  const { Self, User } = machine.parse(await status([]))
  const dns = Self.DNSName.replace(/\.$/, '').toLowerCase()
  const login = User[Self.UserID]?.LoginName
  if (!login || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(dns)) throw new Error('Sign in to Tailscale and turn on MagicDNS.')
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

export function serveReach(door: Door, disconnected: () => void) {
  const saved = phoneFile(door.folder, 'serve.json', value => owned.parse(value), null)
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
  const busy: Status = { state: 'busy', reason: 'Another service uses this address. Its settings were left alone.' }
  const flags = ['serve', '--bg', '--https=443']
  const update = async (action: 'on' | 'off' | 'status'): Promise<Status> => {
    const previous = saved.get()
    if (action === 'off') {
      if (!previous) return { state: 'off' }
      const { address, target } = previous
      const current = await mapping(address, target)
      if (current === 'busy') return busy
      if (current === 'matches') {
        await run([...flags, target, 'off'])
        if (await mapping(address, target) !== 'free') return { state: 'unavailable', reason: 'Tailscale still reports this address. Check Serve status.' }
      }
      saved.set(null)
      return { state: 'off' }
    }
    const node = await self()
    const target = previous?.target ?? door.localOrigin
    if (previous && previous.address !== node.address) return busy
    const current = await mapping(node.address, target)
    if (current === 'busy' || (current === 'matches' && !previous)) return busy
    if (current === 'matches' && target !== door.localOrigin) return { state: 'busy', reason: 'Turn off the previous phone address first.' }
    if (current === 'free') {
      if (previous) saved.set(null)
      if (action === 'status') return { state: 'off', address: node.address }
      const result = await run([...flags, door.localOrigin], 5000)
      if (await mapping(node.address, door.localOrigin) !== 'matches') {
        const consent = /https:\/\/(?:login|console)\.tailscale\.com\/[^\s]+/.exec(`${result.stdout}\n${result.stderr}`)?.[0]
        if (consent) return { state: 'consent', consent }
        return { state: 'unavailable', reason: 'Tailscale did not publish the phone address.' }
      }
      saved.set({ address: node.address, target: door.localOrigin })
    }
    switchTo(node)
    return { state: 'on', address: node.address }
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
        passedOver(error)
        return { state: 'unavailable', reason: 'Check that Tailscale is installed, running and signed in.' } as const
      }
    })
    queue = result.then(() => {})
    return result
  }
  door.operatorAct('serve-on', () => request('on'))
  door.operatorAct('serve-status', () => request('status'))
  door.operatorAct('serve-off', () => request('off'))
  door.onEnd(async why => {
    if (why === 'off') await request('off')
    else await queue
    switchTo(null)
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
