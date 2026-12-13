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
const UNANSWERED_KEPT_MS = 10_000

let lastLook: { readonly port: number; readonly pid: number; readonly keeper: PortKeeper; readonly askedAt: number } | null = null

function daemonPidIn(daemonDir: string): number | undefined {
  try {
    const pid = (JSON.parse(readFileSync(join(daemonDir, 'daemon.json'), 'utf8')) as { pid?: unknown }).pid
    return Number.isInteger(pid) ? (pid as number) : undefined
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

async function answerOf(profile: number, daemonDir: string): Promise<{ readonly keeper: PortKeeper; readonly open: boolean }> {
  const said = await askOf({ do: 'state' }, KEEPER_ANSWERS_WITHIN_MS, daemonDir)
  const by = said.ok ? (said.door.family === true ? 'this version' : 'the version before') : said.code === 'EUNKNOWN' ? 'the version before' : 'a daemon of the family'
  return { keeper: { by, profile, daemonDir }, open: said.ok && said.door.state === 'open' }
}

export async function whoKeepsThePort(port: number): Promise<PortKeeper> {
  if (!(await listensAt(port))) {
    lastLook = null
    return { by: 'nobody' }
  }
  const before = lastLook?.port === port && isProcessAlive(lastLook.pid) ? lastLook : null
  if (before !== null && !('daemonDir' in before.keeper) && !familyHomes().some(({ home }) => daemonPidIn(join(home, 'daemon')) === before.pid)) return before.keeper
  if (before !== null && before.keeper.by === 'a daemon of the family' && Date.now() - before.askedAt < UNANSWERED_KEPT_MS) return before.keeper
  if (before !== null && 'daemonDir' in before.keeper) {
    const again = await answerOf(before.keeper.profile, before.keeper.daemonDir)
    if (again.open || again.keeper.by === 'a daemon of the family') {
      lastLook = { port, pid: before.pid, keeper: again.keeper, askedAt: Date.now() }
      return again.keeper
    }
  }
  lastLook = null
  const pid = await listenerOf(port)
  if (pid === 'none') return { by: 'nobody' }
  if (pid === null) return { by: 'a program not named' }
  const member = familyHomes().find(({ home }) => daemonPidIn(join(home, 'daemon')) === pid)
  const { keeper } = member === undefined ? { keeper: { by: 'another program' } as const } : await answerOf(member.id, join(member.home, 'daemon'))
  lastLook = { port, pid, keeper, askedAt: Date.now() }
  return keeper
}

export function stillOpenWords(keeper: PortKeeper, port: number): string | null {
  switch (keeper.by) {
    case 'nobody':
      return null
    case 'another program':
      return `The phone’s door is turned off, and a program that is not Mercury’s listens on port ${port}.`
    case 'a program not named':
      return `The phone’s door is turned off, but a program Mercury could not name still listens on port ${port}: if it is Mercury’s daemon of another profile, type /daemon restart in a window of that profile, and the door closes.`
    default:
      return `The phone’s door is turned off, but profile ${keeper.profile}’s Mercury daemon${keeper.by === 'the version before' ? ' of the version before' : ''} still keeps it open and did not close it: type /daemon restart in a window of profile ${keeper.profile}, and the door closes.`
  }
}

export function askTheDaemonOf(daemonDir: string, what: DoorAsk, timeoutMs: number): Promise<Awaited<ReturnType<typeof askOf>>> {
  return askOf(what, timeoutMs, daemonDir)
}
