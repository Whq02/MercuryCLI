#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { daemonDir } from '../../src/daemon/control/controlSocket.ts'
import { drainDispatchWrites, failWorkingDispatchesForRunner, makeConcourseDispatchHandler, readConcourseDispatchesStrict, withdrawConcourseDispatch, type ConcourseDispatchRecordV1 } from '../../src/daemon/concourse-workers/concourseDispatch.ts'
import { PendingQueueAck, type QueueAck } from '../../src/daemon/runner-link/runnerConnection.ts'
import { stageImage, takeStagedImage } from '../../src/platform/images/stagedImages.ts'

process.env.MERCURY_DURABLE_FSYNC = '1'
const dir = daemonDir()
mkdirSync(dir, { recursive: true })
const path = join(dir, 'concourse-dispatches.json')
const runnerId = 'concourse-w1'
const sessionId = crypto.randomUUID()
const disk = (): Record<string, ConcourseDispatchRecordV1> => JSON.parse(readFileSync(path, 'utf8')).dispatches
const replace = (records: ReturnType<typeof disk>): void => {
  writeFileSync(`${path}.other`, JSON.stringify({ version: 1, dispatches: records }))
  renameSync(`${path}.other`, path)
}
const check = (words: string, ok: boolean): void => {
  if (!ok) throw new Error(words)
  console.log(`[PASS] ${words}`)
}
const probe = await open(join(proofHome, 'probe'), 'wx')
const handle = Object.getPrototypeOf(probe) as FileHandle
await probe.close()
const sync = handle.sync
const request = () => ({ clientMessageId: crypto.randomUUID(), prompt: 'hello', workspaceDir: proofHome })
let deliveries = 0
let ack: () => Promise<QueueAck> = async () => ({ accepted: true })
const dispatch = makeConcourseDispatchHandler({
  dir,
  admit: async () => ({ ok: true, runnerId, sessionId, workspaceId: proofHome }),
  deliver: async () => {
    deliveries++
    return ack()
  },
})
async function held<T>(send: () => Promise<T>, during: () => Promise<void>): Promise<T> {
  const reached = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let held = false
  handle.sync = async function () {
    if (!held && readdirSync(dir).some(name => name.startsWith('.concourse-dispatches.json.'))) {
      held = true
      reached.resolve()
      await release.promise
    }
    return sync.call(this)
  }
  const answer = send()
  try {
    const early = await Promise.race([reached.promise.then(() => false), answer.then(() => true)])
    check('the final ledger flush yields the loop without a receipt or a held writer lock', !early && !existsSync(`${path}.lock`))
    await during()
  } finally {
    release.resolve()
    handle.sync = sync
  }
  return answer
}
{
  const req = request()
  const id = req.clientMessageId
  const answer = await held(() => dispatch(req), async () => {
    check('only the committed starting state is visible to decision readers', disk()[id]?.state === 'starting' && readConcourseDispatchesStrict(dir)[id]?.state === 'starting')
    const other = request().clientMessageId
    const records = disk()
    records[other] = { schema: 1, clientMessageId: other, promptDigest: 'other', state: 'queued', stateRevision: 1, acceptedAt: Date.now() }
    replace(records)
    check('a concurrent withdrawal is durable before its caller returns', await withdrawConcourseDispatch(other, dir) && disk()[other]?.state === 'failed')
  })
  check('the durable receipt includes the other writer’s change and the right revision', answer.ok && answer.stateRevision === 3 && disk()[id]?.state === 'working' && disk()[id]?.stateRevision === 3 && Object.values(disk()).some(r => r.reason?.includes('withdrawn')))
  const again = await dispatch(req)
  const edit = await dispatch({ ...req, prompt: 'changed' })
  check('replay and edited replay do not redeliver', again.ok && again.replay === 'replayed' && !edit.ok && edit.replay === 'edited-replay' && deliveries === 1)
}
{
  const req = request()
  const id = req.clientMessageId
  const before = deliveries
  const answer = await held(() => dispatch(req), async () => {
    const records = disk()
    records[id] = { ...records[id]!, stateRevision: 5, state: 'failed', reason: 'newer decision' }
    replace(records)
  })
  const kept = readConcourseDispatchesStrict(dir)[id]
  check('a newer failure wins on disk and gets no stale successful receipt; the runner had accepted, so the answer is unconfirmed, not a refusal, and the failed record says the line was taken', !answer.ok && answer.unconfirmed === true && answer.state === 'failed' && kept?.state === 'failed' && kept.reason === 'newer decision' && kept.stateRevision === 6 && kept.deliveredAt !== undefined)
  const again = await dispatch(req)
  check('the same line sent again is unconfirmed again and is not delivered a second time', !again.ok && again.unconfirmed === true && again.replay === 'replayed' && deliveries === before + 1)
}
{
  const req = request()
  const id = req.clientMessageId
  const answer = await held(() => dispatch(req), async () => {
    failWorkingDispatchesForRunner(runnerId, 'lost runner', dir)
  })
  check('losing the runner during its receipt cannot put the dead runner back to work, and a line it had accepted is answered unconfirmed', !answer.ok && answer.unconfirmed === true && disk()[id]?.state === 'failed' && disk()[id]?.reason === 'lost runner')
}
{
  const req = request()
  const id = req.clientMessageId
  ack = async () => ({ accepted: false, reason: 'the runner refused' })
  const answer = await held(() => dispatch(req), async () => {
    const records = disk()
    records[id] = { ...records[id]!, stateRevision: 5, state: 'failed', reason: 'newer decision' }
    replace(records)
  })
  ack = async () => ({ accepted: true })
  const again = await dispatch(req)
  check('a runner’s refusal crossed by a newer failure stays a refusal, at once and when the line is sent again', !answer.ok && answer.unconfirmed !== true && answer.error === 'newer decision' && disk()[id]?.stateRevision === 5 && disk()[id]?.deliveredAt === undefined && !again.ok && again.unconfirmed !== true && again.replay === 'replayed')
}
for (const accepted of [true, false]) {
  const req = request()
  const id = req.clientMessageId
  const confirmation = Promise.withResolvers<QueueAck | null>()
  ack = async () => { throw new PendingQueueAck(confirmation.promise) }
  const before = deliveries
  const pending = await dispatch(req)
  const duplicate = await dispatch(req)
  check('the duplicate of an unconfirmed send sees only starting', !!pending.confirmation && !!duplicate.unconfirmed && duplicate.state === 'starting' && deliveries === before + 1)
  const answer = await held(() => {
    confirmation.resolve(accepted ? { accepted: true } : null)
    return pending.confirmation!
  }, async () => {
    const replay = await dispatch(req)
    check('a duplicate during late confirmation sees starting and does not deliver', !!replay.unconfirmed && disk()[id]?.state === 'starting' && deliveries === before + 1)
  })
  check(`the late ${accepted ? 'acceptance' : 'runner close'} commits before confirmation`, answer.ok === accepted && disk()[id]?.state === (accepted ? 'working' : 'failed') && answer.stateRevision === disk()[id]?.stateRevision)
}
{
  const first = request()
  const second = request()
  const a = Promise.withResolvers<QueueAck>()
  const b = Promise.withResolvers<QueueAck>()
  const order: string[] = []
  ack = async () => { throw new PendingQueueAck(a.promise) }
  const one = (await dispatch(first)).confirmation!.then(() => { order.push('first') })
  ack = async () => { throw new PendingQueueAck(b.promise) }
  const two = (await dispatch(second)).confirmation!.then(() => { order.push('second') })
  let drain: Promise<void> | undefined
  let drained = false
  await held(() => {
    a.resolve({ accepted: true })
    return one
  }, async () => {
    b.resolve({ accepted: false, reason: 'second' })
    const duplicate = await dispatch(second)
    drain = drainDispatchWrites().then(() => { drained = true })
    await dispatch(first)
    check('another confirmation and the shutdown drain both wait behind the held receipt', !drained && !!duplicate.unconfirmed && order.length === 0)
  })
  await drain
  const records = disk()
  await two
  check('the drain includes both commits in confirmation order', order.join(',') === 'first,second' && records[first.clientMessageId]?.state === 'working' && records[second.clientMessageId]?.state === 'failed')
}
const close = handle.close
async function prepared<T>(send: () => Promise<T>): Promise<{ answer: T; attempts: number }> {
  let attempts = 0
  handle.close = async function () {
    if (readdirSync(dir).some(name => name.startsWith('.concourse-dispatches.json.'))) attempts++
    return close.call(this)
  }
  try {
    const answer = await send()
    return { answer, attempts }
  } finally {
    handle.close = close
  }
}
const ledgerFault = (phase: string, file: string): string => `${phase}@${file}:throw#${phase === 'rename' ? 2 : 1}`
for (const phase of ['flush-file', 'rename', 'flush-dir']) {
  const req = request()
  const before = deliveries
  ack = async () => {
    process.env.MERCURY_FAULT_INJECT = ledgerFault(phase, 'concourse-dispatches.json')
    return { accepted: false, reason: 'not taken' }
  }
  const { answer, attempts } = await prepared(() => dispatch(req))
  delete process.env.MERCURY_FAULT_INJECT
  check(`a ${phase} failure of the ledger’s own write${phase === 'rename' ? ', the second rename after the lock’s owner file,' : ''} is met by a second prepared write that records the refusal without repeating delivery`, attempts === 2 && deliveries === before + 1 && !answer.ok && answer.error === 'not taken' && disk()[req.clientMessageId]?.state === 'failed' && disk()[req.clientMessageId]?.reason === 'not taken')
  check('neither discarded nor failed attempts leave prepared dispatches', !readdirSync(dir).some(name => name.startsWith('.concourse-dispatches.json.')))
}
{
  const req = request()
  const before = deliveries
  ack = async () => {
    process.env.MERCURY_FAULT_INJECT = ledgerFault('flush-dir', 'dispatches.json')
    return { accepted: true }
  }
  const { answer, attempts } = await prepared(() => dispatch(req))
  delete process.env.MERCURY_FAULT_INJECT
  ack = async () => ({ accepted: true })
  const again = await dispatch(req)
  check('a line the runner took whose receipt was renamed into place before its folder flush failed is answered yes after a second write, and is not delivered again', attempts === 2 && answer.ok && answer.state === 'working' && disk()[req.clientMessageId]?.state === 'working' && again.ok && again.replay === 'replayed' && deliveries === before + 1)
}
{
  const req = request()
  const id = req.clientMessageId
  const answer = await held(() => dispatch(req), async () => {
    process.env.MERCURY_FAULT_INJECT = ledgerFault('rename', 'dispatches.json')
    failWorkingDispatchesForRunner(runnerId, 'lost runner', dir)
    delete process.env.MERCURY_FAULT_INJECT
  })
  await drainDispatchWrites()
  const kept = disk()[id]
  const again = await dispatch(req)
  check('a lost runner whose own ledger write was refused once and lands after the receipt keeps the time the runner took the line, one revision on, so the line sent again is unconfirmed and not refused', answer.ok && kept?.state === 'failed' && kept.reason === 'lost runner' && kept.deliveredAt !== undefined && kept.stateRevision === 4 && !again.ok && again.unconfirmed === true && again.replay === 'replayed')
}
{
  const req = request()
  const before = deliveries
  ack = async () => {
    process.env.MERCURY_FAULT_INJECT = 'flush-file@concourse-dispatches.json:throw'
    return { accepted: true }
  }
  const lost = await dispatch(req)
  delete process.env.MERCURY_FAULT_INJECT
  const replay = await dispatch(req)
  check('exhausted storage retries cannot promise delivery or send the same line twice', !lost.ok && !!lost.unconfirmed && !!replay.unconfirmed && deliveries === before + 1 && disk()[req.clientMessageId]?.state === 'starting')
}
{
  let admits: 'held' | 'taken, and the ledger cannot be written' | 'taken' = 'held'
  const starts = makeConcourseDispatchHandler({
    dir,
    admit: async () => {
      if (admits === 'held') return { ok: false, code: 'runtime-ceiling', error: 'every seat is taken' }
      if (admits !== 'taken') process.env.MERCURY_FAULT_INJECT = 'flush-file@concourse-dispatches.json:throw'
      return { ok: true, runnerId, sessionId: crypto.randomUUID(), workspaceId: proofHome }
    },
    deliver: async () => ({ accepted: true }),
  })
  const waiting = { clientMessageId: crypto.randomUUID(), prompt: 'a start that waits with a picture', workspaceDir: proofHome }
  const staged = await stageImage(proofHome, waiting.clientMessageId, { type: 'image/png', bytes: crypto.getRandomValues(new Uint8Array(4096)) })
  const kept = async (): Promise<boolean> => (await takeStagedImage(proofHome, waiting.clientMessageId, staged.block)) !== null
  const sameWords = () => ({ clientMessageId: crypto.randomUUID(), prompt: waiting.prompt, workspaceDir: proofHome })
  const heldStart = await starts({ ...waiting, content: [staged.block, { type: 'text', text: waiting.prompt }] })
  check('a start that is held keeps the staged picture its held record names', !heldStart.ok && heldStart.heldReason !== undefined && disk()[waiting.clientMessageId]?.heldOp !== undefined && (await kept()))
  admits = 'taken, and the ledger cannot be written'
  const unwritten = await starts(sameWords()).then(
    answer => answer.ok,
    () => false,
  )
  delete process.env.MERCURY_FAULT_INJECT
  check('when the same words are admitted under another id and the ledger cannot be written, the held start is still held and still has its picture', !unwritten && disk()[waiting.clientMessageId]?.heldOp !== undefined && (await kept()))
  admits = 'taken'
  const superseding = await starts(sameWords())
  check('once the same words are admitted under another id and written, the held start is failed as superseded and only then is its picture gone', superseding.ok && disk()[waiting.clientMessageId]?.state === 'failed' && disk()[waiting.clientMessageId]?.reason?.includes('superseded') === true && !(await kept()))
}
