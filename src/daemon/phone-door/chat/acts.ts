import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { readSessionAsks } from '../../../engine/connector/seatProjections.js'
import { sleep } from '../../../platform/async/sleep.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { readSessionWorkers } from '../../concourse-workers/concourseWorkers.js'
import { checkParams, checkResult } from '../../runner-wire/methods.js'
import { SESSION_VERBS } from '../../runner-wire/sessionVerbs.js'
import { chatIdOf, chatNameOf, requestIdOf, type ChatName, type Connection, type Door, type Heard, type ServedProfile } from '../seam.js'
import type { ChatId } from '../wire/directory.ts'
import type { Receipt, SentPrompt } from '../wire/session.ts'
import { MISSING_INPUT } from './entries.js'
import type { Watches } from './watch.js'
import { answerFor } from './answers.js'
import type { Lines } from './lines.js'

const SAY_WITHIN_MS = 20_000
const ACT_WITHIN_MS = 10_000
const LISTED_WITHIN_MS = 10_000
const LISTED_LOOK_MS = 25
const CONTROL = SESSION_VERBS.sessionControl.daemon.op
const NO_SUCH_CHAT: Receipt = { to: 'refused', why: 'no_such_chat' }
const REFUSED_BEFORE_READ: ReadonlySet<string> = new Set(['ETOOLARGE', 'EPROTO', 'ESTARTING', 'EAUTH', 'EOPERATOR'])

type Reached = { readonly name: ChatName; readonly profile: ServedProfile }
type Reply = Awaited<ReturnType<ServedProfile['rpc']>>

function nothingReached(reply: Reply): string | null {
  return !reply.ok && (reply.frameWritten === false || REFUSED_BEFORE_READ.has(reply.code)) ? reply.error : null
}

export type Acts = {
  start(from: Connection, frame: Heard<'start'>): Promise<void>
  say(from: Connection, frame: Heard<'say'>): Promise<void>
  withdraw(from: Connection, frame: Heard<'withdraw'>): Promise<void>
  interrupt(from: Connection, frame: Heard<'interrupt'>): Promise<void>
  answer(from: Connection, frame: Heard<'answer'>): Promise<void>
  setModel(from: Connection, frame: Heard<'set_model'>): Promise<void>
}

function issueWords(issues: ReadonlyArray<{ path: string; message: string }>): string {
  return issues.map(issue => `${issue.path || 'the value'} ${issue.message}`).join('; ')
}

export function createActs(door: Pick<Door, 'place' | 'profile' | 'workspaceOf' | 'chatChanged' | 'phoneLine' | 'phoneStart'>, lines: Lines, watches: Pick<Watches, 'missingInput' | 'shownChildCall'>, listedWithinMs = LISTED_WITHIN_MS): Acts {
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

  const dispatched = async (from: Connection, profile: ServedProfile, prompt: SentPrompt, to: { readonly workspaceDir: string } | { readonly targetSessionId: string }) => {
    const words = typeof prompt.content === 'string' ? prompt.content : prompt.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('\n')
    lines.said(prompt.id, from.device)
    return profile.rpc(
      {
        op: SESSION_VERBS.sendWords.daemon.op,
        clientMessageId: prompt.id,
        prompt: words === '' ? '(attachment)' : words,
        workspaceDir: '',
        ...to,
        by: `operator:${by(from)}`,
        sentAt: prompt.sent_at,
        ...(typeof prompt.content === 'string'
          ? {}
          : { content: prompt.content.map(block => (block.type === 'text' ? block : { type: 'image', source: { type: 'base64', media_type: block.media_type, data: block.data } })) }),
      },
      { timeoutMs: SAY_WITHIN_MS },
    )
  }

  const listed = async (name: ChatName): Promise<boolean> => {
    const until = Date.now() + listedWithinMs
    while (door.place(name) === null && Date.now() < until) await sleep(LISTED_LOOK_MS)
    return door.place(name) !== null
  }

  return {
    async start(from, frame) {
      const placed = door.workspaceOf(frame.folder)
      const profile = placed === null || String(placed.profile) !== frame.profile ? null : door.profile(placed.profile)
      if (placed === null || profile === null) return receipt(from, frame.op, { to: 'refused', why: 'no_such_folder' })
      const checked = checkParams(SESSION_VERBS.sendWords.runner.name, frame.prompt)
      if (!checked.ok) return receipt(from, frame.op, { to: 'not_delivered', words: `a prompt Mercury does not take: ${issueWords(checked.issues)}` })
      const begun = door.phoneStart()
      const reply = await dispatched(from, profile, frame.prompt, { workspaceDir: placed.workspace })
      if (reply.ok && reply.sessionId !== undefined) {
        const name = { profile: placed.profile, session: reply.sessionId }
        if (reply.replay === undefined) begun(name)
        door.chatChanged(name)
        if (await listed(name)) return receipt(from, frame.op, { to: 'start', chat: chatIdOf(name) })
        return logForDebugging(`[phone-door] the chat begun in ${placed.workspace} is ${reply.sessionId} and the list does not hold it yet: no receipt`)
      }
      const unreached = nothingReached(reply)
      if (unreached !== null) return receipt(from, frame.op, { to: 'not_delivered', words: unreached })
      if (reply.ok || reply.code !== 'EREFUSED') return logForDebugging(`[phone-door] a chat begun in ${placed.workspace} was not confirmed: ${reply.ok ? 'no session was named' : reply.error}`)
      if (reply.heldReason !== undefined) {
        const back = await profile.rpc({ op: SESSION_VERBS.concourseWithdraw.daemon.op, clientMessageId: frame.prompt.id }, { timeoutMs: ACT_WITHIN_MS })
        if (!back.ok || back.withdrawn !== true) return logForDebugging(`[phone-door] a chat begun in ${placed.workspace} is held and was not taken back: ${reply.error}`)
      }
      receipt(from, frame.op, { to: 'not_delivered', words: reply.error })
    },

    async say(from, frame) {
      const reached = reach(frame.chat)
      if (reached === null) return receipt(from, frame.op, NO_SUCH_CHAT)
      const checked = checkParams(SESSION_VERBS.sendWords.runner.name, frame.prompt)
      if (!checked.ok) return receipt(from, frame.op, { to: 'not_delivered', words: `a prompt Mercury does not take: ${issueWords(checked.issues)}` })
      const line = door.phoneLine(reached.name)
      const reply = await dispatched(from, reached.profile, frame.prompt, { targetSessionId: reached.name.session }).catch((error: unknown) => {
        line.dropped()
        throw error
      })
      if (reply.ok ? reply.replay === undefined : reply.code === 'EUNCONFIRMED') line.taken()
      else line.dropped()
      if (reply.ok) return receipt(from, frame.op, { to: 'say', result: reply.replay === undefined ? { accepted: true } : { accepted: false, reason: 'duplicate' } })
      const unreached = nothingReached(reply)
      if (unreached !== null) return receipt(from, frame.op, { to: 'not_delivered', words: unreached })
      if (reply.code !== 'EREFUSED' || reply.heldReason !== undefined) return logForDebugging(`[phone-door] a line for ${reached.name.session} waits or did not reach the session: ${reply.error}`)
      receipt(from, frame.op, stopped(reached) ? { to: 'refused', why: 'ended' } : { to: 'not_delivered', words: reply.error })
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
      const unreached = nothingReached(reply)
      if (unreached !== null) return receipt(from, frame.op, { to: 'not_delivered', words: unreached })
      logForDebugging(`[phone-door] a take-back in ${reached.name.session} was not answered: ${reply.ok ? reply.detail : reply.error}`)
    },

    async interrupt(from, frame) {
      const reached = reach(frame.chat)
      if (reached === null) return receipt(from, frame.op, NO_SUCH_CHAT)
      const reply = await reached.profile.rpc(
        { op: CONTROL, action: SESSION_VERBS.interrupt.daemon.action, sessionId: reached.name.session, by: by(from), turnId: frame.turn, clientOpId: once(from, frame.op) },
        { timeoutMs: ACT_WITHIN_MS },
      )
      receipt(from, frame.op, { to: 'interrupt', result: { interrupted: reply.ok && reply.outcome === 'applied' } })
    },

    async answer(from, frame) {
      const reached = reach(frame.chat)
      if (reached === null) return receipt(from, frame.op, NO_SUCH_CHAT)
      const checked = checkResult(SESSION_VERBS.answerAsk.runner.name, frame.answer)
      if (!checked.ok) return receipt(from, frame.op, { to: 'not_answered', words: `an answer Mercury does not take: ${issueWords(checked.issues)}` })
      const requestId = requestIdOf(frame.ask)
      const missing = watches.missingInput(frame.chat, requestId)
      if (missing !== undefined && checked.value.outcome === 'allow') return receipt(from, frame.op, { to: 'not_answered', words: MISSING_INPUT })
      const asked = missing === undefined
        ? readSessionAsks(reached.name.session, reached.profile.daemonDir)?.asks.find(standing => standing.requestId === requestId)
        : { toolName: missing, input: {} }
      if (asked === undefined) return receipt(from, frame.op, { to: 'answer', taken: false })
      if (checked.value.outcome === 'allow' && 'named' in asked && asked.named && asked.agentId !== undefined) {
        const shown = watches.shownChildCall(from, frame.chat, requestId)
        if (!shown || shown.agent_id !== asked.agentId || shown.tool_use_id !== asked.toolUseId || shown.tool_name !== asked.toolName || !isDeepStrictEqual(shown.input, asked.input)) {
          return receipt(from, frame.op, { to: 'not_answered', words: 'This request cannot be allowed from the phone. Answer it at the computer or deny it here.' })
        }
      }
      const built = answerFor(asked, checked.value)
      if (!built.ok) return receipt(from, frame.op, { to: 'not_answered', words: built.words })
      const reply = await reached.profile.rpc(
        { op: CONTROL, action: SESSION_VERBS.answerAsk.daemon.action, sessionId: reached.name.session, by: by(from), requestId, allow: checked.value.outcome === 'allow', answer: built.answer, clientOpId: once(from, frame.op) },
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
      const unreached = nothingReached(reply)
      if (unreached !== null) return receipt(from, frame.op, { to: 'not_switched', words: unreached })
      if (!reply.ok) return logForDebugging(`[phone-door] a model switch in ${reached.name.session} was not answered: ${reply.error}`)
      if (reply.outcome === 'refused') return receipt(from, frame.op, { to: 'not_switched', words: reply.detail ?? '' })
      receipt(from, frame.op, { to: 'set_model', result: { model: frame.model, at: reply.outcome === 'queued' ? 'turn_end' : 'now' } })
    },
  }
}
