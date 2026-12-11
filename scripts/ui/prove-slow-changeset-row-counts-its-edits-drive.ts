#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts } from '../lib/toolVerdicts.ts'
import { DIST, grabScreens, runArtifactArena } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('changeset-row-counts-its-edits-drive')

const distAt = process.argv.indexOf('--dist')
const dist = distAt === -1 ? DIST : resolve(process.argv[distAt + 1] ?? '')
process.env.MERCURY_PROOF_DIST = dist

const FIX = 'renderToolUseMessage in src/screen/tool-views/changeSet.tsx counts what the members of the call carry: hunks, edits, moves and deletions, each named for what it is'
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
      input: { op: 'apply', changes: Object.keys(FILES).map(name => ({ file_path: join(cwd, name), expected_anchor: anchors[name], edits: EDITS[name]!.map(([from, to]) => ({ old_string: from, new_string: to })) })) },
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
  const applied = Object.keys(FILES).every(name => readFileSync(join(run.paths.cwd, name), 'utf8') === EDITS[name]!.reduce((body, [from, to]) => body.replace(from, to), FILES[name]!))
  check('the change set of eight edits is approved and written', applied && rows.some(line => line.includes('The change set is in.')), rows.slice(-30).join('\n'))
  check('the row of the call names 3 files and 8 edits, and no count of hunks the call did not carry', row.includes('3 files') && row.includes('8 edits') && !row.includes('0 hunks'), row === '' ? rows.slice(-30).join('\n') : row)
} finally {
  run.cleanup()
}
console.log(`the ChangeSet row counts its edits: ${failures} failed`)
process.exit(failures ? 1 : 0)
