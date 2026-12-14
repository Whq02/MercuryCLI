import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { readSessionAsks } from '../../../engine/connector/seatProjections.js'
import { sleep } from '../../../platform/async/sleep.js'
import { errorMessage, getErrnoCode } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { admitPhoneImages } from '../../../platform/images/phoneImages.js'
import { dropStagedImages, isStagedImage, type StagedImageBlock, stageImage } from '../../../platform/images/stagedImages.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { readConcourseControlOps, readConcourseDispatchesStrict } from '../../concourse-workers/concourseDispatch.js'
import { readSessionWorkers } from '../../concourse-workers/concourseWorkers.js'
import { STAGED_IMAGES_BORN_AT } from '../../control/protocol.js'
import { checkParams, checkResult } from '../../runner-wire/methods.js'
import { SESSION_VERBS } from '../../runner-wire/sessionVerbs.js'
import { chatIdOf, chatNameOf, requestIdOf, type ChatName, type Connection, type Door, type Heard, type ServedProfile } from '../seam.js'
import type { ChatId } from '../wire/directory.ts'
import type { Receipt, SentPrompt } from '../wire/session.ts'
import { MISSING_INPUT, wordsAloneOf } from './entries.js'
import type { Watches } from './watch.js'
import { answerFor } from './answers.js'
import type { Lines, ReadTo, SwitchedAt } from './lines.js'

const SAY_WITHIN_MS = 20_000
const ACT_WITHIN_MS = 10_000
const LISTED_WITHIN_MS = 10_000
const LISTED_LOOK_MS = 25
const CONTROL = SESSION_VERBS.sessionControl.daemon.op
const NO_SUCH_CHAT: Receipt = { to: 'refused', why: 'no_such_chat' }
const SAID_BEFORE: Receipt = { to: 'say', result: { accepted: false, reason: 'duplicate' } }
const REFUSED_BEFORE_READ: ReadonlySet<string> = new Set(['ETOOLARGE', 'EPROTO', 'ESTARTING', 'EAUTH', 'EOPERATOR'])

type Reached = { readonly name: ChatName; readonly profile: ServedProfile }
type Reply = Awaited<ReturnType<ServedProfile['rpc']>>
type Picture = Extract<ReturnType<typeof admitPhoneImages>, { admitted: true }>['images'][number]
type Staged = { readonly content?: readonly unknown[]; readonly made: readonly StagedImageBlock[] }

function nothingReached(reply: Reply, profile: ServedProfile, so: string): string | null {
  if (reply.ok) return null
  if (reply.code === 'ENOCONN' && reply.frameWritten === false) return `Mercury is not running for ${profile.name} on the computer, so ${so}.`
  return reply.frameWritten === false || REFUSED_BEFORE_READ.has(reply.code) ? reply.error : null
}

function failedSend(reply: Reply, profile: ServedProfile, act: 'start' | 'say', pictures: number): string | null {
  const result = act === 'start' ? 'Chat not started.' : 'Not delivered.'
  if (!reply.ok && reply.code === 'EOPERATOR') return `${result} Mercury could not verify the request from this phone for ${profile.name}.`
  if (!reply.ok && reply.code === 'EPROTO' && pictures > 0) return `${result} Mercury for ${profile.name} on the computer is an older version that takes no pictures from the phone. Restart it there.`
  return nothingReached(reply, profile, act === 'start' ? 'the chat was not begun' : 'the line was not delivered')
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

function picturesOf(prompt: SentPrompt) {
  return typeof prompt.content === 'string' ? [] : prompt.content.flatMap(block => (block.type === 'image' ? [block] : []))
}

export function createActs(door: Pick<Door, 'place' | 'profile' | 'workspaceOf' | 'chatChanged' | 'phoneLine' | 'phoneStart'>, lines: Lines, watches: Pick<Watches, 'missingInput' | 'shownChildCall' | 'read' | 'spoke' | 'begunBy'>, listedWithinMs = LISTED_WITHIN_MS): Acts {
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

  const doneBefore = ({ name, profile }: Reached, action: string, id: string) => {
    const done = readConcourseControlOps(profile.daemonDir)[id]
    return done !== undefined && done.action === action && done.sessionId === name.session ? done : null
  }

  const takenByTheOwner = (profile: ServedProfile, line: string) => {
    try {
      return readConcourseDispatchesStrict(profile.daemonDir)[line] ?? null
    } catch (error) {
      passedOver(error)
      return undefined
    }
  }

  const unconfirmed = (record: ReturnType<typeof takenByTheOwner>): boolean =>
    record?.state === 'starting' || (record?.state === 'failed' && record.deliveredAt !== undefined)
  const saidOfUnknown = new Set<string>()
  const leftUnanswered = (what: string, why: string): void => {
    if (saidOfUnknown.has(what)) return
    saidOfUnknown.add(what)
    console.error(`[daemon] the phone’s door left ${what} unanswered and sent nothing on: ${why}, so it cannot know whether this was delivered before. The phone gets no answer and sends the same again.`)
  }

  const staged = async (profile: ServedProfile, prompt: SentPrompt, pictures: readonly Picture[]): Promise<Staged | { readonly words: string }> => {
    if (typeof prompt.content === 'string') return { made: [] }
    const content: unknown[] = []
    const made: StagedImageBlock[] = []
    let next = 0
    try {
      for (const block of prompt.content) {
        if (block.type === 'text') {
          content.push(block)
          continue
        }
        const kept = await stageImage(profile.home, prompt.id, pictures[next++]!)
        content.push(kept.block)
        if (kept.made) made.push(kept.block)
      }
    } catch (error) {
      await dropStagedImages(profile.home, prompt.id, made)
      return { words: `Not delivered. The computer could not keep the pictures of this message (${getErrnoCode(error) ?? errorMessage(error)}).` }
    }
    return { content, made }
  }

  const dispatched = async (from: Connection, profile: ServedProfile, prompt: SentPrompt, kept: Staged, to: { readonly workspaceDir: string } | { readonly targetSessionId: string }, proved?: ReadTo) => {
    const words = wordsAloneOf(prompt)
    lines.said(prompt.id, from.device, proved)
    const reply = await profile.rpc(
      {
        op: SESSION_VERBS.sendWords.daemon.op,
        clientMessageId: prompt.id,
        prompt: words === '' ? '(attachment)' : words,
        workspaceDir: '',
        ...to,
        by: `operator:${by(from)}`,
        sentAt: prompt.sent_at,
        ...(kept.content === undefined ? {} : { content: [...kept.content] }),
      },
      { timeoutMs: SAY_WITHIN_MS, ...(kept.content?.some(isStagedImage) ? { bornAt: STAGED_IMAGES_BORN_AT } : {}) },
    )
    if (!reply.ok && (reply.frameWritten === false || REFUSED_BEFORE_READ.has(reply.code))) await dropStagedImages(profile.home, prompt.id, kept.made)
    return reply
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
      const pictures = admitPhoneImages(picturesOf(frame.prompt))
      if (!pictures.admitted) return receipt(from, frame.op, { to: 'not_delivered', words: pictures.words, why: pictures.why, image: pictures.image })
      const begunBefore = watches.begunBy(placed.profile, frame.prompt.id)
      if (begunBefore !== null) return receipt(from, frame.op, { to: 'start', chat: begunBefore })
      const shown = async (session: string, fresh?: (chat: ChatName) => void): Promise<void> => {
        const name = { profile: placed.profile, session }
        fresh?.(name)
        door.chatChanged(name)
        if (await listed(name)) return receipt(from, frame.op, { to: 'start', chat: chatIdOf(name) })
        logForDebugging(`[phone-door] the chat begun in ${placed.workspace} is ${session} and the list does not hold it yet: no receipt`)
      }
      const kept = await staged(profile, frame.prompt, pictures.images)
      if ('words' in kept) return receipt(from, frame.op, { to: 'not_delivered', words: kept.words })
      const begun = door.phoneStart()
      const reply = await dispatched(from, profile, frame.prompt, kept, { workspaceDir: placed.workspace })
      if (reply.ok && reply.sessionId !== undefined) return shown(reply.sessionId, reply.replay === undefined ? begun : undefined)
      const unreached = failedSend(reply, profile, 'start', pictures.images.length)
      if (unreached !== null) {
        const taken = takenByTheOwner(profile, frame.prompt.id)
        if (taken === undefined) return leftUnanswered(`a chat begun in ${profile.name}`, 'its daemon was not reached and that daemon’s record of lines cannot be read')
        if (unconfirmed(taken)) return leftUnanswered(`a chat begun in ${profile.name}`, 'its daemon was not reached and the earlier start is unconfirmed')
        if (taken === null || taken.state === 'failed') return receipt(from, frame.op, { to: 'not_delivered', words: unreached })
        if (taken.sessionId !== undefined) return shown(taken.sessionId)
        return logForDebugging(`[phone-door] a chat begun in ${placed.workspace} is held by its daemon, which did not take this sending of it: no receipt`)
      }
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
      const pictures = admitPhoneImages(picturesOf(frame.prompt))
      if (!pictures.admitted) return receipt(from, frame.op, { to: 'not_delivered', words: pictures.words, why: pictures.why, image: pictures.image })
      const spoke = await watches.spoke(frame.chat, frame.prompt.id)
      if (spoke !== undefined && spoke.held !== null) return receipt(from, frame.op, SAID_BEFORE)
      const taken = takenByTheOwner(reached.profile, frame.prompt.id)
      const proved = spoke !== undefined && spoke.held === null && (spoke.from === 0 || lines.notSentBefore(frame.prompt.id, frame.chat, spoke.from)) ? { chat: frame.chat, readTo: spoke.to } : undefined
      if (proved === undefined && (taken === null || taken === undefined)) {
        const unread = spoke === undefined ? 'the session’s transcript cannot be read whole' : 'the session’s older history is not on this computer, the door’s own record of the lines it sent on cannot show that this one was not sent before what is here begins,'
        return leftUnanswered(`a line for session ${reached.name.session}`, `${unread} and its daemon’s record of lines ${taken === null ? 'does not hold this line' : 'cannot be read'}`)
      }
      const kept = await staged(reached.profile, frame.prompt, pictures.images)
      if ('words' in kept) return receipt(from, frame.op, { to: 'not_delivered', words: kept.words })
      const line = door.phoneLine(reached.name)
      const reply = await dispatched(from, reached.profile, frame.prompt, kept, { targetSessionId: reached.name.session }, proved).catch((error: unknown) => {
        line.dropped()
        throw error
      })
      if (reply.ok ? reply.replay === undefined : reply.code === 'EUNCONFIRMED') line.taken()
      else line.dropped()
      if (reply.ok) return receipt(from, frame.op, reply.replay === undefined ? { to: 'say', result: { accepted: true } } : SAID_BEFORE)
      const unreached = failedSend(reply, reached.profile, 'say', pictures.images.length)
      if (unreached !== null) {
        if (taken === undefined) return leftUnanswered(`a line for session ${reached.name.session}`, 'its daemon was not reached and that daemon’s record of lines cannot be read')
        if (unconfirmed(taken)) return leftUnanswered(`a line for session ${reached.name.session}`, 'its daemon was not reached and the earlier send is unconfirmed')
        return receipt(from, frame.op, taken === null || taken.state === 'failed' ? { to: 'not_delivered', words: unreached } : SAID_BEFORE)
      }
      if (reply.code !== 'EREFUSED' || reply.heldReason !== undefined) return logForDebugging(`[phone-door] a line for ${reached.name.session} waits or did not reach the session: ${reply.error}`)
      receipt(from, frame.op, stopped(reached) ? { to: 'refused', why: 'ended' } : { to: 'not_delivered', words: reply.error })
    },

    async withdraw(from, frame) {
      const reached = reach(frame.chat)
      if (reached === null) return receipt(from, frame.op, NO_SUCH_CHAT)
      const spoke = (await watches.spoke(frame.chat, frame.id))?.held
      if (spoke?.fate === 'taken_back') return receipt(from, frame.op, { to: 'withdraw', result: { withdrawn: true, text: spoke.text } })
      if (spoke?.fate === 'taken') return receipt(from, frame.op, { to: 'withdraw', result: { withdrawn: false, reason: 'taken' } })
      const reply = await reached.profile.rpc(
        { op: CONTROL, action: SESSION_VERBS.withdrawSend.daemon.action, sessionId: reached.name.session, by: by(from), clientMessageId: frame.id },
        { timeoutMs: ACT_WITHIN_MS },
      )
      if (reply.ok && reply.withdrawn === true) return receipt(from, frame.op, { to: 'withdraw', result: { withdrawn: true, text: reply.text ?? '' } })
      if (reply.ok && reply.withdrawn === false && reply.reason !== undefined) return receipt(from, frame.op, { to: 'withdraw', result: { withdrawn: false, reason: reply.reason } })
      const unreached = nothingReached(reply, reached.profile, 'the line was not taken back')
      if (unreached !== null) return receipt(from, frame.op, { to: 'not_delivered', words: unreached })
      logForDebugging(`[phone-door] a take-back in ${reached.name.session} was not answered: ${reply.ok ? reply.detail : reply.error}`)
    },

    async interrupt(from, frame) {
      const reached = reach(frame.chat)
      if (reached === null) return receipt(from, frame.op, NO_SUCH_CHAT)
      const action = SESSION_VERBS.interrupt.daemon.action
      const reply = await reached.profile.rpc({ op: CONTROL, action, sessionId: reached.name.session, by: by(from), turnId: frame.turn, clientOpId: once(from, frame.op) }, { timeoutMs: ACT_WITHIN_MS })
      receipt(from, frame.op, { to: 'interrupt', result: { interrupted: (reply.ok ? reply.outcome : doneBefore(reached, action, once(from, frame.op))?.outcome) === 'applied' } })
    },

    async answer(from, frame) {
      const reached = reach(frame.chat)
      if (reached === null) return receipt(from, frame.op, NO_SUCH_CHAT)
      const checked = checkResult(SESSION_VERBS.answerAsk.runner.name, frame.answer)
      if (!checked.ok) return receipt(from, frame.op, { to: 'not_answered', words: `an answer Mercury does not take: ${issueWords(checked.issues)}` })
      const requestId = requestIdOf(frame.ask)
      await watches.read(frame.chat)
      const missing = watches.missingInput(frame.chat, requestId)
      if (missing !== undefined && checked.value.outcome === 'allow') return receipt(from, frame.op, { to: 'not_answered', words: MISSING_INPUT })
      const asked = missing === undefined
        ? readSessionAsks(reached.name.session, reached.profile.daemonDir)?.asks.find(standing => standing.requestId === requestId)
        : { toolName: missing, input: {} }
      const action = SESSION_VERBS.answerAsk.daemon.action
      if (asked === undefined) return receipt(from, frame.op, { to: 'answer', taken: doneBefore(reached, action, once(from, frame.op))?.outcome === 'applied' })
      if (checked.value.outcome === 'allow' && 'named' in asked && asked.named && asked.agentId !== undefined) {
        const shown = watches.shownChildCall(from, frame.chat, requestId)
        if (!shown || shown.agent_id !== asked.agentId || shown.tool_use_id !== asked.toolUseId || shown.tool_name !== asked.toolName || !isDeepStrictEqual(shown.input, asked.input)) {
          return receipt(from, frame.op, { to: 'not_answered', words: 'This request cannot be allowed from the phone. Answer it at the computer or deny it here.' })
        }
      }
      const built = answerFor(asked, checked.value)
      if (!built.ok) return receipt(from, frame.op, { to: 'not_answered', words: built.words })
      const reply = await reached.profile.rpc(
        { op: CONTROL, action, sessionId: reached.name.session, by: by(from), requestId, allow: checked.value.outcome === 'allow', answer: built.answer, clientOpId: once(from, frame.op) },
        { timeoutMs: ACT_WITHIN_MS },
      )
      const taken = reply.ok ? reply.outcome : doneBefore(reached, action, once(from, frame.op))?.outcome
      if (taken !== undefined) return receipt(from, frame.op, { to: 'answer', taken: taken === 'applied' })
      receipt(from, frame.op, { to: 'not_answered', words: nothingReached(reply, reached.profile, 'the answer was not taken') ?? 'Mercury did not say whether it took this answer. The chat shows the request as answered once it has.' })
    },

    async setModel(from, frame) {
      const reached = reach(frame.chat)
      if (reached === null) return receipt(from, frame.op, NO_SUCH_CHAT)
      const action = SESSION_VERBS.setModel.daemon.action
      const op = once(from, frame.op)
      const switched = (at: SwitchedAt): void => receipt(from, frame.op, { to: 'set_model', result: { model: frame.model, at } })
      const before = lines.switchedBefore(op, frame.chat, frame.model)
      if (before !== null) return switched(before)
      const kept = (outcome: string): void => {
        const at = outcome === 'queued' ? 'turn_end' : 'now'
        try {
          lines.switched(op, frame.chat, frame.model, at)
        } catch (error) {
          passedOver(error)
        }
        switched(at)
      }
      const reply = await reached.profile.rpc({ op: CONTROL, action, sessionId: reached.name.session, by: by(from), model: frame.model, clientOpId: op }, { timeoutMs: ACT_WITHIN_MS })
      const done = reply.ok ? null : doneBefore(reached, action, op)
      if (done !== null) return done.outcome === 'refused' ? receipt(from, frame.op, { to: 'not_switched', words: done.detail ?? '' }) : kept(done.outcome)
      const unreached = nothingReached(reply, reached.profile, 'the model was not switched')
      if (unreached !== null) return receipt(from, frame.op, { to: 'not_switched', words: unreached })
      if (!reply.ok) return logForDebugging(`[phone-door] a model switch in ${reached.name.session} was not answered: ${reply.error}`)
      if (reply.outcome === 'refused') return receipt(from, frame.op, { to: 'not_switched', words: reply.detail ?? '' })
      kept(reply.outcome)
    },
  }
}
