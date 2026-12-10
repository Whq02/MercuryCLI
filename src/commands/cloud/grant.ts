import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { composeCloudCiArgs, loadSavedCiProfile, summarizeCloudCiRun } from '../../integrations/skills/cloudCiSkill.js'
import { prepareVastRental, type VastRentSpec } from '../../models/hosting/compute/rental.js'
import { hostDirectory } from '../../models/hosting/store.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'
import { daemonControlRpc } from '../../daemon/control/controlSocket.js'
import { daemonSpawnedHere } from '../../daemon/control/ownedDaemon.js'
import { hostRefusal, processArgv, sameProcess, type PeerProcess } from '../../platform/processes/operatorCaller.js'
import { peerRoad, readPeerProcess } from '../../platform/processes/peerProcess.js'
import { CLOUD_RUNNER_MODE_DEFAULT } from '../../platform/settings/cloudRunnerModes.js'
import { getSettingsForSource } from '../../platform/settings/settings.js'
import { stripTerminalControls } from '../../platform/text/strings.js'
import { CLOUD_WORDS as words } from './words.js'

export type CiGrant = {
  readonly session: string
  readonly repo: string
  readonly logDir: string
  readonly digest: string
  readonly target: string
  readonly capUsd?: number
  readonly vast?: { readonly askId?: number; readonly maxHourlyUsd: number; readonly maxNetworkUsd?: number }
  readonly maxSeconds: number
  readonly maxShards: number
  readonly runs: number
  readonly host?: PeerProcess
  runsLeft: number
}

type StartCi = (args: string[], io: { cwd: string; signal: AbortSignal; write(line: string): void; print(text: string): void }) => Promise<number>
type Held = { grant: CiGrant; server: Server; folder?: string }
type Frame = { say: string } | { exit: number }

const ASKER_WAIT_MS = 5000
const ASKER_LINE_MAX = 64
const SAID_MAX = 1500
const held = new Map<string, Held>()
let swept = false

export const vastOffer = (maxSeconds: number, askId: number | undefined, maxNetworkUsd?: number): VastRentSpec => ({
  vendor: 'vast', maxMs: maxSeconds * 1000, idleMs: 300_000, ...(askId === undefined ? {} : { askId }), ...(maxNetworkUsd === undefined ? {} : { maxNetworkUsd }),
})
function addressFile(session: string): string {
  if (!/^[0-9a-f-]{36}$/.test(session)) throw new Error('A cloud grant is named by a session id.')
  return join(hostDirectory(), 'grants', session)
}

export const ciGrantOf = (session: string): CiGrant | undefined => held.get(session)?.grant

export function withdrawCiGrant(session: string): void {
  const entry = held.get(session)
  if (entry === undefined) return
  held.delete(session)
  entry.server.close()
  rmSync(addressFile(session), { force: true })
  if (entry.folder !== undefined) rmSync(entry.folder, { recursive: true, force: true })
}

export async function grantCi(grant: CiGrant, start: StartCi): Promise<void> {
  withdrawCiGrant(grant.session)
  const folder = process.platform === 'win32' ? undefined : mkdtempSync(join(tmpdir(), 'mercury-cloud-'))
  const address = folder === undefined ? `\\\\.\\pipe\\mercury-cloud-${randomUUID()}` : join(folder, 'grant.sock')
  const server = createServer(socket => { void answer(grant, start, socket) })
  try {
    await new Promise<void>((listening, failed) => { server.once('error', failed); server.listen(address, listening) })
    mkdirSync(dirname(addressFile(grant.session)), { recursive: true, mode: 0o700 })
    publishAtomicSync(addressFile(grant.session), address + '\n', { mode: 0o600 })
  } catch (error) {
    server.close()
    if (folder !== undefined) rmSync(folder, { recursive: true, force: true })
    throw error
  }
  held.set(grant.session, { grant, server, ...(folder === undefined ? {} : { folder }) })
  if (swept) return
  swept = true
  registerCleanup(async () => { for (const session of [...held.keys()]) withdrawCiGrant(session) })
}

function refusal(grant: CiGrant): string | undefined {
  if (held.get(grant.session)?.grant !== grant) return words.noGrant
  if ((getSettingsForSource('userSettings')?.cloudRunners?.mode ?? CLOUD_RUNNER_MODE_DEFAULT) === 'off') return words.offForGrant
  if (grant.runsLeft < 1) return words.grantUsed(grant.runs)
  return undefined
}

async function composed(grant: CiGrant, signal: AbortSignal): Promise<string[] | { refused: string }> {
  const unfit = (error: unknown): { refused: string } => ({ refused: `${errorMessage(error)} ${words.profileFix}` })
  let saved: ReturnType<typeof loadSavedCiProfile>
  try { saved = loadSavedCiProfile(grant.repo) } catch (error) { return unfit(error) }
  if (saved === undefined) return { refused: words.profileGone }
  if (saved.digest !== grant.digest) return { refused: words.profileChanged }
  let target = grant.target
  if (grant.vast !== undefined) {
    try {
      const { offer } = await prepareVastRental(vastOffer(grant.maxSeconds, grant.vast.askId, grant.vast.maxNetworkUsd), signal)
      if (offer.dphTotal > grant.vast.maxHourlyUsd) return { refused: words.vastDearer(offer.dphTotal, grant.vast.maxHourlyUsd) }
      target = `vast:${offer.id}`
    } catch (error) { return { refused: errorMessage(error) } }
  }
  try {
    return composeCloudCiArgs(saved.profile, { target, ...(grant.capUsd === undefined ? {} : { capUsd: grant.capUsd }), ...(grant.vast?.maxNetworkUsd === undefined ? {} : { maxNetworkUsd: grant.vast.maxNetworkUsd }), maxSeconds: grant.maxSeconds, maxShards: grant.maxShards }).args
  } catch (error) { return unfit(error) }
}

const realPath = (path: string | undefined): string | undefined => {
  try {
    return path !== undefined && isAbsolute(path) ? realpathSync(path) : undefined
  } catch {
    return undefined
  }
}

function looksLikeBareCi(argv: readonly string[] | null): boolean {
  if (argv === null || argv.length < 4 || argv.length > 5) return false
  const [runtime, entry, ...verb] = argv as [string, string, ...string[]]
  const ownEntry = realPath(process.argv[1])
  return /(?:^|[\\/])node(?:\.exe)?$/.test(runtime) && ownEntry !== undefined && realPath(entry) === ownEntry && verb[0] === 'cloud' && verb[1] === 'ci' && (verb[2] === undefined || verb[2] === '--json')
}

export async function grantHost(session: string): Promise<{ host?: PeerProcess } | { refused: string }> {
  if (peerRoad() === 'key-only') return {}
  const focused = await daemonControlRpc({ op: 'sessionControl', action: 'focus', sessionId: session, by: `operator:${process.pid}` }, { timeoutMs: 10_000, knowHost: true })
  const host = focused.answeredBy
  if (!focused.ok || host === undefined) return { refused: words.hostUnknown }
  const spawned = daemonSpawnedHere()
  if (spawned !== undefined && sameProcess(spawned, host)) return { host }
  const refused = await hostRefusal(host)
  return refused === null ? { host } : { refused: words.hostInside(refused) }
}

async function asksForSession(asker: PeerProcess, grant: CiGrant): Promise<string | undefined> {
  const host = grant.host
  if (host === undefined && peerRoad() !== 'key-only') return words.hostUnknown
  const placed = await daemonControlRpc({ op: 'process-session', pid: asker.pid, startedAtMs: asker.startedAtMs, sessionId: grant.session }, { timeoutMs: 10_000, ...(host === undefined ? {} : { host }) })
  if (!placed.ok && (placed.code === 'EHOST' || placed.code === 'ENOCONN')) {
    withdrawCiGrant(grant.session)
    return words.hostGone
  }
  return placed.ok && placed.op === 'process-session' && placed.session === grant.session && looksLikeBareCi(await processArgv(asker.pid)) ? undefined : words.notThisSession
}

function askerOf(socket: Socket): Promise<PeerProcess | null> {
  return new Promise(resolve => {
    let text = ''
    const timer = startTimeout(() => resolve(null), ASKER_WAIT_MS)
    const heard = (chunk: string): void => {
      text += chunk
      const end = text.indexOf('\n')
      if (end < 0 && text.length <= ASKER_LINE_MAX) return
      socket.off('data', heard)
      stopTimeout(timer)
      const said = /^\{"pid":([1-9][0-9]*),"startedAtMs":([1-9][0-9]*)\}$/.exec(text.slice(0, Math.max(0, end)))
      resolve(said === null ? null : { pid: Number(said[1]), startedAtMs: Number(said[2]) })
    }
    socket.setEncoding('utf8')
    socket.on('data', heard)
    socket.on('close', () => { stopTimeout(timer); resolve(null) })
  })
}

async function answer(grant: CiGrant, start: StartCi, socket: Socket): Promise<void> {
  const send = (frame: Frame): void => { if (!socket.destroyed) socket.write(JSON.stringify(frame) + '\n') }
  const stop = new AbortController()
  socket.on('error', () => stop.abort(new Error('cancelled')))
  socket.on('close', () => stop.abort(new Error('cancelled')))
  let code = 1
  const peer = readPeerProcess(socket)
  try {
    const written = await askerOf(socket)
    const asker = 'unread' in peer ? (peerRoad() === 'key-only' ? written : null) : peer
    const placement = asker === null ? words.notThisSession : await asksForSession(asker, grant)
    if (placement !== undefined) { send({ say: placement }); return }
    const refused = refusal(grant)
    if (refused !== undefined) { send({ say: refused }); return }
    grant.runsLeft -= 1
    const args = await composed(grant, stop.signal)
    if (!Array.isArray(args)) { grant.runsLeft += 1; send({ say: args.refused }); return }
    const rows: Record<string, unknown>[] = []
    const said: string[] = []
    let log = ''
    mkdirSync(grant.logDir, { recursive: true, mode: 0o700 })
    const keep = (row: Record<string, unknown>): void => {
      rows.push(row)
      if (row.type === 'lease' && typeof row.runner === 'string') {
        log = join(grant.logDir, row.runner + '.log')
        writeFileSync(log, '', { mode: 0o600 })
        send({ say: words.started(row.runner, grant.target, grant.runsLeft) })
      }
      if (log === '') return
      const text = typeof row.text === 'string' ? stripTerminalControls(row.text) : ''
      if ((row.type === 'log' || row.type === 'build' || row.type === 'setup') && text !== '') appendFileSync(log, text.split('\n').map(line => `[${row.type === 'build' ? 'build' : row.type === 'setup' ? 'setup' : 'shard ' + String(row.shard)}] ${line}\n`).join(''), { mode: 0o600 })
      if (row.type === 'setup-verdict') appendFileSync(log, `[setup] exit ${String(row.code)} after ${String(row.wallMs)} ms\n`, { mode: 0o600 })
      if (row.type === 'verdict') appendFileSync(log, `[shard ${String(row.shard)}] exit ${String(row.code)} after ${String(row.wallMs)} ms\n`, { mode: 0o600 })
    }
    code = await start(['ci', ...args], { cwd: grant.repo, signal: stop.signal, write: line => keep(JSON.parse(line) as Record<string, unknown>), print: text => { said.push(text) } })
    const leased = rows.find(row => row.type === 'lease')
    const ended = rows.find(row => row.type === 'finished')
    const told = said.join('\n')
    send({ say: [...(ended === undefined ? [] : [summarizeCloudCiRun(rows, log)]), ...(ended?.reason === 'operator' ? [words.stopped(leased?.vendor)] : []), told.length > SAID_MAX ? told.slice(0, SAID_MAX) + '…' : told].filter(Boolean).join('\n') })
  } catch (error) {
    send({ say: errorMessage(error) })
  } finally {
    send({ exit: code })
    socket.end()
  }
}

export function askGrantedCi(session: string, print: (text: string) => void): Promise<number> {
  return new Promise(done => {
    let code: number | undefined
    let pending = ''
    let address: string
    try { address = readFileSync(addressFile(session), 'utf8').trim() } catch { print(words.noGrant); done(1); return }
    const socket = connect(address, () => { socket.write(JSON.stringify({ pid: process.pid, startedAtMs: Math.round(performance.timeOrigin) }) + '\n') })
    socket.setEncoding('utf8')
    socket.on('data', (text: string) => {
      const lines = (pending + text).split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) {
        const frame = JSON.parse(line) as Frame
        if ('say' in frame) { if (frame.say !== '') print(frame.say) } else code = frame.exit
      }
    })
    socket.on('error', () => { print(words.noGrant); done(1) })
    socket.on('close', hadError => {
      if (hadError) return
      if (code === undefined) print(words.screenLeft)
      done(code ?? 1)
    })
  })
}
