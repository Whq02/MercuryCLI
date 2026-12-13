import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { familyHomes } from '../../platform/profiles/profiles.js'
import { daemonControlRpc } from '../control/controlSocket.js'
import { isProcessAlive } from '../control/ownerWatch.js'
import { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'
import { listenerOf } from './otherEnd.ts'
import { listensAt } from './place.ts'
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

export type PortKeeper =
  | { readonly by: 'nobody' | 'another program' | 'a program not named' }
  | { readonly by: 'this version' | 'the version before' | 'a daemon of the family'; readonly profile: number; readonly daemonDir: string }

const KEEPER_ANSWERS_WITHIN_MS = 3000

function daemonPidIn(daemonDir: string): number | undefined {
  try {
    const pid = (JSON.parse(readFileSync(join(daemonDir, 'daemon.json'), 'utf8')) as { pid?: unknown }).pid
    return Number.isInteger(pid) ? (pid as number) : undefined
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

export async function whoKeepsThePort(port: number): Promise<PortKeeper> {
  if (!(await listensAt(port))) return { by: 'nobody' }
  const pid = await listenerOf(port)
  if (pid === 'none') return { by: 'nobody' }
  if (pid === null) return { by: 'a program not named' }
  const member = familyHomes().find(({ home }) => daemonPidIn(join(home, 'daemon')) === pid)
  if (member === undefined) return { by: 'another program' }
  const daemonDir = join(member.home, 'daemon')
  const said = await askOf({ do: 'state' }, KEEPER_ANSWERS_WITHIN_MS, daemonDir)
  const by = said.ok ? (said.door.oneSwitch === true ? 'this version' : 'the version before') : said.code === 'EUNKNOWN' ? 'the version before' : 'a daemon of the family'
  return { by, profile: member.id, daemonDir }
}

export function askTheDaemonOf(daemonDir: string, what: DoorAsk, timeoutMs: number): Promise<Awaited<ReturnType<typeof askOf>>> {
  return askOf(what, timeoutMs, daemonDir)
}
