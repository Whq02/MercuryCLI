import type { DaemonRpcRequest } from '../control/controlSocket.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import type { ProfileRpc } from './seam.ts'

type Asked = Parameters<ProfileRpc>[1]

export type Weight = { readonly words: number; readonly pictures: number }
export type Held = Weight & { readonly acts: number }
export type Turns = (of: readonly string[], weighs: Weight, act: () => Promise<void>) => boolean

export const WEIGHTLESS: Weight = { words: 0, pictures: 0 }
const NOTHING: Held = { acts: 0, words: 0, pictures: 0 }

function fits(has: number, more: number, most: number): boolean {
  return more === 0 || has === 0 || has + more <= most
}

export function turnsOf(most: Held): Turns {
  const last = new Map<string, Promise<void>>()
  const held = new Map<string, Held>()

  return (of, weighs, act) => {
    const full = (key: string): boolean => {
      const has = held.get(key) ?? NOTHING
      return has.acts >= most.acts || !fits(has.words, weighs.words, most.words) || !fits(has.pictures, weighs.pictures, most.pictures)
    }
    if (of.some(full)) return false
    const ended = Promise.all(of.map(key => last.get(key)))
      .then(act)
      .catch(passedOver)
    for (const key of of) {
      const has = held.get(key) ?? NOTHING
      last.set(key, ended)
      held.set(key, { acts: has.acts + 1, words: has.words + weighs.words, pictures: has.pictures + weighs.pictures })
    }
    void ended.then(() => {
      for (const key of of) {
        const has = held.get(key) ?? NOTHING
        if (has.acts > 1) held.set(key, { acts: has.acts - 1, words: has.words - weighs.words, pictures: has.pictures - weighs.pictures })
        else {
          held.delete(key)
          last.delete(key)
        }
      }
    })
    return true
  }
}

export function atMostAtOnce(rpc: ProfileRpc, most: number): ProfileRpc {
  const waiting: Array<() => void> = []
  let calling = 0

  const aPlace = (): Promise<void> => {
    if (calling < most) {
      calling += 1
      return Promise.resolve()
    }
    return new Promise(taken => waiting.push(taken))
  }

  const thePlaceBack = (): void => {
    const next = waiting.shift()
    if (next === undefined) calling -= 1
    else next()
  }

  return (async (req: DaemonRpcRequest, opts?: Asked) => {
    await aPlace()
    try {
      return await rpc(req, opts)
    } finally {
      thePlaceBack()
    }
  }) as ProfileRpc
}

export function aimedAt(rpc: ProfileRpc, daemonDir: string): ProfileRpc {
  return ((req: DaemonRpcRequest, opts?: Asked) => rpc(req, { ...opts, daemonDir })) as ProfileRpc
}
