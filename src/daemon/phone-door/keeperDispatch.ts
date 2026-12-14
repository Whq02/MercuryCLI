import { readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod/v4'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { STAGED_IMAGE_SHA256, STAGED_IMAGE_SOURCE } from '../../platform/images/stagedImages.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { processArgv, type PeerProcess } from '../../platform/processes/operatorCaller.js'
import { peerRoad, processArguments, processHome } from '../../platform/processes/peerProcess.js'
import { runningBuildTree } from '../../platform/product/artifactIdentity.js'
import { isListedSibling } from '../../platform/profiles/profiles.js'
import { confirmsDaemonHost, currentVersion, daemonDir, type DaemonState } from '../control/controlSocket.js'
import { invokedScriptPath, selfScriptPath } from '../control/daemonBuild.js'
import { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'
import { answerFor } from './chat/answers.js'
import { listenerOf } from './otherEnd.js'
import { doorPortOf } from './place.js'
import { familyDoorFolder, readDoorRecord } from './record.js'
import { isInstant, isUuid } from './wire/shape.ts'

const phoneAction = lazySchema(() => {
  const header = { proto: z.number().int(), auth: z.unknown().optional() }
  const id = z.string().min(1)
  const message = z.string().refine(isUuid)
  const source = z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('base64'), media_type: z.string(), data: z.string() }),
    z.strictObject({ type: z.literal(STAGED_IMAGE_SOURCE), media_type: z.string(), sha256: z.string().regex(STAGED_IMAGE_SHA256) }),
  ])
  const block = z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('text'), text: z.string() }),
    z.strictObject({ type: z.literal('image'), source }),
  ])
  const line = {
    ...header,
    op: z.literal(SESSION_VERBS.sendWords.daemon.op),
    clientMessageId: message,
    prompt: z.string().min(1),
    sentAt: z.string().refine(isInstant),
    by: z.string().regex(/^operator:phone:.+$/),
    content: z.array(block).optional(),
  }
  const control = { ...header, op: z.literal(SESSION_VERBS.sessionControl.daemon.op), sessionId: id, by: z.string().regex(/^phone:.+$/) }
  const once = { ...control, clientOpId: z.string().regex(/^[0-9a-f]{64}$/) }
  const asked = { ...once, action: z.literal(SESSION_VERBS.answerAsk.daemon.action), requestId: id }
  return z.union([
    z.strictObject({ ...line, workspaceDir: z.string().refine(isAbsolute) }),
    z.strictObject({ ...line, workspaceDir: z.literal(''), targetSessionId: id }),
    z.strictObject({ ...header, op: z.literal(SESSION_VERBS.concourseWithdraw.daemon.op), clientMessageId: message }),
    z.strictObject({ ...header, op: z.literal(SESSION_VERBS.phoneDoor.daemon.op), do: z.literal('state') }),
    z.strictObject({ ...control, action: z.literal(SESSION_VERBS.withdrawSend.daemon.action), clientMessageId: id }),
    z.strictObject({ ...once, action: z.literal(SESSION_VERBS.interrupt.daemon.action), turnId: id }),
    z.strictObject({ ...once, action: z.literal(SESSION_VERBS.setModel.daemon.action), model: id }),
    z.strictObject({ ...once, action: z.literal(SESSION_VERBS.archiveIdle.daemon.action) }),
    z.strictObject({ ...asked, allow: z.literal(false), answer: z.strictObject({ feedback: z.string().optional(), interrupt: z.literal(true).optional() }) }),
    z.strictObject({ ...asked, allow: z.literal(true), answer: z.strictObject({ updatedInput: z.record(z.string(), z.unknown()).optional(), permissionUpdates: z.array(z.unknown()).optional() }) }),
  ])
})

type PhoneAction = z.infer<ReturnType<typeof phoneAction>>

async function stillApplies(act: PhoneAction): Promise<boolean> {
  if (act.op === SESSION_VERBS.concourseWithdraw.daemon.op) {
    const { readConcourseDispatchesStrict } = await import('../concourse-workers/concourseDispatch.js')
    const held = readConcourseDispatchesStrict()[act.clientMessageId]
    return held?.clientMessageId === act.clientMessageId && held.sessionId === undefined && held.heldReason !== undefined && held.heldOp?.by?.startsWith('operator:phone:') === true
  }
  if (act.op !== SESSION_VERBS.sessionControl.daemon.op || act.action !== SESSION_VERBS.answerAsk.daemon.action || !act.allow) return true
  const { readSessionAsks } = await import('../../engine/connector/seatProjections.js')
  const { checkResult } = await import('../runner-wire/methods.js')
  const pending = readSessionAsks(act.sessionId)
  if (pending?.sessionId !== act.sessionId) return false
  const ask = pending.asks.find(entry => entry.requestId === act.requestId)
  if (!ask) return false
  const checked = checkResult(SESSION_VERBS.answerAsk.runner.name, { outcome: 'allow', input: act.answer.updatedInput, rules: act.answer.permissionUpdates })
  if (!checked.ok) return false
  const built = answerFor(ask, checked.value)
  return built.ok && isDeepStrictEqual(built.answer, act.answer)
}

type Serving = DaemonState & { script: string; buildTree: string }

function currentDaemon(dir: string, pid: number): Serving | null {
  const state = JSON.parse(readFileSync(join(dir, 'daemon.json'), 'utf8')) as Serving
  return state.pid === pid && state.state === undefined && Number.isFinite(state.startedAt) && typeof state.version === 'string' && state.version !== '' &&
    typeof state.buildTree === 'string' && state.buildTree !== '' && typeof state.script === 'string' && isAbsolute(state.script) ? state : null
}

async function sameInstallation(local: Pick<Serving, 'buildTree' | 'version'>, keeper: Serving, argv: readonly string[]): Promise<boolean> {
  if (argv[2] !== 'daemon' || argv[3] !== 'run' || !argv[0] || !argv[1] || !isAbsolute(argv[0]) || !isAbsolute(argv[1])) return false
  const node = realpathSync(argv[0])
  const script = realpathSync(keeper.script)
  const ours = { script: selfScriptPath(), node: realpathSync(process.execPath), tree: local.buildTree, version: local.version }
  if (script === ours.script && node === ours.node && realpathSync(argv[1]) === script) return true
  const { sameManagedInstallation } = await import('./keeperInstallation.js')
  return sameManagedInstallation(ours, { script, node, tree: keeper.buildTree, version: keeper.version }, argv[1])
}

export function pipeKeeperArguments(read: typeof processArgv) {
  let held: (PeerProcess & { reading: ReturnType<typeof processArgv> }) | undefined
  return async ({ pid, startedAtMs }: PeerProcess): ReturnType<typeof processArgv> => {
    if (held?.pid !== pid || held.startedAtMs !== startedAtMs) held = { pid, startedAtMs, reading: read(pid) }
    const entry = held
    let argv: readonly string[] | null = null
    try {
      argv = await entry.reading
      return held === entry && argv?.length ? argv : null
    } finally {
      if (held === entry && !argv?.length) held = undefined
    }
  }
}

const pipeArguments = pipeKeeperArguments(processArgv)

export type KeeperEpoch = { readonly id: string; readonly releases: number; readonly pid: number }

export async function verifiedKeeper(peer: PeerProcess, raw: Record<string, unknown>, startedAt: number, holdsSession: (id: string) => boolean): Promise<KeeperEpoch | null> {
  const road = peerRoad()
  if (road === 'none') return null
  const act = phoneAction().safeParse(raw)
  if (!act.success) return null
  try {
    const door = readDoorRecord(familyDoorFolder())
    if (!door?.on || !isInstant(door.agreedAt) || door.host?.pid !== peer.pid) return null
    const { home, sock } = door.host
    const successor = home === getMercuryHome()
    if (!successor && !isListedSibling(home)) return null
    if (road === 'kernel' && processHome(peer.pid) !== home) return null
    const dir = join(home, 'daemon')
    const keeper = currentDaemon(dir, peer.pid)
    if (!keeper) return null
    const session = 'targetSessionId' in act.data ? act.data.targetSessionId : 'sessionId' in act.data ? act.data.sessionId : undefined
    const buildTree = runningBuildTree()
    if (!buildTree) return null
    const local = successor ? null : currentDaemon(daemonDir(), process.pid)
    const stillServing = () => successor
      ? road === 'kernel' && dir === daemonDir() && keeper.startedAt > startedAt && session !== undefined && holdsSession(session)
      : isListedSibling(home) && local !== null && local.startedAt === startedAt && local.buildTree === buildTree && local.script === invokedScriptPath() &&
        isDeepStrictEqual(currentDaemon(daemonDir(), process.pid), local)
    if (!stillServing()) return null
    const argv = road === 'pipe' ? await pipeArguments(peer) : process.platform === 'darwin' ? processArguments(peer.pid) : await processArgv(peer.pid)
    if (!argv || (await listenerOf(doorPortOf(door))) !== peer.pid) return null
    if (!(await confirmsDaemonHost(dir, sock, peer, keeper, successor ? process.pid : null))) return null
    if (!(await sameInstallation(local ?? { buildTree, version: currentVersion() }, keeper, argv)) || !(await stillApplies(act.data))) return null
    if (!stillServing() || !isDeepStrictEqual(readDoorRecord(familyDoorFolder()), door)) return null
    if (!isDeepStrictEqual(currentDaemon(dir, peer.pid), keeper)) return null
    return { id: door.id, releases: door.releases, pid: peer.pid }
  } catch (error) {
    passedOver(error)
    return null
  }
}
