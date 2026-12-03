#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { createReadStream, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const argv = process.argv.slice(2)
const option = (name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`)
  return at >= 0 ? argv[at + 1] : undefined
}
const bank = option('bank')
const readme = option('readme')
const piecesFile = option('pieces')
if (bank === undefined || (readme === undefined && piecesFile === undefined) || argv.includes('--help')) {
  console.log('usage: bun scripts/copyedit/live-copyedit-readme.ts --bank <Bank folder> (--readme <README.md> | --pieces <json with an "input" list> [--only 1,2,3]) [--voice <voice file>] [--engine humanizer-q8-0] [--out <json>]')
  console.log('It hashes the engine file in the Bank once, read in place and never written, then sends every piece through the product\'s own Copyedit road on a llama-server it starts on a free loopback port and stops at the end.')
  process.exit(2)
}
delete process.env.MERCURY_HOME
process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'live-copyedit-readme-'))
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'

const { COPYEDIT_ROWS } = await import('../../src/tools/copyedit/engines/table.ts')
const { localCopyeditEngine } = await import('../../src/tools/copyedit/engines/local/host.ts')
const { copyeditChecks, copyeditFaults } = await import('../../src/tools/copyedit/check.ts')
const { readCopyeditVoice } = await import('../../src/tools/copyedit/voice.ts')
const { readBankRegistry, writeBankRegistry } = await import('../../src/models/hosting/bank.ts')
const { parseBankSums } = await import('../../src/models/hosting/boxBank.ts')
const { listRecords } = await import('../../src/tools/engines/project-services/serviceManager.ts')

function readmePieces(path: string): string[] {
  const pieces: string[] = []
  let paragraph: string[] = []
  let fence = false
  let table: string[] | undefined
  const flush = (): void => {
    if (paragraph.length > 0) pieces.push(paragraph.join(' ').trim())
    paragraph = []
  }
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    const line = raw.trim()
    if (line.startsWith('```')) {
      flush()
      fence = !fence
      continue
    }
    if (fence) continue
    if (line.startsWith('|')) {
      flush()
      const cells = line.split('|').slice(1, -1).map(cell => cell.trim())
      if (table === undefined) table = cells
      else if (table[1] === 'What it does' && !/^-+$/.test(cells[1] ?? '')) pieces.push(cells[1]!)
      continue
    }
    table = undefined
    if (line === '' || line.startsWith('#') || line.startsWith('![') || line.startsWith('<')) {
      flush()
      continue
    }
    if (line.startsWith('- ')) {
      flush()
      pieces.push(line.slice(2).trim())
      continue
    }
    paragraph.push(line)
  }
  flush()
  return pieces
}

const all = readme !== undefined ? readmePieces(readme) : (JSON.parse(readFileSync(piecesFile!, 'utf8')) as { input: string[] }).input
const only = option('only')?.split(',').map(Number) ?? all.map((_, at) => at + 1)
const row = COPYEDIT_ROWS.find(candidate => candidate.id === (option('engine') ?? 'humanizer-q8-0'))
if (row === undefined) throw new Error(`no engine ${option('engine')}: ${COPYEDIT_ROWS.map(candidate => candidate.id).join(', ')}`)
const voice = option('voice') === undefined ? undefined : readCopyeditVoice(option('voice')!)
if (voice !== undefined && 'error' in voice) throw new Error(voice.error)
const examples = voice?.pairs.flatMap(pair => [pair.bland, pair.words])

const folder = join(bank, row.repo.replaceAll('/', '--'))
const file = join(folder, row.file)
const sumsText = readFileSync(join(folder, 'SHA256SUMS'), 'utf8')
if (parseBankSums(sumsText).get(row.file) !== row.sha256) throw new Error(`${join(folder, 'SHA256SUMS')} does not hold the pinned digest of ${row.file}`)
console.log(`hashing ${file} (read in place) …`)
const hash = createHash('sha256')
for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
if (hash.digest('hex') !== row.sha256) throw new Error(`${file} is not the file ${row.label} pins`)
const registry = readBankRegistry()
writeBankRegistry({ ...registry, models: { ...registry.models, [`${row.repo}\n${row.file}`]: { path: folder, bytes: statSync(file).size, verifiedAt: new Date().toISOString(), sha256: createHash('sha256').update(sumsText).digest('hex') } } })

const cwd = mkdtempSync(join(tmpdir(), 'live-copyedit-cwd-'))
const engine = localCopyeditEngine(row, { bank, cwd })
const stop = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  stop.abort()
  void engine.close().finally(() => process.exit(130))
})
const triesSoFar = (): number => {
  const record = listRecords(cwd).find(candidate => candidate.spec.name.startsWith('copyedit-'))
  try {
    return record === undefined ? 0 : readFileSync(record.logFile, 'utf8').split('\n').filter(line => /\|\s+eval time =/.test(line) && !/prompt eval time/.test(line)).length
  } catch {
    return 0
  }
}
const smallStarts = (draft: string, text: string): number => (copyeditFaults(draft, text).includes('small start') ? 1 : 0)
type Row = { piece: number; draft: string; text: string; asWritten?: string; refused?: string; tries: number; seconds: number; items: number; smallStart: number; faults: string[] }
const rows: Row[] = []
for (const piece of only) {
  const draft = all[piece - 1]!.trim()
  const before = triesSoFar()
  const at = Date.now()
  const reply = await engine.rewrite({ text: draft, signal: stop.signal, ...(voice !== undefined ? { voice: voice.pairs } : {}) })
  const seconds = (Date.now() - at) / 1000
  const text = reply.ok ? reply.text : draft
  const result: Row = { piece, draft, text, tries: triesSoFar() - before, seconds, items: copyeditChecks(draft, text).length, smallStart: smallStarts(draft, text), faults: copyeditFaults(draft, text, examples !== undefined ? { examples } : {}) }
  if (reply.ok && reply.asWritten !== undefined) result.asWritten = reply.asWritten
  if (!reply.ok) result.refused = reply.sentence
  rows.push(result)
  console.log(`[${String(piece).padStart(2)}] ${result.refused !== undefined ? 'REFUSED' : result.asWritten !== undefined ? 'as written' : 'rewritten'} · tries ${result.tries} · ${seconds.toFixed(1)} s · check items ${result.items}${result.asWritten ?? result.refused ? ` · ${result.asWritten ?? result.refused}` : ''}`)
  console.log(`     ${text.replace(/\s+/g, ' ').slice(0, 300)}`)
}
await engine.close()
const rewritten = rows.filter(entry => entry.asWritten === undefined && entry.refused === undefined)
const seconds = rows.reduce((sum, entry) => sum + entry.seconds, 0)
console.log(`\n${rows.length} pieces · rewritten and clean on every check ${rewritten.filter(entry => entry.faults.length === 0).length} · returned as written ${rows.filter(entry => entry.asWritten !== undefined).length} · refused ${rows.filter(entry => entry.refused !== undefined).length}`)
console.log(`check items ${rows.reduce((sum, entry) => sum + entry.items, 0)} · pieces with a sentence starting in lower case ${rows.reduce((sum, entry) => sum + entry.smallStart, 0)} · tries ${rows.reduce((sum, entry) => sum + entry.tries, 0)} (${(rows.reduce((sum, entry) => sum + entry.tries, 0) / rows.length).toFixed(2)} a piece) · ${seconds.toFixed(0)} s (${(seconds / rows.length).toFixed(1)} s a piece)`)
if (option('out') !== undefined) writeFileSync(option('out')!, JSON.stringify(rows, null, 1))
process.exit(0)
