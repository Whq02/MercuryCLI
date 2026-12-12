import { join } from 'node:path'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { daemonControlRpc } from '../control/controlSocket.js'
import { isProcessAlive } from '../control/ownerWatch.js'
import { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'
import { familyDoorFolder, readDoorRecord } from './record.ts'

export type DoorAsk =
  | { do: 'open'; agreed: boolean; app?: string; port?: number }
  | { do: 'state'; look?: boolean }
  | { do: 'close' | 'pair' }
  | { do: 'unpair'; device: string }
  | { do: 'act'; name: string; params?: Record<string, unknown> }

function keeperDir(): string | undefined {
  try {
    const host = readDoorRecord(familyDoorFolder())?.host ?? null
    return host !== null && host.home !== getMercuryHome() && isProcessAlive(host.pid) ? join(host.home, 'daemon') : undefined
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

const askOf = (what: DoorAsk, timeoutMs: number, daemonDir: string | undefined) =>
  daemonControlRpc({ op: SESSION_VERBS.phoneDoor.daemon.op, ...what }, { timeoutMs, ...(daemonDir === undefined ? {} : { daemonDir }) })

export async function askTheDoorKeeper(what: DoorAsk, timeoutMs: number): Promise<Awaited<ReturnType<typeof askOf>>> {
  const kept = keeperDir()
  const reply = await askOf(what, timeoutMs, kept)
  if (reply.ok) return reply
  if (reply.code === 'EELSEWHERE') return askOf(what, timeoutMs, keeperDir())
  if (reply.code === 'ENOCONN' && kept !== undefined) return askOf(what, timeoutMs, undefined)
  return reply
}
