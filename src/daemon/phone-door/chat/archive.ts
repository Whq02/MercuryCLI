import { createHash } from 'node:crypto'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { SESSION_VERBS } from '../../runner-wire/sessionVerbs.js'
import { chatIdOf, chatNameOf, type Door, type Heard, type Connection } from '../seam.js'
import type { Receipt } from '../wire/session.ts'

const missing: Receipt = { to: 'refused', why: 'no_such_chat' }
const unavailable = { to: 'not_delivered', words: 'Mercury could not confirm the archive. Check the chat list on the computer.' } satisfies Receipt

export async function archiveChat(door: Door, from: Connection, { op, chat }: Heard<'archive'>): Promise<void> {
  const answer = (receipt: Receipt) => from.tell({ kind: 'receipt', op, receipt })
  const name = chatNameOf(chat)
  if (!name || chatIdOf(name) !== chat || !door.place(name)) return answer(missing)
  const profile = door.profile(name.profile)
  if (!profile) return answer(missing)
  const clientOpId = createHash('sha256').update(`${from.device}\n${op}`).digest('hex')
  try {
    const { op: control, action } = SESSION_VERBS.archiveIdle.daemon
    const reply = await profile.rpc({ op: control, action, sessionId: name.session, by: `phone:${from.device}`, clientOpId }, { timeoutMs: 15_000 })
    if (!reply.ok) return answer(unavailable)
    if (reply.outcome !== 'applied') {
      if (reply.detail?.startsWith('unknown-session:')) return answer(missing)
      return answer({ to: 'not_delivered', words: reply.detail ?? unavailable.words })
    }
    answer({ to: 'archive', chat })
    door.chatChanged(name)
  } catch (error) {
    passedOver(error)
    answer(unavailable)
  }
}
