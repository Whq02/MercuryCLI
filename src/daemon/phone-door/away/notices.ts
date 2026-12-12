import { passedOver } from '../../../platform/errors/passedOver.js'
import type { Door } from '../seam.ts'
import type { pairPhones } from './pairing.ts'
import { type Notice, subscription, webPush } from './webPush.ts'

const PATH = '/phone/push'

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
    door.route(verb, PATH, (asked, body) => {
      const phone = authenticated(asked)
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
        if (!phone?.push) continue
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
      if (phone.push) void deliver({ device: phone.device, notice: { chat, ask: id, expires } })
    }
  })
}
