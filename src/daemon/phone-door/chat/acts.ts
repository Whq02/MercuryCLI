import { PromptRowSchema } from '../../../engine/rows/vocabulary.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { UUID_REGEX } from '../../../platform/primitives/uuid.js'
import { readSessionWorkers } from '../../concourse-workers/concourseWorkers.js'
import { SESSION_VERBS } from '../../runner-wire/sessionVerbs.js'
import { chatNameOf, type ChatName, type Connection, type Door, type Heard, type ServedProfile } from '../seam.js'
import type { ChatId } from '../wire/directory.ts'
import type { Receipt } from '../wire/session.ts'
import type { Lines } from './lines.js'

const SAY_WITHIN_MS = 20_000
const NO_SUCH_CHAT: Receipt = { to: 'refused', why: 'no_such_chat' }

type Reached = { readonly name: ChatName; readonly profile: ServedProfile }

export type Acts = {
  say(from: Connection, frame: Heard<'say'>): Promise<void>
}

function issueWords(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): string {
  return issues.map(issue => `${issue.path.map(String).join('.') || 'the value'} ${issue.message}`).join('; ')
}

export function createActs(door: Pick<Door, 'place' | 'profile'>, lines: Lines): Acts {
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

  return {
    async say(from, frame) {
      const reached = reach(frame.chat)
      if (reached === null) return receipt(from, frame.op, NO_SUCH_CHAT)
      const checked = PromptRowSchema().safeParse(frame.prompt)
      if (!checked.success) return from.refuse(`a prompt Mercury does not take: ${issueWords(checked.error.issues)}`)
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
          by: `operator:phone:${from.device}`,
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
  }
}
