import type { DaemonRpcRequest } from '../control/controlSocket.js'
import type { ProfileRpc } from './seam.ts'

type Asked = Parameters<ProfileRpc>[1]

function chatOf(req: DaemonRpcRequest): string | undefined {
  if ('targetSessionId' in req && typeof req.targetSessionId === 'string') return req.targetSessionId
  if ('sessionId' in req && typeof req.sessionId === 'string') return req.sessionId
  return undefined
}

export function inTurns(rpc: ProfileRpc, atOnce: number): ProfileRpc {
  const lastOfAChat = new Map<string, Promise<void>>()
  const waiting: Array<() => void> = []
  let calling = 0

  const aPlace = (): Promise<void> => {
    if (calling < atOnce) {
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

  const called = async (req: DaemonRpcRequest, opts: Asked): ReturnType<ProfileRpc> => {
    await aPlace()
    try {
      return await rpc(req, opts)
    } finally {
      thePlaceBack()
    }
  }

  const inItsChatsTurn = (req: DaemonRpcRequest, opts?: Asked): ReturnType<ProfileRpc> => {
    const chat = chatOf(req)
    if (chat === undefined) return called(req, opts)
    const answer = (lastOfAChat.get(chat) ?? Promise.resolve()).then(() => called(req, opts))
    const settled = answer.then(
      () => undefined,
      () => undefined,
    )
    lastOfAChat.set(chat, settled)
    void settled.then(() => {
      if (lastOfAChat.get(chat) === settled) lastOfAChat.delete(chat)
    })
    return answer
  }

  return inItsChatsTurn as ProfileRpc
}

export function aimedAt(rpc: ProfileRpc, daemonDir: string): ProfileRpc {
  return ((req: DaemonRpcRequest, opts?: Asked) => rpc(req, { ...opts, daemonDir })) as ProfileRpc
}
