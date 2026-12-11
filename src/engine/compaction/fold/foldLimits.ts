import { formatTokens } from '../../../platform/text/format.js'

export const POST_FOLD_MAX_FILES_TO_RESTORE = 5
export const POST_FOLD_TOKEN_BUDGET = 50000
export const POST_FOLD_MAX_TOKENS_PER_FILE = 5000
export const POST_FOLD_MAX_TOKENS_PER_SKILL = 5000
export const POST_FOLD_SKILLS_TOKEN_BUDGET = 25000

export const ERROR_MESSAGE_NOT_ENOUGH_MESSAGES = 'Not enough messages to compact.'
export const NO_MESSAGES_TO_FOLD = 'No messages to compact.'
export const NOTHING_TO_FOLD_KEY = 'Nothing to compact: '
const NOTHING_TO_FOLD_YET_KEY = 'Nothing to compact yet: '

export type NothingToFoldReason =
  | 'already-folded'
  | 'too-few-messages'
  | 'recent-turns-kept'
  | 'would-not-shrink'
  | { recentTurns: number; keptWholeUpTo: number }

export function isNothingToFoldMessage(message: string): boolean {
  return (
    message.startsWith(NOTHING_TO_FOLD_KEY) ||
    message.startsWith(NOTHING_TO_FOLD_YET_KEY) ||
    message === NO_MESSAGES_TO_FOLD ||
    message === ERROR_MESSAGE_NOT_ENOUGH_MESSAGES
  )
}

export function nothingToFoldLine(contextTokens: number, reason: NothingToFoldReason): string {
  const tokens = formatTokens(contextTokens)
  if (typeof reason === 'object') {
    return `${NOTHING_TO_FOLD_YET_KEY}the last fold holds what came before, and the recent turns hold ${formatTokens(reason.recentTurns)} of the ${tokens} tokens. A fold keeps up to ${formatTokens(reason.keptWholeUpTo)} tokens of the newest turns whole and needs at least two model replies older than those.`
  }
  switch (reason) {
    case 'already-folded':
      return `${NOTHING_TO_FOLD_KEY}the last fold already holds this conversation (${tokens} tokens)`
    case 'too-few-messages':
      return `${NOTHING_TO_FOLD_YET_KEY}too few messages to fold (${tokens} tokens).`
    case 'recent-turns-kept':
      return `${NOTHING_TO_FOLD_YET_KEY}the recent turns are kept whole and hold most of the ${tokens} tokens.`
    case 'would-not-shrink':
      return `${NOTHING_TO_FOLD_YET_KEY}a summary would not shrink the ${tokens} tokens.`
  }
}

export const ERROR_MESSAGE_POST_FOLD_OVER_THRESHOLD = 'Compaction cannot bring the context under its threshold'
export const ERROR_MESSAGE_PROMPT_TOO_LONG =
  'This conversation could not be compacted: too much context. Start fresh with /clear, or choose a larger context window and run /compact again.'
export const ERROR_MESSAGE_USER_ABORT = 'Compaction cancelled.'
export const ERROR_MESSAGE_INCOMPLETE_RESPONSE =
  'Compaction interrupted before a summary arrived. Try /compact again.'

export const PTL_RETRY_LIMIT = 3
export const NO_SUMMARY_RETRY_LIMIT = 2
export const SUMMARISER_WINDOW_SHARE = 0.85
export const SUMMARISER_BUDGET_FLOOR_TOKENS = 2000
export const SHAPED_RESULTS_KEEP_TOKENS = 50000
export const SHAPED_RESULT_PREVIEW_CHARS = 2000
export const SPLIT_STAND_IN_FLOOR_TOKENS = 500
export const SPLIT_STAND_IN_LANDING_SHARE = 4
export const PROVIDER_FINISH_FAULT_PREFIX = 'finish:'
export const PROVIDER_TERMINATION_NOTE = /^\[[a-z0-9_-]+\] the provider ended this response\b/i
export const ERROR_MESSAGE_NO_SUMMARY = 'The summariser produced no summary'
export const PROSE_SKIPPED_KEY = 'The prose summary was skipped'
export const UNSECTIONED_ANSWER_LABEL = "The first answer that carried none of the summary's sections, whole (the model's own words, not a summary):"
export const UNSECTIONED_ANSWER_CAP_CHARS = 2000
export const FOLD_CALL_REFUSAL =
  'Error: this call was refused and did not run. The conversation is being compacted, and no tool can run until the summary is written. Do not call a tool. Write the summary of the conversation now, as text, under the section headings asked for; the task carries on after it.'
export const PART_SUMMARY_MARKER = '[earlier turns folded into this summary for the compaction]'
export const PART_TEXT_CHUNK_CHARS = 40_000
export const PART_TEXT_CHUNK_FLOOR_CHARS = 2_000
export const MODEL_REFUSAL_STOP_KEY = 'stop_reason: refusal'
export const PTL_TRUNCATION_MARKER = '[earlier turns folded for the compaction retry]'
export const LEGACY_PTL_TRUNCATION_MARKER = '[earlier conversation truncated for compaction retry]'
export const DEGRADED_SUMMARY_LENGTH = 80
