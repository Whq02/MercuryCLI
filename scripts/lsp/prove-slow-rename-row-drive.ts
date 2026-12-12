#!/usr/bin/env bun
import { mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { handoffTurn, startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { driveKept, flat, place, type Kept } from '../lib/windowDrive.ts'

const ROOT = resolve(import.meta.dir, '../..')
const PATH_KEY = Object.keys(process.env).find(key => key.toLowerCase() === 'path') ?? 'PATH'
const WITH_NODE = { [PATH_KEY]: `${dirname(nodeBinPath())}${delimiter}${process.env[PATH_KEY] ?? ''}` }
const ASKED = 'rename budget to allowance everywhere'
const CLOSING = 'RENAME-READ: the rename is done.'
const ROW = 'rename budget → allowance'
const LONG = 'quarterlyMarketingBudgetAllowanceCap'
const LONG_ROW = `rename ${LONG.slice(0, 30)} → cap`
const HINT = 'runLspOperation in src/tools/lsp/call.ts records the whole name at the position as oldName before the rename is applied, AssistantToolUseMessage in src/screen/messages/AssistantToolUseMessage.tsx hands the settled result to the call row, and renderToolUseMessage in src/screen/tool-views/lsp.tsx draws that name cut to 30 characters'
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'rename-row-')))

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const rowOf = (frame: string): string => frame.split('\n').filter(line => line.includes('LspRename')).map(line => line.replace(/[│─╭╮╰╯]/g, '').trim()).join(' / ') || `no LspRename row on the frame: ${frame.split('\n').filter(line => line.replace(/[│─╭╮╰╯\s]/g, '') !== '').slice(-8).join(' / ')}`

try {
  const at = place(SCRATCH, 'rename')
  const lib = join(at.work, 'lib.ts')
  const long = join(at.work, 'long.ts')
  writeFileSync(join(at.work, 'package.json'), JSON.stringify({ name: 'rename-row-fixture', private: true }))
  writeFileSync(join(at.work, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ['*.ts'] }))
  writeFileSync(lib, 'export const budget = 42\n')
  writeFileSync(join(at.work, 'main.ts'), 'import { budget } from "./lib"\nexport const total = budget\n')
  writeFileSync(long, `export const ${LONG} = 7\n`)
  symlinkSync(join(ROOT, 'node_modules'), join(at.work, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  const turns: ScriptedTurn[] = [
    { kind: 'tool_use', name: 'ToolSearch', input: { query: 'select:LspRename' } },
    { kind: 'tool_use', name: 'Read', input: { file_path: lib } },
    { kind: 'tool_use', name: 'Read', input: { file_path: join(at.work, 'main.ts') } },
    { kind: 'tool_use', name: 'Read', input: { file_path: long } },
    { kind: 'tool_use', name: 'LspRename', input: { filePath: long, line: 1, character: 14, newName: 'cap', apply: true } },
    { kind: 'tool_use', name: 'LspRename', input: { filePath: lib, line: 1, character: 14, newName: 'allowance', apply: true } },
    { kind: 'text', text: CLOSING },
    handoffTurn(),
  ]
  const api = await startFixtureApi(turns)
  let drove: Kept
  try {
    drove = await driveKept(at, 'rename', [
      { awaitText: 'New Session', requireAwait: true, awaitSettleTicks: 4, data: '\r' },
      { awaitText: 'Type a prompt', requireAwait: true, awaitSettleTicks: 5, data: ASKED },
      { afterPrevTicks: 3, data: '\r' },
      { awaitText: 'Do you want to proceed', awaitPattern: LONG_ROW, requireAwait: true, awaitSettleTicks: 6, data: '\r', mark: 'long' },
      { awaitText: 'Do you want to proceed', awaitPattern: ROW, requireAwait: true, awaitSettleTicks: 6, data: '\r', mark: 'card' },
      { awaitText: CLOSING, requireAwait: true, awaitSettleTicks: 6, data: '/exit', mark: 'applied' },
      { afterPrevTicks: 5, data: '\r' },
    ], { env: { ...WITH_NODE, ANTHROPIC_BASE_URL: api.url }, total: 600, budgetMs: 180_000 })
  } finally {
    await api.close()
  }
  const applied = flat(drove.frame('applied'))
  check('the card for the rename names the symbol it changes', flat(drove.frame('card')).includes(ROW), rowOf(drove.frame('card') || drove.frame()))
  check('the rename was applied: lib.ts declares allowance', readFileSync(lib, 'utf8') === 'export const allowance = 42\n', `${readFileSync(lib, 'utf8')} · ${rowOf(drove.frame())}`)
  check('after the rename is applied, its row still names the symbol it was asked to change', applied.includes(ROW) && !applied.includes('rename allowance → allowance'), `the row reads: ${rowOf(drove.frame('applied') || drove.frame())} · ${HINT}`)
  const records = readdirSync(at.home, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.jsonl')).map(name => readFileSync(join(at.home, name), 'utf8')).join('\n')
  const held: string[] = records.match(/"oldName":"[^"]*"/g) ?? []
  check('a name longer than 30 characters is held whole in the result, and its row shows it cut to 30', readFileSync(long, 'utf8') === 'export const cap = 7\n' && drove.seen(LONG_ROW) && !drove.seen(`rename ${LONG}`) && held.includes(`"oldName":"${LONG}"`), `long.ts: ${readFileSync(long, 'utf8').trim()} · the row reads: ${rowOf(drove.frame('long') || drove.frame())} · the results hold ${held.join(', ') || 'no oldName'} · ${HINT}`)
} finally {
  removeScratch(SCRATCH)
}

console.log(`prove-slow-rename-row-drive: ${checks - failures}/${checks} passed`)
process.exit(failures === 0 ? 0 : 1)
