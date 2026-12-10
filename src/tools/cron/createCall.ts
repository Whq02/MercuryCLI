import type { ToolCall } from '../kit/tool.js'
import { isRecord } from '../../platform/primitives/isRecord.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { PeerClosed, PeerDeadline } from '../../daemon/runner-wire/peer.js'
import { RPC_METHOD_NOT_FOUND } from '../../daemon/runner-wire/errors.js'
import {
  latchScheduleRow,
  scheduleEditDoor,
  scheduleSeatObserved,
  submitSessionScheduleEdit,
  type ScheduleEditAnswer,
} from '../../daemon/saturn/sessionScheduleBridge.js'
import type { ScheduleOpRequestV1 } from '../../daemon/saturn/saturn.js'
import { cleanSaturnTitle, saturnSecretProseRefusal, saturnTitleRefusal } from '../../daemon/saturn/secretRefusal.js'
import { createLocalTime, resolveCreateTime } from './createTime.js'
import { scheduleQueued, scheduleRefusal, scheduleUnconfirmed, scheduleWarnings } from './createAnswer.js'
import { withDeadline } from '../../platform/async/deadline.js'
import type { Input, CreateOutput } from './CronCreateTool.js'

const CRON_CREATE_ANSWER_DEADLINE_MS = 10_000

async function askSchedule(edit: ScheduleOpRequestV1, signal: AbortSignal | undefined): Promise<ScheduleEditAnswer> {
  signal?.throwIfAborted()
  const controller = new AbortController()
  const seam = Number(flagEnv('MERCURY_SCHEDULE_ANSWER_DEADLINE_MS'))
  const ms = Number.isFinite(seam) && seam > 0 ? seam : CRON_CREATE_ANSWER_DEADLINE_MS
  return withDeadline(
    scheduleEditDoor()!(edit, controller.signal),
    ms,
    () => {
      const error = new PeerDeadline('schedule/edit', 0, ms)
      controller.abort(error)
      throw error
    },
    {
      signal,
      onAbort: () => {
        const reason = signal?.reason ?? new Error('Aborted')
        controller.abort(signal?.reason)
        throw reason
      },
    },
  )
}

export const cronCreateCall: ToolCall<Input, CreateOutput> = async (input, context) => {
  const promptSecret = saturnSecretProseRefusal('prompt', input.prompt)
  if (promptSecret !== null) throw new Error(`CronCreate: ${promptSecret}. Nothing was scheduled.`)
  if (input.title !== undefined) {
    const titleProblem = saturnTitleRefusal(input.title)
    if (titleProblem !== null) throw new Error(`CronCreate: ${titleProblem}. Nothing was scheduled.`)
  }
  const signal = context?.abortController?.signal
  signal?.throwIfAborted()
  const resolved = resolveCreateTime(input, Date.now())
  if (typeof resolved === 'string') throw new Error(`CronCreate: ${resolved}`)
  if (!scheduleSeatObserved()) {
    throw new Error(
      'CronCreate: nothing was scheduled. This run has no session record on the Mercury daemon, and schedules live on that record (sessions the daemon hosts have one; this run does not). Tell the user. Inside this run, ScheduleWakeup may still arm one wake of 1 to 60 minutes that ends with the run. Nothing was scheduled.',
    )
  }
  const title = input.title !== undefined ? (cleanSaturnTitle(input.title) ?? undefined) : undefined
  const edit: ScheduleOpRequestV1 = {
    op: 'add',
    schedule: {
      when: resolved.when,
      action: {
        kind: 'fire',
        prompt: input.prompt,
        ...(input.onParked !== undefined ? { onParked: input.onParked } : {}),
      },
      ...(title !== undefined ? { title } : {}),
    },
  }
  const submitLegacy = (older: boolean): { data: CreateOutput } => {
    const outcome = submitSessionScheduleEdit(edit)
    if (outcome.road === 'refused') {
      throw new Error(
        'CronCreate: nothing was scheduled. 20 schedule edits are already waiting for the daemon; wait a few seconds, then call CronCreate again. Nothing was scheduled.',
      )
    }
    return {
      data: {
        submitted: true,
        humanSchedule: resolved.humanSchedule,
        recurring: resolved.recurring,
        ...(title !== undefined ? { title } : {}),
        state: 'queued',
        note: scheduleQueued(resolved.humanSchedule, older),
      },
    }
  }
  if (scheduleEditDoor() === null) {
    return submitLegacy(false)
  }
  let answer: ScheduleEditAnswer
  try {
    answer = await askSchedule(edit, signal)
  } catch (error) {
    if (signal?.aborted) throw error
    if (isRecord(error) && error.code === RPC_METHOD_NOT_FOUND) {
      return submitLegacy(true)
    }
    const reason =
      error instanceof PeerDeadline
        ? 'The daemon did not answer within 10 seconds'
        : error instanceof PeerClosed
          ? 'The connection to the daemon closed before it answered'
          : 'The daemon did not return a usable answer'
    throw new Error(scheduleUnconfirmed(reason, resolved.humanSchedule))
  }
  if (answer.outcome !== 'applied') {
    throw new Error(scheduleRefusal(answer.detail ?? 'no schedule was applied'))
  }
  const id = answer.schedule_id
  const nextFireMs = answer.next_fire_ms
  const timeZone = answer.time_zone
  if (
    typeof id !== 'string' ||
    !/^[0-9a-f]{8}$/.test(id) ||
    typeof nextFireMs !== 'number' ||
    !Number.isFinite(nextFireMs) ||
    typeof timeZone !== 'string' ||
    timeZone === ''
  ) {
    throw new Error(
      scheduleUnconfirmed('The daemon answered without the schedule id or fire time', resolved.humanSchedule),
    )
  }
  let nextFireLocal: string
  let nextFireUtc: string
  let warnings: string[]
  try {
    nextFireLocal = createLocalTime(nextFireMs, timeZone)
    nextFireUtc = new Date(nextFireMs).toISOString()
    warnings = scheduleWarnings(answer, resolved.recurring)
  } catch {
    throw new Error(scheduleUnconfirmed('The daemon answered with an unreadable fire time', resolved.humanSchedule))
  }
  latchScheduleRow({
    id,
    when: resolved.humanSchedule,
    kind: 'fire',
    nextFireMs,
    ...(title !== undefined ? { title } : {}),
  })
  const note = `The daemon fires it within 30 seconds after ${resolved.recurring ? 'each' : 'that'} time, once the session is idle. Cancel: CronDelete with id "${id}". The user sees it on the /schedule board.`
  return {
    data: {
      submitted: true,
      humanSchedule: resolved.humanSchedule,
      recurring: resolved.recurring,
      ...(title !== undefined ? { title } : {}),
      state: 'scheduled',
      id,
      ...(resolved.recurring && input.cron !== undefined ? { cron: input.cron } : {}),
      nextFireMs,
      nextFireLocal,
      nextFireUtc,
      timeZone,
      ...(warnings.length > 0 ? { warnings } : {}),
      note,
    },
  }
}
