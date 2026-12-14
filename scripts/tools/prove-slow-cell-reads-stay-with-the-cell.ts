#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { builtWorld, withFixtureRunner } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { handoffTurn, isHandoffRequest, TITLE_ASK_MARK, type ScriptedTurn } from '../lib/fixtureApi.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const WHERE = 'shown and shownEntries in src/platform/files/fileStateCache.ts say what the model was shown; getChangedFiles and reusableRead in src/engine/attachments/fileAttachments.ts, shownReadSnapshot in src/engine/compaction/fold/foldAttachments.ts, readCall in src/tools/read/call/call.ts and instructionFilesToAttachments in src/engine/attachments/nestedInstructions.ts read only that; read_file in src/tools/engines/eval-kernels/evalBridge.ts records the text Read records'
const NOTE = 'changed on disk since your last read or edit'
const STUB = 'This file is unchanged since it was last read.'
const STALE = 'changed on disk after your last read'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${WHERE}`}`)
}

type Call = { name: string; input: Record<string, unknown> }
type Round = { say: string; calls?: Call[]; before?: () => void | Promise<void>; closing?: ScriptedTurn; replies?: ScriptedTurn[] }
type Sent = { bytes: number; text: string; messages: unknown[] }
type Ran = { cwd: string; said: string[][]; sent: Sent[][]; modelCalls: number; cellCalls: number }
type Block = { type?: string; text?: unknown; tool_use_id?: string; content?: unknown }

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return (content as Block[]).map(block => (block.type === 'tool_result' ? textOf(block.content) : typeof block.text === 'string' ? block.text : '')).join('\n')
}

const cell = (code: string): Call => ({ name: 'Eval', input: { language: 'js', code } })
const read = (file_path: string, window: Record<string, number> = {}): Call => ({ name: 'Read', input: { file_path, ...window } })
const count = (text: string, words: string): number => text.split(words).length - 1
const unmarked = (messages: unknown[]): string => JSON.stringify(messages, (key, value) => (key === 'cache_control' ? undefined : value))
const typed = (message: unknown): string[] => (Array.isArray((message as { content?: unknown }).content) ? ((message as { content: Block[] }).content).flatMap(block => (block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])) : [])
const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))

async function session(files: Record<string, string | Buffer>, plan: (cwd: string) => Round[], env: Record<string, string> = {}): Promise<Ran> {
  const world = builtWorld()
  const cwd = realpathSync(world.cwd)
  for (const [name, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, name)), { recursive: true })
    writeFileSync(join(cwd, name), bytes)
  }
  seedFirstRun(world.env.MERCURY_CONFIG_DIR!, [cwd])
  const rounds = plan(cwd)
  const id = (round: number, call: number): string => `toolu_round${round}_call${call}`
  const script = rounds.flatMap((round, r): ScriptedTurn[] => {
    if (round.replies !== undefined) return round.replies
    const closing = round.closing ?? { kind: 'text', text: `Round ${r} is done.` }
    if (round.calls === undefined) return [{ ...closing, whenSaid: round.say }]
    return [{ kind: 'stream', blocks: [], gapMs: 0, tools: round.calls.map((call, c) => ({ id: id(r, c), ...call })), whenSaid: round.say }, { ...closing, whenBody: id(r, 0) }]
  })
  return withFixtureRunner([...script, handoffTurn()], async (runner, api) => {
    runner.onAsk(() => ({ outcome: 'deny' }) as never)
    const said: string[][] = []
    const sent: Sent[][] = []
    for (const [r, round] of rounds.entries()) {
      await round.before?.()
      const from = api.messageRequests().length
      await runner.prompt(round.say)
      await runner.waitFor(`round ${r} ends`, () => runner.rows.filter(row => row.type === 'outcome').length > r, 120_000)
      const asked = api.messageRequests().slice(from).filter(request => !request.path.includes('count_tokens') && !isHandoffRequest(request) && !request.raw.includes(TITLE_ASK_MARK))
      sent.push(asked.map(request => {
        const messages = (request.body as { messages?: Array<{ content?: unknown }> } | null)?.messages ?? []
        return { bytes: Buffer.byteLength(request.raw, 'utf8'), text: messages.map(message => textOf(message.content)).join('\n'), messages }
      }))
      const results = new Map<string, unknown>()
      for (const request of asked) {
        for (const message of (request.body as { messages?: Array<{ content?: unknown }> } | null)?.messages ?? []) {
          if (!Array.isArray(message.content)) continue
          for (const block of message.content as Block[]) if (block.type === 'tool_result' && block.tool_use_id !== undefined) results.set(block.tool_use_id, block.content)
        }
      }
      said.push((round.calls ?? []).map((_, c) => textOf(results.get(id(r, c)))))
    }
    const cellCalls = said.flat().reduce((sum, words) => sum + Number(/\[Bridge tools: (\d+) calls\.\]/.exec(words)?.[1] ?? 0), 0)
    return { cwd, said, sent, modelCalls: rounds.reduce((sum, round) => sum + (round.calls?.length ?? 0), 0), cellCalls }
  }, { argv: ['--sovereign', '--code-mode'], world, cwd, env })
}

function measure(label: string, ran: Ran, more: Record<string, number>): void {
  const requests = ran.sent.flat()
  console.log(`MEASURE ${JSON.stringify({ label, requests: requests.length, modelToolCalls: ran.modelCalls, inCellToolCalls: ran.cellCalls, requestBytes: requests.reduce((sum, request) => sum + request.bytes, 0), perRequestBytes: requests.map(request => request.bytes), ...more })}`)
}

const rows = (name: string, lines = 40): string => `${Array.from({ length: lines }, (_, i) => `export const ${name}${i + 1} = ${i + 1} // row ${i + 1} of ${name}`).join('\n')}\n`
const moduleText = (name: string): string => `${["import { oldTotal } from './shared'", '', ...Array.from({ length: 120 }, (_, i) => (i % 17 === 5 ? `export const ${name}Sum${i} = oldTotal([${i}, ${i + 1}])` : `export const ${name}Value${i} = ${i} // filler line ${i} of module ${name} with some ordinary words in it`))].join('\n')}\n`
const modules = Array.from({ length: 24 }, (_, i) => `mod${String(i + 1).padStart(2, '0')}`)
const SHARED = 'export function oldTotal(xs: number[]): number {\n  let sum = 0\n  for (const x of xs) sum += x\n  return sum\n}\n'
const tree = { 'src/shared.ts': SHARED, ...Object.fromEntries(modules.map(name => [`src/${name}.ts`, moduleText(name)])) }
const RENAME = `node -e ${JSON.stringify("const fs = require('node:fs'); for (const f of fs.readdirSync('src')) fs.writeFileSync('src/' + f, fs.readFileSync('src/' + f, 'utf8').replaceAll('oldTotal', 'total'))")}`
const readAll = cell("const listed = await tool.Glob({ pattern: 'src/*.ts' }); globalThis.texts = {}; for (const p of listed.split('\\n').filter(l => l.endsWith('.ts'))) texts[p] = await read_file(p); console.log(Object.keys(texts).length + ' files, ' + Object.values(texts).reduce((n, t) => n + t.split('oldTotal').length - 1, 0) + ' uses')")

console.log('what only a cell read is not sent to the model')
{
  const ran = await session(tree, () => [
    { say: 'Count the uses of oldTotal under src.', calls: [readAll] },
    { say: 'Rename oldTotal to total in every file under src.', calls: [cell(`const ran = await tool.Bash({ command: ${JSON.stringify(RENAME)}, description: 'Rename in place' }); console.log('command exit ' + ran.code)`)] },
    { say: 'Count what is left of the old name.', calls: [cell("console.log(await tool.Grep({ pattern: 'oldTotal', path: 'src', output_mode: 'count' }))")] },
  ])
  const renamed = modules.every(name => !readFileSync(join(ran.cwd, 'src', `${name}.ts`), 'utf8').includes('oldTotal'))
  const before = ran.sent[1]![0]!.bytes
  const after = ran.sent[1]![1]!.bytes
  check('the scene: a cell reads 25 files and prints one line, and a second cell renames a word in all of them with one shell command', ran.said[0]![0]!.startsWith('25 files, 193 uses') && ran.said[1]![0]!.startsWith('command exit 0') && renamed, `${ran.said[0]![0]!.slice(0, 120)} | ${ran.said[1]![0]!.slice(0, 120)} | renamed ${renamed}`)
  check('the result of that second cell carries no diff of a file the model was never shown', count(ran.said[1]![0]!, NOTE) === 0, `${count(ran.said[1]![0]!, NOTE)} notes in a result of ${Buffer.byteLength(ran.said[1]![0]!)} bytes`)
  check('the request that carries that result is under 2,000 bytes larger than the one before it', after - before < 2_000, `${before} bytes, then ${after}`)
  check('no later request carries such a diff either', count(ran.sent.at(-1)!.at(-1)!.text, NOTE) === 0, `${count(ran.sent.at(-1)!.at(-1)!.text, NOTE)} notes in the last request`)
  const requests = ran.sent.flat()
  const moved = requests.findIndex((request, at) => at > 0 && unmarked(request.messages.slice(0, requests[at - 1]!.messages.length)) !== unmarked(requests[at - 1]!.messages))
  check('every request repeats the messages of the request before it, byte for byte', moved === -1, `request ${moved + 1} of ${requests.length} changed a message the request before it had sent`)
  const prompts = ['Count the uses of oldTotal under src.', 'Rename oldTotal to total in every file under src.', 'Count what is left of the old name.']
  check('each prompt reaches the model as it was typed', prompts.every(prompt => requests.at(-1)!.messages.some(message => typed(message).includes(prompt))), JSON.stringify(requests.at(-1)!.messages.flatMap(message => typed(message).filter(text => !text.startsWith('<system-reminder>')))).slice(0, 500))
  measure('25 files read by a cell, then changed by one shell command', ran, { resultBytesAfterTheChange: Buffer.byteLength(ran.said[1]![0]!), requestBytesAfterTheChange: after })
}

{
  const long = `LONG_ANSWER\n${Array.from({ length: 1024 }, (_, index) => createHash('sha256').update(String(index)).digest('hex')).join('\n')}`
  const ran = await session(tree, () => [
    { say: 'Show the shared module.', calls: [read('src/shared.ts')] },
    { say: 'Count the uses of oldTotal under src.', calls: [readAll], closing: { kind: 'text', text: long, usage: { input_tokens: 35_000, output_tokens: 24_000 } } },
    { say: '/compact', replies: [{ kind: 'text', text: 'Where Work Stands: a cell counted the uses of oldTotal under src. Nothing is open.', usage: { input_tokens: 59_000, output_tokens: 40 } }] },
    { say: 'Say how many uses there were.' },
  ], { MERCURY_COMPACT_KEEP_TAIL: '0' })
  const first = ran.sent[3]?.[0] ?? { bytes: 0, text: '' }
  const restored = modules.filter(name => first.text.includes(`${name}Value7 = 7`))
  const named = modules.filter(name => first.text.includes(`${name}.ts`))
  const landed = Math.round(Number(/context \S+ → ([\d.]+)k tokens/.exec(first.text)?.[1] ?? 0) * 1000)
  check('the scene: the model reads one file, a cell reads it and 24 more, and the conversation is compacted', ran.said[0]![0]!.includes('export function oldTotal') && ran.said[1]![0]!.startsWith('25 files, 193 uses') && ran.sent[2]!.length === 1 && first.text.includes('Where Work Stands'), `${ran.said[1]![0]!.slice(0, 80)} | ${ran.sent[2]!.length} request(s) for the fold | ${first.text.slice(0, 200)}`)
  check('the first request after the fold restores no file that only the cell read', restored.length === 0, `${restored.length} restored: ${restored.join(', ')}`)
  check('…and names none of them', named.length === 0, `${named.length} named: ${named.join(', ')}`)
  check('…and restores the file the model read itself, which the cell read too', first.text.includes('let sum = 0') && first.text.includes('for (const x of xs) sum += x'), first.text.slice(0, 400))
  measure('25 files read by a cell, then a fold', ran, { firstRequestBytesAfterTheFold: first.bytes, cellOnlyFilesRestored: restored.length, tokensAfterTheFoldByItsOwnCount: landed })
}

console.log('\nwhat the model was shown is still told, and a change behind a cell\'s read is still caught')
{
  const crlf = rows('crlf').replaceAll('\n', '\r\n')
  const marked = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(rows('mark'))])
  const guide = (word: string): string => `# Guide of this folder\n\n${word}: every export of this folder is a constant.\n`
  const files = { ...Object.fromEntries(['seen', 'part', 'again', 'held', 'edit', 'at'].map(name => [`m/${name}.ts`, rows(name)])), 'm/crlf.ts': crlf, 'm/mark.ts': marked, 'plain/MERCURY.md': guide('GUIDE-WORD-1187'), 'plain/a.ts': rows('plain'), 'pkg/MERCURY.md': guide('GUIDE-WORD-7431'), 'pkg/a.ts': rows('pkg') }
  const changed = (cwd: string, name: string, lines: number[]) => async (): Promise<void> => {
    await wait(20)
    const path = join(cwd, 'm', `${name}.ts`)
    writeFileSync(path, readFileSync(path, 'utf8').split('\n').map((line, i) => (lines.includes(i + 1) ? `export const ${name}${i + 1} = ${(i + 1) * 100} // changed outside` : line)).join('\n'))
  }
  const rewrite = (name: string): string => `await write_file('m/${name}.ts', held.replace('${name}1 = 1 ', '${name}1 = 100 '))`
  const attempt = (name: string): Call => cell(`try { ${rewrite(name)}; console.log('WRITE LANDED') } catch (error) { console.log('WRITE REFUSED ' + String(error).slice(0, 240)) }`)
  const exact: Call = { name: 'Edit', input: { file_path: 'm/edit.ts', old_string: 'edit1 = 1 ', new_string: 'edit1 = 100 ' } }
  const ran = await session(files, cwd => [
    { say: 'Show m/seen.ts.', calls: [read('m/seen.ts')] },
    { say: 'Have a cell read m/seen.ts.', calls: [cell("await read_file('m/seen.ts'); console.log('cell read seen')")] },
    { say: 'Go on after m/seen.ts changed.', before: changed(cwd, 'seen', [2]), calls: [cell("console.log('after seen')")] },
    { say: 'Show lines 3 to 6 of m/part.ts.', calls: [read('m/part.ts', { offset: 3, limit: 4 })] },
    { say: 'Have a cell read m/part.ts.', calls: [cell("await read_file('m/part.ts'); console.log('cell read part')")] },
    { say: 'Go on after m/part.ts changed.', before: changed(cwd, 'part', [5, 30]), calls: [cell("console.log('after part')")] },
    { say: 'Show m/again.ts.', calls: [read('m/again.ts')] },
    { say: 'Have a cell read five lines of m/again.ts.', calls: [cell("await tool.Read({ file_path: 'm/again.ts', offset: 1, limit: 5 }); console.log('cell read five lines')")] },
    { say: 'Show m/again.ts once more.', calls: [read('m/again.ts')] },
    { say: 'Show m/again.ts after it changed.', before: changed(cwd, 'again', [2]), calls: [read('m/again.ts')] },
    { say: 'Have a cell keep the text of m/held.ts.', calls: [cell("globalThis.held = await read_file('m/held.ts'); console.log('kept ' + held.length)")] },
    { say: 'Write m/held.ts from the kept text.', before: changed(cwd, 'held', [7]), calls: [attempt('held')] },
    { say: 'Read m/held.ts again and write it.', calls: [cell(`globalThis.held = await read_file('m/held.ts'); ${rewrite('held')}; console.log('WRITE LANDED')`)] },
    { say: 'Have a cell read m/edit.ts.', calls: [cell("await read_file('m/edit.ts'); console.log('cell read edit')")] },
    { say: 'Edit m/edit.ts after it changed.', before: changed(cwd, 'edit', [9]), calls: [exact] },
    { say: 'Have a cell read m/edit.ts again.', calls: [cell("await read_file('m/edit.ts'); console.log('cell read edit again')")] },
    { say: 'Edit m/edit.ts now.', calls: [exact] },
    { say: 'Rewrite m/crlf.ts in a cell.', calls: [cell(`globalThis.held = await read_file('m/crlf.ts'); ${rewrite('crlf')}; console.log('WRITE LANDED')`)] },
    { say: 'Rewrite m/mark.ts in a cell.', calls: [cell(`globalThis.held = await read_file('m/mark.ts'); ${rewrite('mark')}; console.log('WRITE LANDED')`)] },
    { say: 'Have a cell read m/at.ts.', calls: [cell("await read_file('m/at.ts'); console.log('cell read at')")] },
    { say: 'Say what @m/at.ts exports.' },
    { say: 'Show plain/a.ts.', calls: [read('plain/a.ts')] },
    { say: 'Have a cell read the guide of pkg.', calls: [cell("await read_file('pkg/MERCURY.md'); console.log('cell read guide')")] },
    { say: 'Show pkg/a.ts.', calls: [read('pkg/a.ts')] },
  ])
  const disk = (name: string): string => readFileSync(join(ran.cwd, 'm', `${name}.ts`), 'utf8')
  const last = (round: number): string => ran.sent[round]!.at(-1)!.text
  check('the model reads a file, a cell reads the same file, and the file changes outside: the model is shown the change', count(last(2), NOTE) === 1 && last(2).includes('seen2 = 200 // changed outside'), `${count(last(2), NOTE)} notes; ${last(2).slice(-600)}`)
  check('the model reads lines 3 to 6 of a file, a cell reads all of it, and lines 5 and 30 change outside: the model is shown the change of line 5', last(5).includes('part5 = 500 // changed outside'), last(5).slice(-600))
  check('…and not the change of line 30, which it was never shown', !last(5).includes('part30 = 3000'), last(5).slice(-900))
  check('the model reads a file, a cell reads five lines of it, and the model reads the file again: it is told the file is unchanged', ran.said[8]![0]!.startsWith(STUB), ran.said[8]![0]!.slice(0, 300))
  const anchor = (words: string): string => /\(anchor: (fa:[0-9a-f]+)\)/.exec(words)?.[1] ?? ''
  check('…with the anchor its first read of the file returned', anchor(ran.said[8]![0]!) !== '' && anchor(ran.said[8]![0]!) === anchor(ran.said[6]![0]!), `${anchor(ran.said[6]![0]!)} then ${anchor(ran.said[8]![0]!)}`)
  check('…and once the file has changed outside, the model\'s next read returns the file', ran.said[9]![0]!.includes('again2 = 200 // changed outside') && !ran.said[9]![0]!.includes(STUB), ran.said[9]![0]!.slice(0, 300))
  check('a cell reads a file and keeps the text, the file changes outside, and the cell writes it from the kept text: the write is refused', ran.said[11]![0]!.startsWith('WRITE REFUSED') && count(last(11), NOTE) === count(last(10), NOTE), `${ran.said[11]![0]!.slice(0, 300)}; notes ${count(last(10), NOTE)} then ${count(last(11), NOTE)}`)
  check('…and after the cell reads the file again its write lands, on top of the outside change', ran.said[12]![0]!.startsWith('WRITE LANDED') && disk('held').includes('held7 = 700 // changed outside') && disk('held').includes('held1 = 100 '), `${ran.said[12]![0]!.slice(0, 200)} | ${disk('held').split('\n').filter((_, i) => i === 0 || i === 6).join(' | ')}`)
  check('an exact edit of a file that changed outside after a cell read it is refused in the words of a stale read', ran.said[14]![0]!.includes(STALE) && !ran.said[14]![0]!.includes('updated successfully'), ran.said[14]![0]!.slice(0, 300))
  check('…and lands once a cell has read the file again', ran.said[16]![0]!.includes('updated successfully') && disk('edit').includes('edit1 = 100 ') && disk('edit').includes('edit9 = 900 // changed outside'), ran.said[16]![0]!.slice(0, 300))
  check('a cell reads a CRLF file with read_file and writes it back changed: the write lands and every line still ends in CRLF', ran.said[17]![0]!.startsWith('WRITE LANDED') && disk('crlf').includes('crlf1 = 100 ') && count(disk('crlf'), '\r\n') === 40 && count(disk('crlf'), '\n') === 40, `${ran.said[17]![0]!.slice(0, 300)} | ${count(disk('crlf'), '\r\n')} CRLF of ${count(disk('crlf'), '\n')} line ends`)
  const markBytes = readFileSync(join(ran.cwd, 'm', 'mark.ts'))
  check('the same with a file that opens with a byte order mark: the write lands and the mark stays, once', ran.said[18]![0]!.startsWith('WRITE LANDED') && markBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) && markBytes[3] !== 0xef && markBytes.toString('utf8').includes('mark1 = 100 '), `${ran.said[18]![0]!.slice(0, 300)} | first bytes ${markBytes.subarray(0, 6).toString('hex')}`)
  check('a cell reads a file and the user then names it with @: the request carries the file', ran.sent[20]![0]!.text.includes('at17 = 17 // row 17 of at'), ran.sent[20]![0]!.text.slice(-500))
  check('the scene: the model reads a file in a folder that has a guide, and the guide reaches it', last(21).includes('GUIDE-WORD-1187'), last(21).slice(-500))
  check('a cell reads the guide of another folder and the model then reads a file there: that guide reaches the model too', last(23).includes('GUIDE-WORD-7431'), last(23).slice(-500))
  measure('24 rounds of reads by the model and by cells', ran, { resultBytesOfTheSecondWholeRead: Buffer.byteLength(ran.said[8]![0]!) })
}

console.log(`cell reads stay with the cell: ${failures} failed`)
process.exit(failures ? 1 : 0)
