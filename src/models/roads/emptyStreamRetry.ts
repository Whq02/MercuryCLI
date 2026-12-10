import { EMPTY_STREAM_END_MARKER, retrySeconds } from '../../engine/requests/recoveryBudget.js'
import { jitterRetryDelay } from '../../engine/requests/retryJitter.js'
import { createSystemAPIErrorMessage } from '../../engine/message-shapes/systemMessages.js'
import type { SystemAPIErrorMessage } from '../../engine/message-shapes/message.js'
import { BUSY_RETRY_RUNGS_MS, busyRetryScale } from './busyRetry.js'

export const EMPTY_STREAM_TRIES = 3

export function emptyStreamRetryWaitMs(scale: number = busyRetryScale()): number {
  const rungMs = Math.max(1, Math.round(BUSY_RETRY_RUNGS_MS[0]! * scale))
  const floorMs = Math.max(1, Math.ceil(rungMs * 0.75))
  return Math.min(Math.max(floorMs, Math.round(jitterRetryDelay(rungMs, 'symmetric'))), Math.ceil(rungMs * 1.25))
}

const NO_VISIBLE_OUTPUT_MARKER = 'ended the stream before any visible output'

function emptyStreamEndWords(provider: string, detail: string, hadInvisibleEvents = false): string {
  return `${provider} ${hadInvisibleEvents ? NO_VISIBLE_OUTPUT_MARKER : EMPTY_STREAM_END_MARKER} (${detail})`
}

export function emptyStreamRetryNotice(args: { provider: string; detail: string; cause?: unknown; attempt: number; waitMs: number; hadInvisibleEvents?: boolean }): SystemAPIErrorMessage {
  const error = new Error(emptyStreamEndWords(args.provider, args.detail, args.hadInvisibleEvents === true))
  if (args.cause instanceof Error) Object.assign(error, { cause: args.cause })
  return createSystemAPIErrorMessage(error, args.waitMs, args.attempt, EMPTY_STREAM_TRIES)
}

export function emptyStreamSpentWords(provider: string, elapsedMs: number, tries: number = EMPTY_STREAM_TRIES, hadInvisibleEvents = false): string {
  return `${provider} ${hadInvisibleEvents ? NO_VISIBLE_OUTPUT_MARKER : EMPTY_STREAM_END_MARKER} ${tries} times in a row over ${retrySeconds(elapsedMs)}`
}
