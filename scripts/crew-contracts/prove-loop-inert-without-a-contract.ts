#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { distBuildInputs } from '../lib/distProvenance.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { bootLead, closeWorld, LEAD_MODEL, makeWorld, ROOT } from '../crew/crew-world.ts'

const GOLDEN = join(import.meta.dir, 'fixtures', 'loop-recording.json')
const RECORD = process.argv.includes('--record')
const WHERE = `fix: with no contract bound the turn loop makes the requests, writes the rows and fires the hooks that 1.1.2 did — the optional TurnParams field must change nothing while it is unset (src/engine/loop/turn-machine.ts and src/engine/loop/turn/). The recording in ${GOLDEN.slice(ROOT.length + 1)} was taken on 9e1c981560; if a change to it is meant, run this proof with --record on the tree that should become the reference and say so in the commit`

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1200)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the loop recording ran past 300s: a scripted turn never settled. ${WHERE}`)
  process.exit(1)
}, 300_000)
watchdog.unref?.()

const stale = distBuildInputs(ROOT)
if (!existsSync(join(ROOT, 'dist', 'mercury.mjs')) || stale.stale) {
  console.log(`  [FAIL] this proof drives the built product and dist/mercury.mjs is ${existsSync(join(ROOT, 'dist', 'mercury.mjs')) ? `stale (${stale.line})` : 'absent'} — run \`bun run build.ts\` in ${ROOT}, then run this proof again`)
  process.exit(1)
}

type Block = { type?: string; text?: string; name?: string; id?: string; tool_use_id?: string; content?: unknown; is_error?: boolean }
type Item = { role?: string; content?: unknown }
type Body = { model?: string; messages?: Item[]; tool_choice?: unknown }
type Recording = { requests: string[][]; rows: string[]; hooks: string[]; transcripts: Record<string, string[]> }

const marks = (text: string): string => [...new Set(text.match(/R6-[A-Z0-9-]+/g) ?? [])].join(',')
const flat = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => flat((part as Block).text ?? (part as Block).content ?? '')).join('\n') : '')
function blockOf(block: Block): string | null {
  if (block.type === 'text') return (block.text ?? '').trimStart().startsWith('<system-reminder>') ? null : `text(${marks(block.text ?? '')})`
  if (block.type === 'tool_use') return `tool_use(${block.name}#${block.id})`
  if (block.type === 'tool_result') return `tool_result(${block.tool_use_id}${block.is_error === true ? '!' : ''}:${marks(flat(block.content))})`
  return block.type ?? 'unknown'
}
function requestOf(body: Body): string[] {
  const items = body.messages ?? []
  const lines = items.map(item => `${item.role}: ${typeof item.content === 'string' ? `text(${marks(item.content)})` : (item.content as Block[]).map(blockOf).filter(Boolean).join(' ')}`)
  return [`model ${body.model} tool_choice ${JSON.stringify(body.tool_choice ?? null)}`, ...lines.filter(line => !/^user: $/.test(line))]
}
function rowOf(row: Record<string, unknown>): string | null {
  const type = String(row.type)
  if (type === 'wait' || type === 'session') return null
  if (type === 'task') return row.state === 'progress' ? null : `task ${row.state} ${row.task_type ?? ''} ${row.status ?? ''}`.trim()
  if (type === 'tool_call') return `tool_call ${row.tool}#${row.call_id}${row.parent_call_id ? ` in ${row.parent_call_id}` : ''}`
  if (type === 'tool_result') return `tool_result ${row.call_id} ${row.status}${row.parent_call_id ? ` in ${row.parent_call_id}` : ''}`
  if (type === 'text') return `text(${marks(String(row.text ?? ''))})${row.parent_call_id ? ` in ${row.parent_call_id}` : ''}`
  if (type === 'step') return `step ${row.stop}${row.parent_call_id ? ` in ${row.parent_call_id}` : ''}`
  if (type === 'notice') return `notice ${row.code ?? ''}`.trim()
  if (type === 'outcome') return `outcome ${row.status}`
  return type
}
function transcriptOf(file: string): string[] {
  const latest = new Map<string, { ordinal: number; line: string }>()
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.trim() === '') continue
    const record = JSON.parse(line) as { recordId?: string; creationOrdinal?: string; payload?: { kind?: string; attachmentType?: string; content?: unknown; fields?: { event?: string; outcome?: string } } }
    const payload = record.payload ?? {}
    const content = Array.isArray(payload.content) ? (payload.content as Array<{ kind?: string; name?: string; callId?: string; text?: string }>).map(part => (part.kind === 'tool-use' ? `tool-use(${part.name}#${part.callId})` : part.kind === 'tool-result' ? `tool-result(${part.callId})` : part.kind === 'text' ? ((part.text ?? '').trimStart().startsWith('<system-reminder>') ? null : `text(${marks(part.text ?? '')})`) : part.kind)).filter(Boolean).join(' ') : typeof payload.content === 'string' ? `text(${marks(payload.content)})` : ''
    const words = payload.kind === 'attachment' ? `attachment ${payload.attachmentType}${payload.attachmentType === 'hook' ? ` ${payload.fields?.event} ${payload.fields?.outcome}` : ''}` : `${payload.kind} ${content}`.trim()
    latest.set(String(record.recordId), { ordinal: Number(record.creationOrdinal ?? 0), line: words })
  }
  return [...latest.values()].sort((a, b) => a.ordinal - b.ordinal).map(row => row.line).filter(line => !/^(input|output)$/.test(line) && !line.startsWith('undefined'))
}
function hooksOf(log: string): string[] {
  if (!existsSync(log)) return []
  return readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => {
    const payload = JSON.parse(line) as { event?: string; answer?: string; prompt?: string; again?: boolean; status?: string }
    return [payload.event, payload.prompt !== undefined ? `prompt(${marks(payload.prompt)})` : '', payload.answer !== undefined ? `answer(${marks(payload.answer)})` : '', payload.again !== undefined ? `again ${payload.again}` : '', payload.status ?? ''].filter(Boolean).join(' ')
  })
}

const lead = (parent: string, turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenSaid: parent, model: LEAD_MODEL }) as ScriptedTurn
const helper = (opening: string, turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenSaid: opening }) as ScriptedTurn
const hookSettings = (dir: string): string => {
  const log = join(dir, 'turn-hooks.jsonl')
  const flag = join(dir, 'blocked-once')
  const logger = `payload="$(cat)"; printf '%s\\n' "$payload" >> '${log}'`
  return JSON.stringify({ events: { hooks: { 'turn.start': [{ name: 'start log', run: logger }], 'turn.answer': [{ name: 'answer log', run: `${logger}; if [ ! -f '${flag}' ] && printf '%s' "$payload" | grep -q R6-BLOCK-THIS-ANSWER; then touch '${flag}'; echo R6-HOOK-SAYS-AGAIN >&2; exit 2; fi` }], 'turn.end': [{ name: 'end log', run: logger }] } } })
}

async function recordSession(
  label: string,
  script: ScriptedTurn[],
  argv: string[],
  tools: string[],
  drive: (ctl: {
    ask: (words: string) => Promise<void>
    submit: (words: string) => void
    answered: (words: string) => Promise<void>
    waitHook: (needle: string) => Promise<void>
    waitRowAfter: (after: string, wanted: string) => Promise<void>
  }) => Promise<string>,
): Promise<Recording> {
  const world = await makeWorld(label, script)
  const hookLog = join(world.dir, 'turn-hooks.jsonl')
  writeFileSync(join(world.config, 'settings.json'), hookSettings(world.dir))
  mkdirSync(join(world.project, '.mercury', 'agents'), { recursive: true })
  writeFileSync(join(world.project, '.mercury', 'agents', 'plain-talker.md'), '---\nname: plain-talker\ndescription: A helper with no tools, which answers in prose\ntools: []\n---\nYou answer in prose.\n')
  const session = bootLead(world, ['--sovereign', '--session-id', randomUUID(), ...argv], tools)
  let outcomes = 0
  const settled = (): number => session.frames.filter(row => row.type === 'outcome').length
  const rowsNow = (): string[] => session.frames.map(rowOf).filter((row): row is string => row !== null)
  const ask = async (words: string): Promise<void> => {
    session.submit(words)
    outcomes++
    await session.waitFor(`the lead settled "${words}"`, () => settled() >= outcomes)
  }
  const waitHook = (needle: string): Promise<void> =>
    session.waitFor(`hook logged "${needle}"`, () => hooksOf(hookLog).includes(needle))
  const waitRowAfter = (after: string, wanted: string): Promise<void> =>
    session.waitFor(`row "${wanted}" after "${after}"`, () => {
      const current = rowsNow()
      const at = current.indexOf(after)
      return at !== -1 && current.slice(at + 1).includes(wanted)
    })
  try {
    const finalHook = await drive({
      ask,
      submit: words => session.submit(words),
      answered: words => session.waitFor(`the lead's turn ended on "${words}"`, () => session.frames.some(row => row.type === 'outcome' && row.answer === words)),
      waitHook,
      waitRowAfter,
    })
    await waitHook(finalHook)
    await session.end()
    const projects = join(world.config, 'projects')
    const transcripts: Record<string, string[]> = {}
    for (const file of (readdirSync(projects, { recursive: true }) as string[]).filter(name => name.endsWith('.jsonl') && !name.includes('lineage')).sort()) {
      const rows = transcriptOf(join(projects, file))
      transcripts[file.includes('subagents') ? `helper ${rows.find(row => row.startsWith('input text('))?.slice('input text('.length, -1) ?? '(no opening)'}` : 'main'] = rows
    }
    const requests = world.fixture.messageRequests().map(request => requestOf(request.body as Body))
    for (let i = 0; i + 1 < requests.length; i++) {
      if (requests[i]!.at(-1) === `user: text(${LATE})` && requests[i + 1]!.at(-1) === 'user: tool_result(r6-launch-late:)') {
        ;[requests[i], requests[i + 1]] = [requests[i + 1]!, requests[i]!]
        break
      }
    }
    return {
      requests,
      rows: rowsNow(),
      hooks: hooksOf(hookLog),
      transcripts: Object.fromEntries(Object.entries(transcripts).sort(([a], [b]) => a.localeCompare(b))),
    }
  } finally {
    await session.terminate()
    await closeWorld(world)
  }
}

const TALKER = 'R6-TALKER-BRIEF'
const LATE = 'R6-LATE-TALKER-BRIEF'
const TOOLLESS = 'plain-talker'
let releaseLate!: () => void
const lateGate = new Promise<void>(resolve => {
  releaseLate = resolve
})
const recordings: Record<string, Recording> = {}
try {
  recordings.session = await recordSession(
    'crew-loop-recording',
    [
      lead('R6-MAIN-TOOLS', { kind: 'tool_use', name: 'Read', id: 'r6-main-read', input: { file_path: 'README.md' } }),
      lead('R6-MAIN-TOOLS', { kind: 'paced_tool_use', preDeltas: ['R6-MAIN-BETWEEN'], gapMs: 1, tools: [{ name: 'Glob', id: 'r6-main-glob', input: { pattern: '*.md' } }, { name: 'Read', id: 'r6-main-reread', input: { file_path: 'README.md' } }] }),
      lead('R6-MAIN-TOOLS', { kind: 'text', text: 'R6-MAIN-FIRST-ANSWER R6-BLOCK-THIS-ANSWER' }),
      lead('R6-MAIN-TOOLS', { kind: 'text', text: 'R6-MAIN-SECOND-ANSWER' }),
      helper(TALKER, { kind: 'text', text: 'R6-TALKER-REPORT' }),
      lead('R6-MAIN-HELPER', { kind: 'tool_use', name: 'Crewmate', id: 'r6-launch-talker', input: { description: 'toolless helper', prompt: TALKER, crewmate_type: TOOLLESS } }),
      lead('R6-MAIN-HELPER', { kind: 'text', text: 'R6-MAIN-SAW-TALKER' }),
      helper(LATE, { kind: 'paced', deltas: ['R6-LATE-TALKER-REPORT'], gapMs: 1, gate: lateGate }),
      lead('R6-MAIN-BACKGROUND', { kind: 'tool_use', name: 'Crewmate', id: 'r6-launch-late', input: { description: 'late toolless helper', prompt: LATE, crewmate_type: TOOLLESS, run_in_background: true } }),
      lead('R6-MAIN-BACKGROUND', { kind: 'text', text: 'R6-MAIN-LAUNCHED-LATE' }),
      { kind: 'text', text: 'R6-MAIN-NOTED-LATE', whenBody: 'R6-LATE-TALKER-REPORT', model: LEAD_MODEL },
      ...Array.from({ length: 6 }, () => ({ kind: 'text' as const, text: 'R6-FIXTURE-SPARE-TURN' })),
    ],
    [],
    ['Crewmate', 'Read', 'Glob'],
    async ({ ask, submit, answered, waitHook, waitRowAfter }) => {
      await ask('R6-MAIN-TOOLS')
      await ask('R6-MAIN-HELPER')
      submit('R6-MAIN-BACKGROUND')
      await waitHook('turn.end answer(R6-MAIN-LAUNCHED-LATE) completed')
      await waitRowAfter('text(R6-MAIN-LAUNCHED-LATE)', 'turn')
      releaseLate()
      await answered('R6-MAIN-NOTED-LATE')
      return 'turn.end answer(R6-MAIN-NOTED-LATE) completed'
    },
  )
  recordings.schema = await recordSession(
    'crew-loop-recording-schema',
    [
      { kind: 'tool_use', name: 'StructuredOutput', id: 'r6-own-yield', input: { answer: 'the main session answers' }, preText: 'R6-OWN-WORDS', model: LEAD_MODEL },
      { kind: 'text', text: 'R6-OWN-CLOSING', model: LEAD_MODEL },
      ...Array.from({ length: 4 }, () => ({ kind: 'text' as const, text: 'R6-FIXTURE-SPARE-TURN' })),
    ],
    ['--schema', JSON.stringify({ type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false })],
    ['Read'],
    async ({ ask }) => {
      await ask('R6-OWN-ASK')
      return 'turn.end answer(R6-OWN-CLOSING) completed'
    },
  )
  if (RECORD) {
    mkdirSync(dirname(GOLDEN), { recursive: true })
    writeFileSync(GOLDEN, `${JSON.stringify(recordings, null, 1)}\n`)
    console.log(`recorded ${Object.values(recordings).reduce((sum, recording) => sum + recording.requests.length, 0)} requests to ${GOLDEN}`)
    process.exit(0)
  }
  const golden = existsSync(GOLDEN) ? (JSON.parse(readFileSync(GOLDEN, 'utf8')) as Record<string, Recording>) : {}
  check('the reference recording is in the tree', existsSync(GOLDEN), `${GOLDEN} is absent`)
  for (const [name, recording] of Object.entries(recordings)) {
    const reference = golden[name]
    for (const part of ['requests', 'rows', 'hooks', 'transcripts'] as const) {
      const now = JSON.stringify(recording[part], null, 1).split('\n')
      const then = JSON.stringify(reference?.[part] ?? null, null, 1).split('\n')
      const at = now.findIndex((line, index) => line !== then[index])
      const first = at === -1 && now.length !== then.length ? Math.min(now.length, then.length) : at
      check(`${name}: the ${part} are the ones 1.1.2 ${part === 'requests' ? 'made' : part === 'hooks' ? 'fired' : 'wrote'}, in the same order`, first === -1, `first difference at line ${first + 1} of the ${part}: 1.1.2 had ${JSON.stringify(then[first] ?? '(nothing)')}, this tree has ${JSON.stringify(now[first] ?? '(nothing)')}; around it now: ${now.slice(Math.max(0, first - 2), first + 3).join(' ')}`)
    }
  }
} catch (error) {
  check('the recorded journey ran to its end', false, String(error))
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
