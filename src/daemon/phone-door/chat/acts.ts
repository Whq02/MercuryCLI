import { createHash } from 'node:crypto'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { UUID_REGEX } from '../../../platform/primitives/uuid.js'
import { readSessionWorkers } from '../../concourse-workers/concourseWorkers.js'
import { checkParams, checkResult } from '../../runner-wire/methods.js'
import { SESSION_VERBS } from '../../runner-wire/sessionVerbs.js'
import { chatNameOf, requestIdOf, type ChatName, type Connection, type Door, type Heard, type ServedProfile } from '../seam.js'
import type { ChatId } from '../wire/directory.ts'
import type { Receipt } from '../wire/session.ts'
import type { Lines } from './lines.js'

const SAY_WITHIN_MS = 20_000
const ACT_WITHIN_MS = 10_000
const CONTROL = SESSION_VERBS.sessionControl.daemon.op
const NO_SUCH_CHAT: Receipt = { to: 'refused', why: 'no_such_chat' }

type Reached = { readonly name: ChatName; readonly profile: ServedProfile }

export type Acts = {
  say(from: Connection, frame: Heard<'say'>): Promise<void>
  withdraw(from: Connection, frame: Heard<'withdraw'>): Promise<void>
  interrupt(from: Connection, frame: Heard<'interrupt'>): Promise<void>
  answer(from: Connection, frame: Heard<'answer'>): Promise<void>
  setModel(from: Connection, frame: Heard<'set_model'>): Promise<void>
}

function issueWords(issues: ReadonlyArray<{ path: string; message: string }>): string {
  return issues.map(issue => `${issue.path || 'the value'} ${issue.message}`).join('; ')
}

export function createActs(door: Pick<Door, 'place' | 'profile'>, lines: Lines, turnOf: (chat: ChatName) => string | null): Acts {
  const reach = (chat: ChatId): Reached | null => {
    const name = chatNameOf(chat)
    const profile = name === null ? null : door.profile(name.profile)
    return name === null || profile === null || door.place(name) === null ? null : { name, profile }
  }

  const receipt = (from: Connection, op: string, told: Receipt): void => {
    from.tell({ kind: 'receipt', op, receipt: told })
  }

  const stopped = ({ name, profile }: Reached): boolean =>
    Object.values(readSessionWorkers(profile.daemonDir)).some(record => record.sessionId === name.session && record.endedAt === undefined && record.stoppedAt !== undefined)

  const by = (from: Connection): string => `phone:${from.device}`
  const once = (from: Connection, op: string): string => createHash('sha256').update(`${from.device}\n${op}`).digest('hex')

  return {
    async say(from, frame) {
      const reached = reach(frame.chat)
      if (reached === null) return receipt(from, frame.op, NO_SUCH_CHAT)
      const checked = checkParams(SESSION_VERBS.sendWords.runner.name, frame.prompt)
      if (!checked.ok) return from.refuse(`a prompt Mercury does not take: ${issueWords(checked.issues)}`)
      const prompt = frame.prompt
      if (!UUID_REGEX.test(prompt.id)) return from.refuse(`a prompt's id must be a UUID: ${prompt.id.slice(0, 40)}`)
      const words = typeof prompt.content === 'string' ? prompt.content : prompt.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('\n')
      lines.said(prompt.id, from.device)
      const reply = await reached.profile.rpc(
        {
          op: SESSION_VERBS.sendWords.daemon.op,
          clientMessageId: prompt.id,
          prompt: words === '' ? '(attachment)' : words,
          workspaceDir: '',
          targetSessionId: reached.name.session,
          by: `operator:${by(from)}`,
          sentAt: prompt.sent_at,
          ...(typeof prompt.content === 'string'
            ? {}
            : { content: prompt.content.map(block => (block.type === 'text' ? block : { type: 'image', source: { type: 'base64', media_type: block.media_type, data: block.data } })) }),
        },
        { timeoutMs: SAY_WITHIN_MS },
      )
      if (reply.ok) return receipt(from, frame.op, { to: 'say', result: reply.replay === undefined ? { accepted: true } : { accepted: false, reason: 'duplicate' } })
      if (reply.code !== 'EUNCONFIRMED' && reply.heldReason === undefined && stopped(reached)) return receipt(from, frame.op, { to: 'refused', why: 'ended' })
      logForDebugging(`[phone-door] a line for ${reached.name.session} was not taken: ${reply.error}`)
    },

    async withdraw(from, frame) {
      const reached = reach(frame.chat)
      if (reached === null) return receipt(from, frame.op, NO_SUCH_CHAT)
      const reply = await reached.profile.rpc(
        { op: CONTROL, action: SESSION_VERBS.withdrawSend.daemon.action, sessionId: reached.name.session, by: by(from), clientMessageId: frame.id },
        { timeoutMs: ACT_WITHIN_MS },
      )
      if (reply.ok && reply.withdrawn === true) return receipt(from, frame.op, { to: 'withdraw', result: { withdrawn: true, text: reply.text ?? '' } })
      if (reply.ok && reply.withdrawn === false && reply.reason !== undefined) return receipt(from, frame.op, { to: 'withdraw', result: { withdrawn: false, reason: reply.reason } })
      logForDebugging(`[phone-door] a take-back in ${reached.name.session} was not answered: ${reply.ok ? reply.detail : reply.error}`)
    },

    async interrupt(from, frame) {
      const reached = reach(frame.chat)
      if (reached === null) return receipt(from, frame.op, NO_SUCH_CHAT)
      if (turnOf(reached.name) !== frame.turn) return receipt(from, frame.op, { to: 'interrupt', result: { interrupted: false } })
      const reply = await reached.profile.rpc(
        { op: CONTROL, action: SESSION_VERBS.interrupt.daemon.action, sessionId: reached.name.session, by: by(from), clientOpId: once(from, frame.op) },
        { timeoutMs: ACT_WITHIN_MS },
      )
      receipt(from, frame.op, { to: 'interrupt', result: { interrupted: reply.ok && reply.outcome === 'applied' } })
    },

    async answer(from, frame) {
      const reached = reach(frame.chat)
      if (reached === null) return receipt(from, frame.op, NO_SUCH_CHAT)
      const checked = checkResult(SESSION_VERBS.answerAsk.runner.name, frame.answer)
      if (!checked.ok) return from.refuse(`an answer Mercury does not take: ${issueWords(checked.issues)}`)
      const answer = checked.value
      const reply = await reached.profile.rpc(
        {
          op: CONTROL,
          action: SESSION_VERBS.answerAsk.daemon.action,
          sessionId: reached.name.session,
          by: by(from),
          requestId: requestIdOf(frame.ask),
          allow: answer.outcome === 'allow',
          answer:
            answer.outcome === 'allow'
              ? { ...(answer.input === undefined ? {} : { updatedInput: answer.input }), ...(answer.rules === undefined ? {} : { permissionUpdates: answer.rules }) }
              : { ...(answer.message === undefined ? {} : { feedback: answer.message }), ...(answer.stop === true ? { interrupt: true } : {}) },
          clientOpId: once(from, frame.op),
        },
        { timeoutMs: ACT_WITHIN_MS },
      )
      receipt(from, frame.op, { to: 'answer', taken: reply.ok && reply.outcome === 'applied' })
    },

    async setModel(from, frame) {
      const reached = reach(frame.chat)
      if (reached === null) return receipt(from, frame.op, NO_SUCH_CHAT)
      const reply = await reached.profile.rpc(
        { op: CONTROL, action: SESSION_VERBS.setModel.daemon.action, sessionId: reached.name.session, by: by(from), model: frame.model },
        { timeoutMs: ACT_WITHIN_MS },
      )
      if (!reply.ok) return logForDebugging(`[phone-door] a model switch in ${reached.name.session} was not answered: ${reply.error}`)
      if (reply.outcome === 'refused') return receipt(from, frame.op, { to: 'no_such_model' })
      receipt(from, frame.op, { to: 'set_model', result: { model: frame.model, at: reply.outcome === 'queued' ? 'turn_end' : 'now' } })
    },
  }
}
