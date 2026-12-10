import { modalComputeRate, runnerComputeSeconds } from '../../models/hosting/costs.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { callerInsideMercury } from '../../platform/processes/operatorCaller.js'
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

type CloudSeatAskDoorFn = (card: CloudSeatCardPlan, signal: AbortSignal) => Promise<CloudSeatAskOutcome>
type InProcessCloudSeatHandler = (card: CloudSeatCardPlan, signal: AbortSignal) => Promise<boolean>

let runnerAskDoor: CloudSeatAskDoorFn | null = null
const inProcessHandlers = new Map<string, InProcessCloudSeatHandler>()

const money = (usd: number): string => '$' + usd.toFixed(2)
const minutes = (seconds: number): string => (seconds % 60 === 0 ? `${seconds / 60} min` : formatDuration(seconds * 1000))

function clipOneLine(text: string, maxChars: number): string {
  const flat = stripTerminalControls(text).replace(/\s+/g, ' ').trim()
  const chars = Array.from(flat)
  return chars.length <= maxChars ? flat : `${chars.slice(0, maxChars - 1).join('')}…`
}

export function sanitizeCloudSeatCardPlan(raw: unknown): CloudSeatCardPlan | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (
    typeof r.title !== 'string' ||
    typeof r.subtitle !== 'string' ||
    !Array.isArray(r.lines) ||
    r.lines.some(line => typeof line !== 'string') ||
    typeof r.yesLabel !== 'string' ||
    typeof r.cancelLabel !== 'string' ||
    typeof r.legend !== 'string'
  ) {
    return null
  }
  return {
    title: clipOneLine(r.title, 240),
    subtitle: clipOneLine(r.subtitle, 240),
    lines: (r.lines as string[]).slice(0, 16).map(line => clipOneLine(line, 400)),
    yesLabel: clipOneLine(r.yesLabel, 200),
    cancelLabel: clipOneLine(r.cancelLabel, 80),
    legend: clipOneLine(r.legend, 200),
  }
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

export function registerCloudSeatAskDoor(door: CloudSeatAskDoorFn): void {
  runnerAskDoor = door
}

export function registerInProcessCloudSeatAskHandler(sessionId: string, handler: InProcessCloudSeatHandler): () => void {
  inProcessHandlers.set(sessionId, handler)
  return () => {
    if (inProcessHandlers.get(sessionId) === handler) inProcessHandlers.delete(sessionId)
  }
}

export async function answerCloudSeatAskThroughDaemon(
  sessionId: string,
  requestId: string,
  allow: boolean,
): Promise<boolean> {
  if ((await callerInsideMercury()) !== null) return false
  try {
    const [{ daemonControlRpc }, { SESSION_VERBS }] = await Promise.all([
      import('../../daemon/control/controlSocket.js'),
      import('../../daemon/runner-wire/sessionVerbs.js'),
    ])
    const reply = await daemonControlRpc({
      op: SESSION_VERBS.sessionControl.daemon.op,
      action: SESSION_VERBS.answerCloudSeatAsk.daemon.action,
      sessionId,
      by: `screen:${process.pid}`,
      requestId,
      allow,
    })
    return reply.ok === true
  } catch (error) {
    passedOver(error)
    return false
  }
}

export async function askOperatorForCloudSeat(
  sessionId: string,
  card: CloudSeatCardPlan,
  signal: AbortSignal,
): Promise<CloudSeatAskOutcome> {
  if (signal.aborted) {
    return { outcome: 'declined', reason: 'Cloud crewmate launch was cancelled before confirmation.' }
  }
  const inProcess = inProcessHandlers.get(sessionId)
  if (inProcess !== undefined) {
    if ((await callerInsideMercury()) !== null) {
      return { outcome: 'no-screen', reason: CLOUD_SEAT_NO_SCREEN_REFUSAL }
    }
    const approved = await inProcess(card, signal)
    return approved
      ? { outcome: 'approved' }
      : { outcome: 'declined', reason: 'You declined to start this cloud crewmate, so nothing was started.' }
  }
  if (runnerAskDoor === null) {
    return { outcome: 'no-screen', reason: CLOUD_SEAT_NO_SCREEN_REFUSAL }
  }
  try {
    return await runnerAskDoor(card, signal)
  } catch (error) {
    passedOver(error)
    if (signal.aborted) {
      return { outcome: 'declined', reason: 'Cloud crewmate launch was cancelled before confirmation.' }
    }
    return { outcome: 'no-screen', reason: CLOUD_SEAT_NO_SCREEN_REFUSAL }
  }
}
