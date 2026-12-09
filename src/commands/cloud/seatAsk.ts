import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { modalComputeRate, runnerComputeSeconds } from '../../models/hosting/costs.js'
import { hostDirectory } from '../../models/hosting/store.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'
import { formatDuration } from '../../platform/text/format.js'
import { stripTerminalControls } from '../../platform/text/strings.js'

export const CLOUD_SEAT_NO_SCREEN_REFUSAL = 'A cloud crewmate needs your yes on this computer’s screen, and there is none here, so nothing was started.'

export type CloudSeatCardPlan = {
  readonly title: string
  readonly subtitle: string
  readonly lines: readonly string[]
  readonly yesLabel: string
  readonly cancelLabel: string
  readonly legend: string
}

export type CloudSeatCardInput = {
  readonly seat: string
  readonly target: string
  readonly vendor: 'box' | 'modal' | 'vast'
  readonly model: string
  readonly task: string
  readonly modelBudgetUsd: number
  readonly maxCalls: number
  readonly maxSeconds: number
  readonly capUsd?: number
  readonly ratePerHourUsd?: number
  readonly estimatedComputeUsd?: number
  readonly resume?: { readonly lastRef?: string; readonly leftUsd: number; readonly lost?: boolean }
}

export type CloudSeatAskOutcome =
  | { readonly outcome: 'approved' }
  | { readonly outcome: 'declined'; readonly reason: string }
  | { readonly outcome: 'no-screen'; readonly reason: string }

const MAX_ASK_BYTES = 32_768
const activeHosts = new Map<string, { server: Server; folder?: string }>()
let cleanupRegistered = false

const money = (usd: number): string => '$' + usd.toFixed(2)
const minutes = (seconds: number): string => (seconds % 60 === 0 ? `${seconds / 60} min` : formatDuration(seconds * 1000))

function clipOneLine(text: string, maxChars: number): string {
  const flat = stripTerminalControls(text).replace(/\s+/g, ' ').trim()
  const chars = Array.from(flat)
  return chars.length <= maxChars ? flat : `${chars.slice(0, maxChars - 1).join('')}…`
}

function addressFile(sessionId: string): string | null {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null
  return join(hostDirectory(), 'seat-asks', sessionId)
}

export function buildCloudSeatCard(input: CloudSeatCardInput): CloudSeatCardPlan {
  const taskLine = clipOneLine(input.task, 60)
  const budget = input.resume ? input.resume.leftUsd : input.modelBudgetUsd
  const seenBy = input.vendor === 'modal'
    ? 'SEEN BY · Modal runs the sandbox and can read what is sent, everything that runs there, and the board posts that name this seat'
    : input.vendor === 'vast'
      ? 'SEEN BY · whoever hosts that Vast.ai machine can read what is sent, everything that runs there, and the board posts that name this seat'
      : `SEEN BY · whoever runs ${input.target} can read what is sent, everything that runs there, and the board posts that name this seat`

  const bills: string[] = []
  if (input.vendor === 'modal' && input.capUsd !== undefined) {
    const life = runnerComputeSeconds(input.capUsd, modalComputeRate, input.maxSeconds * 1000)
    bills.push(`BILLS · Modal bills your account for a sandbox · ${money(modalComputeRate)}/hr · at most ${money(input.capUsd)} of compute: Modal stops it after ${minutes(life)} · a volume and network are extra`)
  } else if (input.vendor === 'vast' && input.ratePerHourUsd !== undefined) {
    const est = input.estimatedComputeUsd ?? (input.ratePerHourUsd * input.maxSeconds) / 3600
    bills.push(`BILLS · Vast.ai bills your account for the machine · ${money(input.ratePerHourUsd)}/hr · ~${money(est)} for ${minutes(input.maxSeconds)} (an estimate, not a cap)`)
  }
  bills.push(`BILLS · model calls on your accounts · no new call once they have cost ${money(budget)} or after ${input.maxCalls} calls`)

  const lines = [
    'SENDS · every file of this commit, secrets in them included, the task, and this build of Mercury · not its history, nothing uncommitted, nothing from outside this repository',
    seenBy,
    'RUNS · without permission prompts, as the SSH user on that machine · this computer makes its model calls, so no key or sign-in goes there',
    ...bills,
    'WAKES · its posts to the lead, its captain and its team can start turns of this session, on this session’s model · at most one waking a minute',
    `ENDS · when it finishes, when you stop it, or after ${minutes(input.maxSeconds)} · stopping is done from this computer`,
  ]

  const title = input.resume !== undefined
    ? input.resume.lost === true
      ? `The machine of ${input.seat} is gone · its last commit is at ${input.resume.lastRef ?? 'none'} · work it had not committed is lost`
      : `Resume ${input.seat} on ${input.target}`
    : `Start a crewmate on ${input.target}`

  const yesLabel = input.resume !== undefined
    ? `Start it again on ${input.target} · ${money(budget)} of its budget is left`
    : input.vendor === 'modal' && input.capUsd !== undefined
      ? `Rent a Modal sandbox (at most ${money(input.capUsd)}) and start it · up to ${money(budget)} of model calls`
      : `Start it on ${input.target} · up to ${money(budget)} of model calls`

  return {
    title,
    subtitle: `${input.seat} · ${input.model} · ${taskLine}`,
    lines,
    yesLabel,
    cancelLabel: 'Cancel',
    legend: '↑↓ choose · ↵ continue · esc cancels · nothing has left this computer',
  }
}

function closeHost(sessionId: string): void {
  const entry = activeHosts.get(sessionId)
  if (entry === undefined) return
  activeHosts.delete(sessionId)
  entry.server.close()
  const path = addressFile(sessionId)
  if (path !== null) rmSync(path, { force: true })
  if (entry.folder !== undefined) rmSync(entry.folder, { recursive: true, force: true })
}

function readOneLine(socket: Socket): Promise<string | null> {
  return new Promise(resolve => {
    let text = ''
    let done = false
    const finish = (value: string | null): void => {
      if (done) return
      done = true
      socket.off('data', onData)
      socket.off('end', onEnd)
      socket.off('error', onEnd)
      resolve(value)
    }
    const onData = (chunk: string): void => {
      text += chunk
      if (Buffer.byteLength(text, 'utf8') > MAX_ASK_BYTES) return finish(null)
      const nl = text.indexOf('\n')
      if (nl >= 0) finish(text.slice(0, nl))
    }
    const onEnd = (): void => finish(null)
    socket.setEncoding('utf8')
    socket.on('data', onData)
    socket.on('end', onEnd)
    socket.on('error', onEnd)
  })
}

export async function openCloudSeatAskHost(
  sessionId: string,
  onAsk: (plan: CloudSeatCardPlan, signal: AbortSignal) => Promise<boolean>,
): Promise<() => void> {
  const path = addressFile(sessionId)
  if (path === null) return () => {}
  closeHost(sessionId)
  const folder = process.platform === 'win32' ? undefined : mkdtempSync(join(tmpdir(), 'mercury-seat-ask-'))
  const address = folder === undefined ? `\\\\.\\pipe\\mercury-seat-ask-${randomUUID()}` : join(folder, 'ask.sock')
  const server = createServer(socket => {
    const controller = new AbortController()
    socket.on('close', () => controller.abort())
    void (async () => {
      try {
        const line = await readOneLine(socket)
        if (line === null) { socket.end(JSON.stringify({ approved: false }) + '\n'); return }
        const parsed = JSON.parse(line) as { plan?: CloudSeatCardPlan } | null
        const plan = parsed?.plan
        if (!plan || typeof plan.title !== 'string' || !Array.isArray(plan.lines) || typeof plan.yesLabel !== 'string') {
          socket.end(JSON.stringify({ approved: false }) + '\n')
          return
        }
        const approved = await onAsk(plan, controller.signal)
        if (!socket.destroyed) socket.end(JSON.stringify({ approved }) + '\n')
      } catch (error) {
        passedOver(error)
        if (!socket.destroyed) socket.end(JSON.stringify({ approved: false }) + '\n')
      }
    })()
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(address, resolve)
    })
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    publishAtomicSync(path, address + '\n', { mode: 0o600 })
  } catch (error) {
    server.close()
    if (folder !== undefined) rmSync(folder, { recursive: true, force: true })
    throw error
  }
  activeHosts.set(sessionId, { server, ...(folder === undefined ? {} : { folder }) })
  if (!cleanupRegistered) {
    cleanupRegistered = true
    registerCleanup(async () => {
      for (const id of [...activeHosts.keys()]) closeHost(id)
    })
  }
  return () => closeHost(sessionId)
}

export async function askOperatorForCloudSeat(
  sessionId: string,
  plan: CloudSeatCardPlan,
  signal: AbortSignal,
): Promise<CloudSeatAskOutcome> {
  if (signal.aborted) return { outcome: 'declined', reason: 'Nothing was started.' }
  const path = addressFile(sessionId)
  if (path === null || !existsSync(path)) {
    return { outcome: 'no-screen', reason: CLOUD_SEAT_NO_SCREEN_REFUSAL }
  }
  let address: string
  try {
    address = readFileSync(path, 'utf8').trim()
  } catch {
    return { outcome: 'no-screen', reason: CLOUD_SEAT_NO_SCREEN_REFUSAL }
  }
  if (!address) return { outcome: 'no-screen', reason: CLOUD_SEAT_NO_SCREEN_REFUSAL }

  return new Promise<CloudSeatAskOutcome>(resolve => {
    let settled = false
    const finish = (result: CloudSeatAskOutcome): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve(result)
    }
    const socket = connect(address)
    const onAbort = (): void => {
      socket.destroy()
      finish({ outcome: 'declined', reason: 'Nothing was started.' })
    }
    signal.addEventListener('abort', onAbort, { once: true })

    let response = ''
    let connected = false
    socket.setEncoding('utf8')
    socket.once('connect', () => {
      connected = true
      socket.write(JSON.stringify({ plan }) + '\n')
    })
    socket.on('data', (chunk: string) => {
      response += chunk
      const nl = response.indexOf('\n')
      if (nl < 0) return
      try {
        const parsed = JSON.parse(response.slice(0, nl)) as { approved?: unknown }
        if (parsed.approved === true) finish({ outcome: 'approved' })
        else finish({ outcome: 'declined', reason: 'Nothing was started.' })
      } catch {
        finish({ outcome: 'declined', reason: 'Nothing was started.' })
      }
      socket.end()
    })
    socket.once('error', () => {
      finish(connected ? { outcome: 'declined', reason: 'Nothing was started.' } : { outcome: 'no-screen', reason: CLOUD_SEAT_NO_SCREEN_REFUSAL })
    })
    socket.once('close', () => {
      finish(connected ? { outcome: 'declined', reason: 'Nothing was started.' } : { outcome: 'no-screen', reason: CLOUD_SEAT_NO_SCREEN_REFUSAL })
    })
  })
}
