import type { Key } from '../../screen/renderer/events/input-event.js'

export function deliberateAnswerKey(key: Pick<Key, 'ctrl' | 'meta' | 'super' | 'fn' | 'isPasted'>): boolean {
  return !key.ctrl && !key.meta && !key.super && !key.fn && !key.isPasted
}
