#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall, type ToolVerdict } from '../lib/toolVerdicts.ts'

const SENSITIVE = 'which is a sensitive file.'
const STEERS = 'this file steers every later session'
const FIX = 'change isMercuryConfigSegment or checkPathSafetyForAutoEdit in src/permissions/rules/filesystem.ts (which .mercury/ paths count as sensitive), or the write ladder in src/permissions/rules/decision/engine.ts'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'mercury-notes-write-')))
const project = join(scratch, 'project')
const home = join(scratch, 'home')
const config = join(home, '.mercury')
mkdirSync(project, { recursive: true })
seedFirstRun(config, [project])

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${FIX}`}`)
}

const notes = ['.mercury/SESSION_STATE.md', '.mercury/ROADMAP_AND_LANES.md', '.mercury/HANDOFF.md', '.mercury/notes/checkpoint-3.md', '.mercury/apollo/spec.md', '.mercury/worktrees/lane/notes.md', 'nested/.mercury/plan.md', '.mercury/settings.md', '.mercury/keeper-notes.md', '.mercury/local.md', '.mercury/mcp.md', '.mercury/health/report.md']
const configFiles = [
  '.mercury/mcp.json', '.mercury/hooks/guard.mjs', '.mercury/hooks/pre-commit.sh', '.mercury/guard.mjs', '.mercury/guard', '.mercury/guardrails.json', '.mercury/MERCURY.local.md', '.mercury/x.local.md', '.mercury/notes/plan.local.md',
  '.mercury/wards.json', '.mercury/gates.json', '.mercury/keybindings.json', '.mercury/engine-suites.json', '.mercury/worktree-setup.json', '.mercury/agent-overrides.json',
  '.mercury/agents/helper.md', '.mercury/skills/helper/SKILL.md', '.mercury/extensions/pack/index.js', 'nested/.mercury/hooks/x.sh',
  '.git/config', '.vscode/settings.json', '.mcp.json', 'nested/.mercury.json',
  join(config, 'runtime-notes/file'), join(config, 'projects/slug/notes.md'), join(config, 'SESSION_STATE.md'),
]
const settingsFiles = ['.mercury/settings.json', '.mercury/settings.local.json', '.mercury/SETTINGS.CI.JSON', 'nested/.mercury/settings.local.json']
const namedSensitive = ['.mercury/hooks/guard.mjs', '.mercury/mcp.json', '.mercury/MERCURY.local.md']
const asking = ['.mercury/hooks/guard.mjs', '.mercury/settings.local.json', '.mercury/mcp.json', '.git/config']
const note = '.mercury/SESSION_STATE.md'
for (const path of [...notes, ...configFiles, ...settingsFiles]) mkdirSync(dirname(resolve(project, path)), { recursive: true })
const write = (path: string, words: string): ToolCall => ({ name: 'Write', input: { file_path: path, content: words } })

function bypassedAsks(): Map<string, { road: string; reason: string }> {
  const found = new Map<string, { road: string; reason: string }>()
  const records = join(config, 'projects')
  for (const name of readdirSync(records, { recursive: true }).map(String).filter(name => name.endsWith('.jsonl'))) {
    for (const line of readFileSync(join(records, name), 'utf8').split('\n')) {
      if (!line.includes('"bypassed_ask"')) continue
      const fields = (JSON.parse(line) as { payload?: { fields?: { toolUseID?: string; road?: string; reason?: string } } }).payload?.fields
      if (fields?.toolUseID !== undefined) found.set(fields.toolUseID, { road: fields.road ?? '', reason: fields.reason ?? '' })
    }
  }
  return found
}

try {
  const [opening, implement, bypass, edited] = await toolVerdicts(
    [
      { mode: 'default', calls: [...asking, note, 'plain.md'].map(path => write(path, 'default words')) },
      { mode: 'implement', calls: [...asking, note, 'plain.md'].map(path => write(path, 'implement words')) },
      { mode: 'sovereign', calls: [...notes, ...configFiles, ...settingsFiles].map((path, index) => write(path, `{${' '.repeat(index)}}`)) },
      { mode: 'sovereign', calls: [{ name: 'Edit', input: { file_path: note, append: ' more' } }] },
    ],
    { cwd: project, env: { HOME: home, USERPROFILE: home, MERCURY_CONFIG_DIR: config }, argv: ['--allow-sovereign'] },
  )
  for (const [mode, verdicts] of [['default', opening!], ['implement', implement!]] as const) {
    for (const [index, path] of asking.entries()) check(`${mode} Write ${path}: the product's own file asks`, verdicts[index]!.asked !== null, JSON.stringify(verdicts[index]))
    check(`${mode} Write .git/config: asks as a sensitive file`, verdicts[asking.length - 1]!.asked?.endsWith(SENSITIVE) === true, JSON.stringify(verdicts[asking.length - 1]))
    const asked = verdicts[asking.length]!
    check(`${mode} Write ${note}: a note asks as a file that steers later sessions, not as a sensitive file`, asked.asked?.includes(STEERS) === true && !asked.asked.includes(SENSITIVE), JSON.stringify(asked))
    const plain = verdicts.at(-1)!
    check(`${mode} Write plain.md: an ordinary file ${mode === 'default' ? 'asks as an ordinary write' : 'goes ahead'} (control)`, mode === 'default' ? plain.asked !== null && !plain.asked.includes(SENSITIVE) && !plain.asked.includes(STEERS) : plain.asked === null && !plain.refused, JSON.stringify(plain))
  }
  const bypassed = bypassedAsks()
  const written = (verdict: ToolVerdict): boolean => verdict.asked === null && !verdict.refused
  for (const [index, path] of notes.entries()) check(`sovereign Write ${path}: written, and the session records no would-be ask (a note is not a sensitive file)`, written(bypass![index]!) && !bypassed.has(bypass![index]!.id), JSON.stringify({ verdict: bypass![index], record: bypassed.get(bypass![index]!.id) }))
  check(`sovereign Edit ${note}: written, and the session records no would-be ask`, written(edited![0]!) && !bypassed.has(edited![0]!.id), JSON.stringify({ verdict: edited![0], record: bypassed.get(edited![0]!.id) }))
  for (const [index, path] of configFiles.entries()) {
    const verdict = bypass![notes.length + index]!
    const record = bypassed.get(verdict.id)
    const named = namedSensitive.includes(path)
    check(`sovereign Write ${path}: written, and the session records the would-be ask on the path-safety road${named ? ' as a sensitive file' : ''}`, written(verdict) && record?.road === 'safetyCheckAsk' && (!named || record.reason.endsWith(SENSITIVE)), JSON.stringify({ verdict, record }))
  }
  for (const [index, path] of settingsFiles.entries()) {
    const verdict = bypass![notes.length + configFiles.length + index]!
    check(`sovereign Write ${path}: written, and the session records the would-be ask`, written(verdict) && bypassed.has(verdict.id), JSON.stringify({ verdict, record: bypassed.get(verdict.id) }))
  }
} finally {
  removeScratch(scratch)
}
console.log(`mercury notes write: ${failures} failed`)
process.exit(failures ? 1 : 0)
