import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PAIRING_PATH } from '../../src/daemon/phone-door/wire/pairing.ts'
import { ask, startGateDaemon, stopGateDaemon, type GateDaemon } from './controlGateDaemon.ts'
import { alive, doorPhone, type DoorPhone, freePort, listens, writePhoneApp } from './doorPhone.ts'
import { FIXTURE_API_KEY, seedFirstRun } from './firstRunSeed.ts'
import { type FixtureApi, startFixtureApi, type ScriptedTurn } from './fixtureApi.ts'
import { standInTailscale } from './standInTailscale.ts'
import { untilAsync } from './untilAsync.ts'

const PROTO = 22
const NOWHERE = 'http://127.0.0.1:1'
const MOVES_WITHIN_MS = 30_000

export type DoorReply = { ok?: boolean; code?: string; error?: string; sessionId?: string; door?: { state: 'open' | 'closed'; setUp?: string } }

export type DoorProfile = {
  readonly id: number
  readonly home: string
  readonly folders: readonly string[]
  readonly fixture: FixtureApi
  pid(): number
  start(): Promise<void>
  stop(): Promise<void>
  line(words: string, folder: string): Promise<DoorReply>
}

export type DoorComputer = {
  readonly origin: string
  readonly published: string
  readonly profiles: readonly DoorProfile[]
  keeper(): number | undefined
  keptBy(id: number): Promise<boolean>
  phone(life: string, wire?: number): DoorPhone
  secondPhone(device: string): Promise<(life: string) => Promise<DoorPhone>>
  close(): Promise<void>
}

export type DoorProfileNeeds = { readonly turns: ScriptedTurn[]; readonly env?: Record<string, string> }

export async function doorComputer(root: string, device: string, needs: readonly DoorProfileNeeds[]): Promise<DoorComputer> {
  const first = join(root, 'm')
  const homeOf = (id: number): string => (id === 1 ? first : `${first}${id}`)
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const app = join(root, 'app')
  const tailscale = standInTailscale(root)
  const daemons = new Map<number, GateDaemon>()
  writePhoneApp(app)
  if (needs.length > 1) {
    mkdirSync(first, { recursive: true })
    writeFileSync(join(first, 'profiles.json'), JSON.stringify({ profiles: needs.slice(1).map((_, n) => ({ id: n + 2 })) }))
  }
  const profiles: DoorProfile[] = []
  for (const [n, need] of needs.entries()) {
    const id = n + 1
    const home = homeOf(id)
    const base = join(root, `root-${id}`)
    const folders = ['work', 'work-2'].map(name => join(base, name))
    for (const folder of folders) {
      mkdirSync(folder, { recursive: true })
      for (const words of [['init', '-q'], ['-c', 'user.name=proof', '-c', 'user.email=proof@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'first']]) spawnSync('git', words, { cwd: folder })
    }
    seedFirstRun(home, [...folders])
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ phone: { port, app } }))
    const fixture = await startFixtureApi(need.turns, { jsonForNonStream: true })
    const env = { ...tailscale.env, ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: fixture.url, HTTPS_PROXY: NOWHERE, HTTP_PROXY: NOWHERE, NO_PROXY: '127.0.0.1,localhost', MERCURY_BOOT_PREFLIGHT: '0', ...need.env }
    const verb = (frame: Record<string, unknown>): Promise<DoorReply> => {
      const daemon = daemons.get(id)
      return daemon === undefined ? Promise.resolve({ ok: false, code: 'ENOCONN', error: `the daemon of profile ${id} is not running` }) : (ask(daemon.sock, { proto: PROTO, auth: daemon.key, ...frame }) as Promise<DoorReply>)
    }
    profiles.push({
      id,
      home,
      folders,
      fixture,
      pid: () => (JSON.parse(readFileSync(join(home, 'daemon', 'daemon.json'), 'utf8')) as { pid: number }).pid,
      start: async () => void daemons.set(id, await startGateDaemon(base, env, home)),
      async stop() {
        const daemon = daemons.get(id)
        daemons.delete(id)
        if (daemon !== undefined) await stopGateDaemon(daemon)
      },
      line: (words, folder) => verb({ op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir: folder, prompt: words, by: 'operator' }),
    })
  }
  const record = join(first, 'phone-door', 'door.json')
  const keeper = (): number | undefined => {
    const kept = existsSync(record) ? (JSON.parse(readFileSync(record, 'utf8')) as { host?: { pid: number } | null }).host?.pid : undefined
    return profiles.find(profile => daemons.has(profile.id) && profile.pid() === kept)?.id
  }
  const pairedAs = async (named: string, opened: DoorReply): Promise<number> => {
    const code = new URLSearchParams(new URL(opened.door?.setUp ?? origin).hash.slice(1)).get('pair') ?? ''
    const paired = await fetch(origin + PAIRING_PATH, { method: 'POST', keepalive: false, headers: { Host: new URL(tailscale.address).host, Origin: tailscale.address, Connection: 'close', 'Content-Type': 'application/json' }, body: JSON.stringify({ device: named, code }) })
    return paired.status
  }
  const made: DoorComputer = {
    origin,
    published: tailscale.address,
    profiles,
    keeper,
    keptBy: id => untilAsync(async () => keeper() === id && (await listens(port)), MOVES_WITHIN_MS, 25),
    phone(life, wire = 1) {
      const glass = doorPhone(origin, '', tailscale.address)
      glass.say({ kind: 'hello', wire, device, life })
      return glass
    },
    async secondPhone(named) {
      const daemon = daemons.get(keeper() ?? 1)!
      const again = (await ask(daemon.sock, { proto: PROTO, auth: daemon.key, op: 'phone-door', do: 'pair' })) as DoorReply
      tailscale.present('two')
      const status = await pairedAs(named, again)
      tailscale.present('one')
      if (status !== 204) throw new Error(`the door in ${root} did not pair a second phone: ${JSON.stringify({ again, status })}`)
      return async life => {
        tailscale.present('two')
        const glass = doorPhone(origin, '', tailscale.address)
        glass.say({ kind: 'hello', wire: 1, device: named, life })
        await untilAsync(() => glass.frames.some(frame => frame.kind === 'welcome'), MOVES_WITHIN_MS, 25)
        tailscale.present('one')
        return glass
      }
    },
    async close() {
      for (const profile of profiles) {
        await profile.stop().catch(() => undefined)
        await profile.fixture.close()
      }
    },
  }
  try {
    for (const profile of profiles) await profile.start()
    const keeperDaemon = daemons.get(1)!
    const opened = (await ask(keeperDaemon.sock, { proto: PROTO, auth: keeperDaemon.key, op: 'phone-door', do: 'open', agreed: true })) as DoorReply
    tailscale.present('one')
    const status = await pairedAs(device, opened)
    if (opened.door?.state !== 'open' || status !== 204) throw new Error(`the door in ${root} did not open and pair the phone: ${JSON.stringify({ opened, status })}`)
    return made
  } catch (error) {
    await made.close()
    throw error
  }
}

export const daemonGone = (pid: number): Promise<boolean> => untilAsync(() => !alive(pid), MOVES_WITHIN_MS, 25)
