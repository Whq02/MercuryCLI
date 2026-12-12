import { isDeepStrictEqual } from 'node:util'
import type { SessionAskProjectionV1 } from '../../../engine/connector/seatProjections.js'
import { APOLLO_REVIEW_TOOL_NAME } from '../../../tools/kit/names/apolloReview.js'
import { ASK_USER_QUESTION_TOOL_NAME } from '../../../tools/kit/names/askUserQuestion.js'
import type { PermissionAnswer } from '../../runner-wire/methods.js'

const WORDS_CAP = 4000
const DECISIONS = ['build', 'build-ask-first', 'more-questions']

type Fields = Readonly<Record<string, unknown>>

export type AskAnswer = { readonly updatedInput?: Record<string, unknown>; readonly permissionUpdates?: unknown[]; readonly feedback?: string; readonly interrupt?: true }
export type BuiltAnswer = { readonly ok: true; readonly answer: AskAnswer } | { readonly ok: false; readonly words: string }

function refused(words: string): BuiltAnswer {
  return { ok: false, words }
}

function fieldsOf(value: unknown): Fields | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null
}

function wordsIn(value: unknown): value is string {
  return typeof value === 'string' && value.length <= WORDS_CAP
}

function strangerIn(given: Fields, shown: Fields, taken: readonly string[]): string | undefined {
  return Object.keys(given).find(key => !taken.includes(key) && !Object.hasOwn(shown, key))
}

function questionAnswer(shown: Fields, given: Fields): BuiltAnswer {
  const stranger = strangerIn(given, shown, ['answers', 'annotations', 'outcome'])
  if (stranger !== undefined) return refused(`an answer to a question carries answers, annotations and outcome, and it carries ${stranger}`)
  const keys = (Array.isArray(shown.questions) ? shown.questions : []).map(asked => {
    const question = fieldsOf(asked)
    return typeof question?.id === 'string' ? question.id : String(question?.question)
  })
  const answers = fieldsOf(given.answers ?? {})
  if (answers === null) return refused('the answers to a question are a map from each question to its answer')
  for (const [key, value] of Object.entries(answers)) {
    if (!keys.includes(key)) return refused(`an answer names a question that was not asked: ${key.slice(0, 80)}`)
    if (!wordsIn(value) || value === '') return refused(`the answer to ${key.slice(0, 80)} is a string of 1 to ${WORDS_CAP} characters`)
  }
  const annotations = fieldsOf(given.annotations ?? {})
  if (annotations === null) return refused('the annotations of a question are a map from a question to its notes')
  for (const [key, value] of Object.entries(annotations)) {
    const note = fieldsOf(value)
    if (!keys.includes(key)) return refused(`an annotation names a question that was not asked: ${key.slice(0, 80)}`)
    if (note === null || Object.entries(note).some(([part, words]) => (part !== 'notes' && part !== 'preview') || !wordsIn(words))) return refused(`the annotation of ${key.slice(0, 80)} is notes and preview, each a string of at most ${WORDS_CAP} characters`)
  }
  const outcome: Fields | null = given.outcome === undefined ? { kind: 'answers-submitted' } : fieldsOf(given.outcome)
  if (outcome?.kind === 'discussion-requested') {
    if (typeof outcome.questionId !== 'string' || !keys.includes(outcome.questionId)) return refused('a wish to talk a question over names one of the questions asked')
    return { ok: true, answer: { updatedInput: { ...shown, answers, ...(Object.keys(annotations).length === 0 ? {} : { annotations }), outcome: { kind: 'discussion-requested', questionId: outcome.questionId } } } }
  }
  if (outcome?.kind !== 'answers-submitted') return refused('an answer to a question is answers-submitted or discussion-requested; to cancel it, deny it')
  const unanswered = keys.find(key => !Object.hasOwn(answers, key))
  if (unanswered !== undefined) return refused(`a question was left without an answer: ${unanswered.slice(0, 80)}`)
  return { ok: true, answer: { updatedInput: { ...shown, answers, ...(Object.keys(annotations).length === 0 ? {} : { annotations }), outcome: { kind: 'answers-submitted' } } } }
}

function reviewAnswer(shown: Fields, given: Fields): BuiltAnswer {
  const stranger = strangerIn(given, shown, ['decision', 'refineNote'])
  if (stranger !== undefined) return refused(`an answer to a review carries decision and refineNote, and it carries ${stranger}`)
  if (typeof given.decision !== 'string' || !DECISIONS.includes(given.decision)) return refused(`an allowed review names its decision, one of ${DECISIONS.join(', ')}`)
  const note = given.refineNote === undefined ? '' : given.decision === 'more-questions' && wordsIn(given.refineNote) ? given.refineNote.trim() : null
  if (note === null) return refused(`refineNote goes with more-questions and is a string of at most ${WORDS_CAP} characters`)
  return { ok: true, answer: { updatedInput: { ...shown, decision: given.decision, ...(note === '' ? {} : { refineNote: note }) } } }
}

export function answerFor(asked: Pick<SessionAskProjectionV1, 'toolName' | 'input' | 'suggestions'>, answer: PermissionAnswer): BuiltAnswer {
  if (answer.outcome === 'deny') return { ok: true, answer: { ...(answer.message === undefined ? {} : { feedback: answer.message }), ...(answer.stop === true ? { interrupt: true } : {}) } }
  const rules = answer.rules ?? []
  if (rules.some(rule => !(asked.suggestions ?? []).some(suggested => isDeepStrictEqual(suggested, rule)))) return refused('an answer may carry only the rules the ask itself suggested')
  const built: BuiltAnswer =
    asked.toolName === ASK_USER_QUESTION_TOOL_NAME
      ? questionAnswer(asked.input, answer.input ?? {})
      : asked.toolName === APOLLO_REVIEW_TOOL_NAME
        ? reviewAnswer(asked.input, answer.input ?? {})
        : answer.input === undefined
          ? { ok: true, answer: {} }
          : refused(`an allow for ${asked.toolName} carries no input: the tool runs with what the ask showed`)
  return built.ok && rules.length > 0 ? { ok: true, answer: { ...built.answer, permissionUpdates: rules } } : built
}
