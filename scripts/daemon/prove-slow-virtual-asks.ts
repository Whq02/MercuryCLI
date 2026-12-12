#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { otherEndIsNamedHere } from '../../src/daemon/phone-door/otherEnd.ts'
import { chatNameOf } from '../../src/daemon/phone-door/seam.ts'
import type { Chat } from '../../src/daemon/phone-door/wire/directory.ts'
import { skipProof } from '../lib/captureDriver.ts'
import { ask, startGateDaemon, stopGateDaemon, type GateDaemon } from '../lib/controlGateDaemon.ts'
import { chatsOf, doorPhone, freePort, hangUpEveryPhone, pairedCookie, type DoorPhone, type EntryFrame } from '../lib/doorPhone.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { standInTailscale } from '../lib/standInTailscale.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const HINT =
  'an ask raised by a call no record of the session holds (a tool an Eval cell calls, a project check) is marked by its runner as an ask of a virtual call (src/daemon/runner/runnerAsks.ts), the daemon keeps the mark in what it publishes (src/daemon/session-seat/permissionAsks.ts), and the door shows a marked ask without waiting for its call (src/daemon/phone-door/chat/log.ts)'
const PROTO = 22
const WAIT_MS = 60_000
const NOWHERE = 'http://127.0.0.1:1'
const RUN_THE_CELL = 'RUN-THE-CELL-THAT-WRITES'
const CHECK_THE_PROJECT = 'CHECK-THE-PROJECT'

type Reply = { ok?: boolean; error?: string; sessionId?: string; door?: { state: 'open' | 'closed'; setUp?: string } }

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 2000)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)

if (!otherEndIsNamedHere()) skipProof('prove-slow-virtual-asks', 'the phone’s door stays closed on this system, because Mercury cannot yet tell here which program is on the other end of a connection; every row of this proof is read by a phone at an open door, and the closed door itself is held by prove-slow-phone-door')

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'virtual-asks-')))
const root = join(scratch, 'here')
const home = join(root, 'home')
const work = join(root, 'work')
const app = join(scratch, 'app')
let daemon: GateDaemon | undefined
const started = Date.now()
try {
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  for (const folder of [work, app]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(app, 'index.html'), '<!doctype html><title>the app</title>')
  writeFileSync(join(work, 'pyproject.toml'), '[project]\nname = "checked"\nversion = "0.1.0"\n')
  writeFileSync(join(work, 'checked.py'), 'def answer() -> int:\n    return 42\n')
  seedFirstRun(home, [work])
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ phone: { port, app } }))
  const written = join(work, 'from-the-cell.txt')
  const fixture = await startFixtureApi(
    [
      { kind: 'text', text: 'ok', whenSaid: 'Say ok.' },
      { kind: 'tool_use', id: 'toolu_the_cell', name: 'Eval', input: { language: 'js', code: `await tool.Write({ file_path: ${j(written)}, content: 'from the cell\\n' }); console.log('THE-CELL-WENT-ON')` }, whenSaid: RUN_THE_CELL },
      { kind: 'text', text: 'THE-CELL-IS-DONE', whenBody: 'toolu_the_cell' },
      { kind: 'tool_use', id: 'toolu_the_check', name: 'LspRead', input: { operation: 'check', paths: [work] }, whenSaid: CHECK_THE_PROJECT },
      { kind: 'text', text: 'THE-CHECK-IS-DONE', whenBody: 'toolu_the_check' },
      ...Array.from({ length: 12 }, (): ScriptedTurn => ({ kind: 'text', text: 'ok' })),
    ],
    { jsonForNonStream: true },
  )
  const providers = { ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: fixture.url, MERCURY_BOOT_PREFLIGHT: '0', HTTPS_PROXY: NOWHERE, HTTP_PROXY: NOWHERE, NO_PROXY: '127.0.0.1,localhost', ...standInTailscale(scratch).env }
  const plane = (): { pid: number; controlSock: string } => JSON.parse(readFileSync(join(home, 'daemon', 'daemon.json'), 'utf8')) as { pid: number; controlSock: string }
  const verb = (frame: Record<string, unknown>): Promise<Reply> => ask(plane().controlSock, { proto: PROTO, auth: daemon!.key, ...frame }) as Promise<Reply>
  const asksStanding = (session: string): Array<{ requestId: string; toolUseId: string; virtual?: true }> => {
    try {
      return (JSON.parse(readFileSync(join(home, 'daemon', 'session-asks', `${session}.json`), 'utf8')) as { asks: Array<{ requestId: string; toolUseId: string; virtual?: true }> }).asks
    } catch {
      return []
    }
  }

  daemon = await startGateDaemon(root, providers)
  const first = await verb({ op: 'sessionDispatch', clientMessageId: randomUUID(), workspaceDir: work, prompt: 'Say ok.', by: 'operator' })
  const session = first.sessionId ?? ''
  const opened = await verb({ op: 'phone-door', do: 'open', agreed: true })
  const cookie = await pairedCookie(origin, opened.door?.setUp ?? '', 'proof-phone')
  const glass: DoorPhone = doorPhone(origin, cookie)
  glass.say({ kind: 'hello', wire: 1, device: 'proof-phone', life: 'life-1' })
  let chat: Chat | undefined
  await untilAsync(() => {
    chat = glass.frames.flatMap(frame => (frame.kind === 'directory' ? chatsOf(frame.directory) : [])).find(listed => chatNameOf(listed.id)?.session === session)
    return chat !== undefined
  }, WAIT_MS, 25)
  if (chat !== undefined) glass.say({ kind: 'watch', chat: chat.id, after: 0 })
  await untilAsync(() => glass.frames.some(frame => frame.kind === 'watching'), WAIT_MS, 25)
  const says = (words: string): void => glass.say({ kind: 'say', op: `say-${randomUUID()}`, chat: chat?.id, prompt: { type: 'prompt', id: randomUUID(), content: words, sent_at: new Date().toISOString() } })
  const answered: string[] = []
  const answerEach = (): void => {
    for (const frame of glass.entries()) {
      if (frame.entry.is !== 'ask' || answered.includes(frame.entry.id)) continue
      answered.push(frame.entry.id)
      glass.say({ kind: 'answer', op: `answer-${frame.entry.id}`, chat: chat?.id, ask: frame.entry.id, answer: { outcome: 'allow' } })
    }
  }
  const saidText = (words: string): boolean => glass.entries().some(frame => frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.text === words)
  const askOf = (prefix: string, tool: string): { entry: EntryFrame; standing: boolean } | undefined => {
    const frame = glass.entries().find(told => told.entry.is === 'ask' && told.entry.request.kind === 'tool' && told.entry.request.tool_name === tool && told.entry.request.tool_use_id.startsWith(prefix))
    if (frame === undefined || frame.entry.is !== 'ask') return undefined
    const id = frame.entry.id
    const settledBefore = glass.entries().some(told => told.entry.is === 'settled' && told.entry.ask === id && told.n < frame.n)
    return { entry: frame, standing: !settledBefore }
  }
  const receiptOf = (id: string): unknown => glass.frames.find(frame => frame.kind === 'receipt' && frame.op === `answer-${id}`)
  const takenBy = (id: string): boolean => {
    const told = (receiptOf(id) as { receipt?: { to?: unknown; taken?: unknown } } | undefined)?.receipt
    return told?.to === 'answer' && told.taken === true
  }

  console.log('§1 a tool a cell of Eval calls asks, and a phone answers it')
  const begun = await untilAsync(() => saidText('ok'), WAIT_MS, 50)
  let cellAsk: ReturnType<typeof askOf>
  let cellAskStood: Array<{ requestId: string; toolUseId: string; virtual?: true }> = []
  says(RUN_THE_CELL)
  const cellDone = await untilAsync(() => {
    const found = askOf('evalb_', 'Write')
    if (found !== undefined && cellAsk === undefined) {
      cellAsk = found
      cellAskStood = asksStanding(session).filter(standing => standing.toolUseId.startsWith('evalb_'))
    }
    answerEach()
    return saidText('THE-CELL-IS-DONE')
  }, WAIT_MS, 50)
  const cellId = cellAsk?.entry.entry.is === 'ask' ? cellAsk.entry.entry.id : ''
  check(
    'a tool a cell of Eval calls asks: the ask stands in the daemon marked as an ask of a virtual call, the phone is sent it while it stands, answers it and is told taken, the tool runs, and the cell goes on to its end',
    begun && cellAsk !== undefined && cellAsk.standing && cellAskStood.length === 1 && cellAskStood[0]!.virtual === true && takenBy(cellId) && existsSync(written) && readFileSync(written, 'utf8') === 'from the cell\n' && cellDone,
    j({ begun, asked: cellAsk === undefined ? null : { n: cellAsk.entry.n, standing: cellAsk.standing }, stood: cellAskStood.map(standing => ({ call: standing.toolUseId.slice(0, 6), virtual: standing.virtual ?? false })), receipt: (receiptOf(cellId) as { receipt?: unknown } | undefined)?.receipt ?? null, written: existsSync(written) ? readFileSync(written, 'utf8') : null, cellDone, log: glass.entries().slice(-14).map(frame => `${frame.n} ${frame.entry.is}${frame.entry.is === 'row' ? ` ${frame.entry.row.type}` : ''}`) }),
  )

  console.log('§2 a project check asks, and a phone answers it')
  let checkAsk: ReturnType<typeof askOf>
  let checkAskStood: Array<{ requestId: string; toolUseId: string; virtual?: true }> = []
  says(CHECK_THE_PROJECT)
  const checkDone = await untilAsync(() => {
    const found = askOf('project-check-', 'Bash')
    if (found !== undefined && checkAsk === undefined) {
      checkAsk = found
      checkAskStood = asksStanding(session).filter(standing => standing.toolUseId.startsWith('project-check-'))
    }
    answerEach()
    return saidText('THE-CHECK-IS-DONE')
  }, WAIT_MS, 50)
  const checkId = checkAsk?.entry.entry.is === 'ask' ? checkAsk.entry.entry.id : ''
  const checkResult = fixture.requests.flatMap(request => ((request.body as { messages?: Array<{ content?: unknown }> } | null)?.messages ?? []).flatMap(message => (Array.isArray(message.content) ? (message.content as Array<{ type?: string; tool_use_id?: string; content?: unknown }>) : [])).filter(block => block.type === 'tool_result' && block.tool_use_id === 'toolu_the_check').map(block => (typeof block.content === 'string' ? block.content : Array.isArray(block.content) ? block.content.map(part => String((part as { text?: unknown }).text ?? '')).join('') : ''))).at(-1) ?? ''
  const ranLine = checkResult.split('\n').find(line => line.startsWith('Ran:')) ?? ''
  const ranCheck = ranLine.includes('pyright') && ranLine.includes('(exit 0)')
  check(
    'a project check asks to run its command: the ask stands in the daemon marked as an ask of a virtual call, the phone is sent it while it stands, answers it and is told taken, the check runs (its result’s Ran: line names Pyright, exit 0), and the turn goes on to its end',
    checkAsk !== undefined && checkAsk.standing && checkAskStood.length === 1 && checkAskStood[0]!.virtual === true && takenBy(checkId) && checkDone && ranCheck,
    j({ asked: checkAsk === undefined ? null : { n: checkAsk.entry.n, standing: checkAsk.standing }, stood: checkAskStood.map(standing => ({ call: standing.toolUseId.slice(0, 14), virtual: standing.virtual ?? false })), receipt: (receiptOf(checkId) as { receipt?: unknown } | undefined)?.receipt ?? null, checkDone, ranLine, result: checkResult.slice(0, 600), log: glass.entries().slice(-14).map(frame => `${frame.n} ${frame.entry.is}${frame.entry.is === 'row' ? ` ${frame.entry.row.type}` : ''}`) }),
  )
  await fixture.close()
} finally {
  hangUpEveryPhone()
  if (daemon !== undefined) {
    const sock = existsSync(join(home, 'daemon', 'daemon.json')) ? (JSON.parse(readFileSync(join(home, 'daemon', 'daemon.json'), 'utf8')) as { controlSock: string }).controlSock : daemon.sock
    await stopGateDaemon({ ...daemon, sock })
  }
  removeScratch(scratch)
}

console.log(`\nprove-slow-virtual-asks: ${failures === 0 ? 'ALL LAWS HOLD' : `${failures} FAILURE(S)`} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
