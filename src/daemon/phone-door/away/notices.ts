import { createHash } from 'node:crypto'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { chatIdOf, chatNameOf, type Door } from '../seam.ts'
import type { pairPhones } from './pairing.ts'
import { type Notice, subscription, webPush } from './webPush.ts'

const PATH = '/phone/push'
const RECENT_MUTE_REQUESTS = 200

export function sendNotices(door: Door, { saved, authenticated }: ReturnType<typeof pairPhones>) {
  let sender: ReturnType<typeof webPush> | undefined
  const push = () => sender ??= webPush(door.folder)
  const closing = new AbortController()
  door.onEnd(() => closing.abort())

  type Phone = ReturnType<typeof saved.get>[number]
  function replace(phone: Phone, push?: Phone['push']) {
    if (saved.get().includes(phone)) saved.set(saved.get().map(row => row === phone ? { ...row, push } : row))
  }
  for (const verb of ['GET', 'POST', 'DELETE'] as const) {
    door.route(verb, PATH, async (asked, body) => {
      const phone = await authenticated(asked)
      if (!('device' in phone)) return phone
      if (verb === 'GET') return { status: 200, json: { key: push().publicKey } }
      if (asked.origin !== phone.origin) return { status: 403 }
      if (verb === 'DELETE') {
        replace(phone)
        return { status: 204 }
      }
      if (asked.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return { status: 415 }
      let value: unknown
      try {
        value = JSON.parse(body)
      } catch {
        return { status: 400 }
      }
      const read = subscription.safeParse(value)
      if (!read.success) return { status: 400 }
      replace(phone, read.data)
      return { status: 204 }
    })
  }
  const changed = door.phoneMutes(device => saved.get().find(row => row.device === device)?.muted)
  door.hear('set_mute', (from, { op, chat, muted }) => {
    const phone = saved.get().find(row => row.device === from.device)
    const name = chatNameOf(chat)
    if (!phone || name === null || chatIdOf(name) !== chat || !door.place(name)) {
      return from.tell({ kind: 'receipt', op, receipt: { to: 'refused', why: 'no_such_chat' } })
    }
    const id = createHash('sha256').update(op).digest('hex')
    const prior = phone.muteRequests?.find(item => item.id === id)
    if (prior && (prior.chat !== chat || prior.muted !== muted)) {
      return from.tell({ kind: 'receipt', op, receipt: { to: 'not_delivered', words: 'This request already changed a notification setting.' } })
    }
    if (!prior) {
      const ids = new Set(phone.muted)
      if (muted) ids.add(chat)
      else ids.delete(chat)
      const muteRequests = [...(phone.muteRequests ?? []), { id, chat, muted }].slice(-RECENT_MUTE_REQUESTS)
      try {
        saved.set(saved.get().map(row => row === phone ? { ...row, muted: [...ids], muteRequests } : row))
      } catch (error) {
        passedOver(error)
        return from.tell({ kind: 'receipt', op, receipt: { to: 'not_delivered', words: 'Mercury could not save the notification setting.' } })
      }
    }
    from.tell({ kind: 'receipt', op, receipt: { to: 'set_mute', chat, muted } })
    if (!prior) changed()
  })

  type Pending = { device: Phone['device']; notice: Notice }
  const sending = new Map<string, { next?: Pending }>()
  async function deliver(first: Pending) {
    const key = `${first.device}:${first.notice.chat}`
    const busy = sending.get(key)
    if (busy) {
      busy.next = first
      return
    }
    const slot: { next?: Pending } = { next: first }
    sending.set(key, slot)
    try {
      while (slot.next && !closing.signal.aborted) {
        const { device, notice } = slot.next
        slot.next = undefined
        const phone = saved.get().find(row => row.device === device)
        if (!phone?.push || phone.muted?.includes(notice.chat)) continue
        try {
          const outcome = await push().send(phone.push, notice, closing.signal)
          if (outcome === 'gone') replace(phone)
          if (outcome === 'failed') passedOver(new Error('The push service did not accept a notification.'))
        } catch {
          passedOver(new Error('The phone notification could not be sent.'))
        }
      }
    } finally {
      sending.delete(key)
    }
  }
  door.onAsk(({ chat, id, expires }) => {
    for (const phone of saved.get()) {
      if (phone.push && !phone.muted?.includes(chat)) void deliver({ device: phone.device, notice: { chat, ask: id, expires } })
    }
  })
}
