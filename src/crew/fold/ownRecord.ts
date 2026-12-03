import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { getErrnoCode } from '../../platform/errors/errors.js'
import { passedOverAs } from '../../platform/errors/passedOver.js'
import { isOneOf } from '../../platform/primitives/isOneOf.js'
import { CREW_MERGE_REASONS, CREW_MERGE_STATUSES } from '../payloads/contracts.js'
import { laneIdOf } from './contracts.js'
import { worktreeFacts, worktreeRoots, type WorktreeFacts } from './git.js'
import type { FoldRecord, PublishFacts } from './store.js'

const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const BRANCH = /^(?!-)(?!.*\.\.)[^\s\u0000-\u001f\u007f]+$/
const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function publishPathsOf(checkout: string, indexPath: string, token: string): PublishFacts {
  return { checkout, indexPath, lockPath: `${indexPath}.lock`, token, keptIndex: `${indexPath}.mercury-fold-kept-${token}`, nextIndex: `${indexPath}.mercury-fold-next-${token}` }
}

export function laneKeptIndexOf(indexPath: string): string {
  return `${indexPath}.mercury-fold-kept`
}

const realOf = (path: string): Promise<string | null> => realpath(path).catch(passedOverAs(null))

const gone = (path: string): Promise<boolean> => lstat(path).then(() => false, (error: unknown) => getErrnoCode(error) === 'ENOENT')

async function sameFolder(path: string, other: string): Promise<boolean> {
  const [one, two] = await Promise.all([realOf(path), realOf(other)])
  return one !== null && one === two
}

async function samePlace(path: string, other: string): Promise<boolean> {
  return basename(path) === basename(other) && (await sameFolder(dirname(path), dirname(other)))
}

function idsOf(record: FoldRecord): Array<string | undefined> {
  const { home, lane, handover, pending, batch } = record
  return [
    record.laneTip,
    record.baseSha,
    record.targetHead,
    record.candidate,
    record.placed,
    home?.head,
    lane?.whole,
    handover?.targetHead,
    handover?.kept,
    handover?.before,
    handover?.whole,
    pending?.commitSha,
    pending?.laneTip,
    pending?.baseSha,
    ...(batch?.links ?? []).flatMap(link => [link.laneTip, link.commit, link.baseSha]),
  ]
}

function pendingIsOwn(record: FoldRecord): boolean {
  const { pending } = record
  if (pending === undefined) return true
  return pending.laneId === record.laneId && pending.target === (record.target ?? '(none)') && isOneOf(CREW_MERGE_STATUSES, pending.status) && (pending.reason === undefined || isOneOf(CREW_MERGE_REASONS, pending.reason))
}

export async function ownRecord(commonDir: string, record: FoldRecord): Promise<FoldRecord | null> {
  if (!idsOf(record).every(id => id === undefined || OBJECT_ID.test(id)) || !pendingIsOwn(record)) return null
  if (![record.target, record.home?.branch].every(name => name === null || name === undefined || BRANCH.test(name))) return null
  if (!(await sameFolder(record.commonDir, commonDir)) || !(await sameFolder(record.repository, commonDir))) return null
  const roots = await Promise.all((await worktreeRoots(commonDir)).map(realOf))
  const ownWorktree = async (path: string): Promise<WorktreeFacts | null> => {
    const real = await realOf(path)
    if (real === null || !roots.includes(real)) return null
    const facts = await worktreeFacts(path)
    return facts !== null && (await sameFolder(facts.commonDir, commonDir)) ? facts : null
  }
  const lane = await ownWorktree(record.request.worktreePath)
  if (record.laneId !== laneIdOf(record.request.worktreePath) || (lane === null && !(await gone(record.request.worktreePath)))) return null
  if (lane !== null && record.lane !== undefined && !(await samePlace(record.lane.keptIndex, laneKeptIndexOf(lane.indexPath)))) return null
  const { publish } = record
  if (publish !== undefined) {
    const checkout = TOKEN.test(publish.token) ? await ownWorktree(publish.checkout) : null
    if (checkout === null || !(await samePlace(publish.indexPath, checkout.indexPath))) return null
    const built = publishPathsOf(publish.checkout, publish.indexPath, publish.token)
    if (publish.lockPath !== built.lockPath || publish.keptIndex !== built.keptIndex || publish.nextIndex !== built.nextIndex) return null
  }
  if (lane !== null) return record
  const { lane: _lane, ...kept } = record
  return { ...kept, laneGone: true }
}
