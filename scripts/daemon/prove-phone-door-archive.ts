#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Connection, Door, Hear } from '../../src/daemon/phone-door/seam.ts'
import type { ChatId } from '../../src/daemon/phone-door/wire/directory.ts'
import type { Receipt } from '../../src/daemon/phone-door/wire/session.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const home = realpathSync(mkdtempSync(join(tmpdir(), 'phone-archive-')))
for (const key of Object.keys(process.env)) if (key.startsWith('MERCURY_')) delete process.env[key]
process.env.HOME = home
process.env.MERCURY_CONFIG_DIR = home
const { daemonDir } = await import('../../src/daemon/control/controlSocket.ts')
const { concourseWorkersPath, readSessionWorkers, updateConcourseWorkers } = await import('../../src/daemon/concourse-workers/store.ts')
const { clearParkedFields } = await import('../../src/daemon/concourse-workers/record.ts')
const { makeConcourseControl } = await import('../../src/daemon/run/concourseControl.ts')
const { doorDirectory } = await import('../../src/daemon/phone-door/directory.ts')
const { chatPart } = await import('../../src/daemon/phone-door/chat/index.ts')
const { sessionFactsPath, sessionAsksPath } = await import('../../src/engine/connector/seatProjections.ts')
const { dirname } = await import('node:path')
const dir = daemonDir()
const folder = join(home, 'door')
const noop = () => undefined
let failures = 0
const check = (label: string, good: boolean) => {
  if (!good) failures++
  console.log(`  [${good ? 'PASS' : 'FAIL'}] ${label}${good ? '' : ' — check the owning service’s idle decision and the directory after that decision'}`)
}

try {
  mkdirSync(dir, { recursive: true })
  const ids = ['idle', 'busy', 'ask', 'cloud-ask', 'queued', 'crew', 'other', 'turn', 'held']
  const records = ids.map(sessionId => [sessionId, { schema: 1, sessionId, runnerId: sessionId, workspaceId: home, modelKey: 'claude-opus-5-5', spawnedAt: 1, lastLiveAt: 2, parkedAt: 3, title: sessionId }])
  writeFileSync(concourseWorkersPath(dir), JSON.stringify({ version: 1, workers: Object.fromEntries(records) }))
  const control = makeConcourseControl({ roster: null } as never, { requestShutdown: () => { throw Error('unexpected shutdown') }, concourseDispatchHandler: undefined as never })
  const requests: string[] = []
  const rpc = async (req: Parameters<typeof control>[0]) => {
    requests.push(req.action)
    if (req.action !== 'archive-idle') throw Error(`unexpected control ${req.action}`)
    return { ok: true, op: 'sessionControl', ...await control(req) }
  }
  const profile = { id: 2, name: 'Work', home, daemonDir: dir, own: true, rpc: rpc as never }
  const left: string[] = []
  const directory = doorDirectory({ folder, profiles: () => [profile], revs: { begin: () => ({ floor: 0, through: Number.MAX_SAFE_INTEGER }), reserve: async () => null }, logins: () => [], tell: noop, onLook: noop })
  directory.onChatLeft(({ session }) => left.push(session))
  directory.start()
  const shown = (session: string) => directory.place({ session, profile: 2 }) !== null
  const transcript = directory.place({ session: 'idle', profile: 2 })!.transcript
  mkdirSync(dirname(transcript), { recursive: true })
  writeFileSync(transcript, 'the original conversation\n')
  let archive: Hear<'archive'> | undefined
  const door = {
    folder, profile: (n: number) => n === 2 ? profile : null, place: directory.place, chatChanged: directory.look,
    hear: (kind: string, heard: Hear<'archive'>) => { if (kind === 'archive') archive = heard },
    chatLogs: noop, offer: noop, onChatLeft: noop, onAsksRead: noop, onEnd: noop,
  } as unknown as Door
  chatPart(door)
  const send = (name: string, op = name): Promise<Receipt> => new Promise(resolve => {
    if (!archive) return resolve({ to: 'refused', why: 'no_such_chat' })
    const from: Connection = { device: 'device' as never, life: 'life', backlog: () => 0, onClose: noop, refuse: noop, tell: frame => {
      if (frame.kind === 'receipt' && frame.op === op) resolve(frame.receipt)
    } }
    archive(from, { kind: 'archive', op, chat: name as ChatId })
  })
  check('ordinary parked conversations remain visible until explicitly archived', ids.every(shown))
  for (const [sessionId, data] of [['busy', { busy: true }], ['queued', { queue: [{ uuid: 'queued' }] }], ['crew', { work: [{ kind: 'agent', status: 'running' }] }]] as const) {
    const path = sessionFactsPath(sessionId, dir)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ schema: 1, sessionId, model: { effective: 'claude-opus-5-5' }, usage: {}, busy: false, queue: [], ...data }))
  }
  const asks = sessionAsksPath('ask', dir)
  mkdirSync(dirname(asks), { recursive: true })
  writeFileSync(asks, JSON.stringify({ schema: 1, sessionId: 'ask', asks: [{ requestId: 'question', askedAt: 2000, toolName: 'AskUserQuestion', toolUseId: 'q', input: {} }] }))
  writeFileSync(sessionAsksPath('cloud-ask', dir), JSON.stringify({ schema: 1, sessionId: 'cloud-ask', asks: [], cloudSeatAsks: [{ requestId: 'cloud', askedAt: 2000 }] }))
  updateConcourseWorkers(rows => { rows.turn!.lastDeliveryAt = 5; rows.held!.attachedAt = 6 }, dir)
  for (const session of ['busy', 'ask', 'cloud-ask', 'queued', 'crew', 'turn', 'held']) {
    const result = await send(`2.${session}`)
    check(`the owning service refuses ${session} work arriving after the directory was read`, result.to === 'not_delivered' && shown(session))
  }
  const before = requests.length
  check('a different profile, noncanonical id and absent session are refused without a request', (await send('1.idle')).to === 'refused' && (await send('02.idle')).to === 'refused' && (await send('2.absent')).to === 'refused' && before === requests.length)
  const result = await send('2.idle', 'once')
  directory.look()
  check('archive acknowledges the exact chat, removes it from the directory and leaves other chats alone', result.to === 'archive' && result.chat === '2.idle' && !shown('idle') && shown('other') && left.join() === 'idle')
  check('no stop, interrupt or deletion; transcript and session still exist', requests.length > 0 && requests.every(kind => kind === 'archive-idle') && readSessionWorkers(dir).idle?.parkedAt === 3 && readFileSync(transcript, 'utf8') === 'the original conversation\n')
  check('a stale selection is refused', (await send('2.idle', 'late')).to === 'refused')
  updateConcourseWorkers(rows => { clearParkedFields(rows.idle!); rows.idle!.parkedAt = 10 }, dir)
  directory.look()
  await send('2.idle', 'once')
  directory.look()
  check('delayed replay after a desktop resume and normal park never archives the session again', shown('idle'))
  directory.stop()
} finally {
  removeScratch(home)
}
console.log(failures ? `prove-phone-door-archive: ${failures} FAILURE(S)` : 'prove-phone-door-archive: ALL LAWS HOLD')
process.exitCode = failures ? 1 : 0
