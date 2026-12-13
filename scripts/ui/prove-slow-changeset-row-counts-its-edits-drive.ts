#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts } from '../lib/toolVerdicts.ts'
import { DIST, grabScreens, runArtifactArena, sendStamp } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('changeset-row-counts-its-edits-drive')

const distAt = process.argv.indexOf('--dist')
const dist = distAt === -1 ? DIST : resolve(process.argv[distAt + 1] ?? '')
process.env.MERCURY_PROOF_DIST = dist

const FIX = 'renderToolUseMessage in src/screen/tool-views/changeSet.tsx counts what the members of the call carry: hunks, edits, creations, moves and deletions, each named for what it is'
const FILES: Record<string, string> = {
  'a.txt': 'alpha one\nalpha two\nalpha three\n',
  'b.txt': 'beta one\nbeta two\nbeta three\n',
  'c.txt': 'gamma one\ngamma two\n',
}
const EDITS: Record<string, Array<[string, string]>> = {
  'a.txt': [['alpha one', 'ALPHA ONE'], ['alpha two', 'ALPHA TWO'], ['alpha three', 'ALPHA THREE']],
  'b.txt': [['beta one', 'BETA ONE'], ['beta two', 'BETA TWO'], ['beta three', 'BETA THREE']],
  'c.txt': [['gamma one', 'GAMMA ONE'], ['gamma two', 'GAMMA TWO']],
}
const CAPTURE_DIR = process.env.MERCURY_CHANGESET_ROW_CAPTURE_DIR ?? null
if (CAPTURE_DIR) mkdirSync(CAPTURE_DIR, { recursive: true })

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${FIX}`}`)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'changeset-row-')))
let anchors: Record<string, string>
try {
  for (const [name, body] of Object.entries(FILES)) writeFileSync(join(scratch, name), body)
  const [reads] = await toolVerdicts([{ calls: Object.keys(FILES).map(name => ({ name: 'Read', input: { file_path: join(scratch, name) } })) }], { cwd: scratch })
  anchors = Object.fromEntries(Object.keys(FILES).map((name, i) => [name, /\(anchor: (fa:[^)\s]+)\)/.exec(reads![i]!.said)?.[1] ?? '']))
} finally {
  removeScratch(scratch)
}
check('the three files are read and each answer carries its anchor', Object.values(anchors).every(anchor => anchor.startsWith('fa:')), JSON.stringify(anchors))

const run = await runArtifactArena({
  distPath: dist,
  cols: 120,
  rows: 50,
  seedCwd: FILES,
  turns: cwd => [
    { kind: 'tool_use', name: 'ToolSearch', input: { query: 'select:ChangeSet' } },
    ...Object.keys(FILES).map(name => ({ kind: 'tool_use' as const, name: 'Read', input: { file_path: join(cwd, name) } })),
    {
      kind: 'tool_use',
      name: 'ChangeSet',
      input: { op: 'apply', changes: [{ op: 'create', file_path: join(cwd, 'lib', 'added.txt'), content: 'hello\n' }, ...Object.keys(FILES).map(name => ({ file_path: join(cwd, name), expected_anchor: anchors[name], edits: EDITS[name]!.map(([from, to]) => ({ old_string: from, new_string: to })) }))] },
    },
    { kind: 'text', text: 'The change set is in.' },
  ],
  sends: ['after:Type a prompt:300:apply the change set', 'after:apply the change set:400:\\r', 'after:Do you want to:1200:\\r', { awaitText: ['The change set is in.', 'ready'], text: '' }],
  anchor: { needle: 'Do you want to', atMs: 9000 },
  seconds: 26,
  endOnWalk: true,
  keep: true,
})
try {
  const [last] = grabScreens(run, 120, 50, [-1])
  const rows = last!.rows.map(row => row.replace(/\s+$/, ''))
  if (CAPTURE_DIR) writeFileSync(join(CAPTURE_DIR, 'after-apply.txt'), `${rows.join('\n')}\n`)
  const row = rows.find(line => line.includes('ChangeSet') && line.includes('apply')) ?? ''
  const added = join(run.paths.cwd, 'lib', 'added.txt')
  const applied = existsSync(added) && readFileSync(added).equals(Buffer.from('hello\n')) && Object.keys(FILES).every(name => readFileSync(join(run.paths.cwd, name), 'utf8') === EDITS[name]!.reduce((body, [from, to]) => body.replace(from, to), FILES[name]!))
  check('the change set of eight edits and one creation is approved and written', applied && rows.some(line => line.includes('The change set is in.')), rows.slice(-30).join('\n'))
  const unspaced = (text: string): string => text.replace(/\s+/g, '')
  const diffAt = rows.findIndex(line => line.includes('changeset applied'))
  const beforeDiff = rows.slice(0, Math.max(diffAt, 0)).map(line => unspaced(line.split('│')[1] ?? line)).join('')
  check('the new file has its full path and byte count above the diff', diffAt > 0 && beforeDiff.includes(unspaced(`${join(run.paths.cwd, 'lib', 'added.txt')} (create, 6 bytes)`)), rows.slice(0, 36).join('\n'))
  check('the row of the call names 4 files, 8 edits and a creation, and no count of hunks the call did not carry', row.includes('4 files') && row.includes('1 creation') && row.includes('8 edits') && !row.includes('0 hunks'), row === '' ? rows.slice(-30).join('\n') : row)
} finally {
  run.cleanup()
}

const CELL_FIX = 'renderEvalResultMessage in src/screen/tool-views/eval.tsx lists the calls the result keeps under bridgeTools.made, one line each, only when the row is opened'
const OPEN_ROW = '\x0f'
const cell = await runArtifactArena({
  distPath: dist,
  cols: 120,
  rows: 50,
  seedCwd: { 'one.txt': 'old one\n', 'two.txt': 'old two\n' },
  seedHome: configDir => writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Eval', 'Edit'] } })),
  turns: cwd => [
    { kind: 'tool_use', name: 'Eval', input: { language: 'js', title: 'two edits', code: `{ for (const name of ['one.txt', 'two.txt']) { const file_path = ${JSON.stringify(cwd)} + '/' + name; await read_file(file_path); await tool.Edit({ file_path, old_string: 'old', new_string: 'new' }) } console.log('EDITED-BOTH') }` } },
    { kind: 'text', text: 'The cell is done.' },
  ],
  sends: ['after:Type a prompt:300:run the cell', 'after:run the cell:400:\\r', 'after:The cell is done.:1200:\\x0f', { awaitText: 'detailed transcript', text: '' }],
  anchor: null,
  seconds: 22,
  endOnWalk: true,
  keep: true,
})
try {
  const opened = cell.sendLog.find(send => Buffer.from(send.b64, 'base64').toString() === OPEN_ROW)
  const [folded, open] = opened === undefined ? [] : grabScreens(cell, 120, 50, [sendStamp(cell, opened) - 150, -1])
  const lines = (screen: typeof folded): string[] => (screen?.rows ?? []).map(row => row.replace(/\s+$/, ''))
  if (CAPTURE_DIR) writeFileSync(join(CAPTURE_DIR, 'cell-row.txt'), `${lines(folded).join('\n')}\n\n${lines(open).join('\n')}\n`)
  const calls = lines(open).map(line => /(Read|Edit) (one|two)\.txt · \d+m?s/.exec(line)?.[0].replace(/ · .*$/, '')).filter(Boolean)
  check('a cell that made two edits shows its own print on its row and none of its calls until the row is opened', lines(folded).some(line => line.includes('EDITED-BOTH')) && !lines(folded).some(line => /(Read|Edit) (one|two)\.txt ·/.test(line)), `${lines(folded).slice(0, 30).join('\n')} — ${CELL_FIX}`)
  check('opened with the key that opens any folded row, it lists the four calls the cell made, one line each, in their order', calls.join(', ') === 'Read one.txt, Edit one.txt, Read two.txt, Edit two.txt', `${lines(open).slice(0, 30).join('\n')} — ${CELL_FIX}`)
} finally {
  cell.cleanup()
}
console.log(`the ChangeSet row counts its edits: ${failures} failed`)
process.exit(failures ? 1 : 0)
