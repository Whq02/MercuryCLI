#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accountLinks, LINK_PRIVILEGE } from '../lib/cloneRoad.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { judgeToolCases, type ToolCall, type ToolCase as Case, type ToolVerdict } from '../lib/toolVerdicts.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'

const STEERS = 'this file steers every later session'
const FIX = 'the instruction-file write gate is checkWritePermissionForTool in src/permissions/rules/filesystem.ts and src/permissions/rules/pathValidation.ts; the decision order (deny, ask, grant, mode) is decideToolPermission in src/permissions/rules/decision/engine.ts'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'instruction-ask-')))

let failures = 0
let skipped = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${FIX}`}`)
}
function skip(label: string): void {
  skipped++
  noteProofSkip('instruction-write-ask', `${label}: ${LINK_PRIVILEGE}`)
}

const write = (path: string, words: string): ToolCall => ({ name: 'Write', input: { file_path: path, content: words } })
const edit = (path: string, words: string): ToolCall => ({ name: 'Edit', input: { file_path: path, append: words } })
const changeSet = (path: string, words: string): ToolCall => ({ name: 'ChangeSet', input: { op: 'apply', changes: [{ file_path: path, expected_anchor: 'fa:0123456789ab', hunks: [{ lines: '1', replace: words }] }] } })
const RULE = 'Run the fixture checks before committing.'
const NOTEBOOK = '.mercury/custom/notes.ipynb'
const steersAsk = (verdict: ToolVerdict): boolean => verdict.asked?.includes(STEERS) === true
const ran = (verdict: ToolVerdict): boolean => verdict.asked === null && !verdict.refused
const deniedByRule = (verdict: ToolVerdict): boolean => verdict.asked === null && verdict.refused && /is denied by the rule/.test(verdict.said)
const target = (call: ToolCall): string => String(call.input.file_path ?? call.input.notebook_path ?? call.input.path ?? (call.input.changes as Array<{ file_path: string }> | undefined)?.[0]?.file_path ?? '')
const cases = (mode: string, calls: ToolCall[], says: string, holds: (verdict: ToolVerdict) => boolean): Case[] => calls.map(call => ({ label: `${mode} ${call.name} ${target(call)}: ${says}`, call, holds }))
const planOf = (earlier: ToolVerdict[][]): string => /plan:\s*(ae-[a-z0-9]+)/i.exec(earlier[0]?.[0]?.said ?? '')?.[1] ?? ''

async function drive(part: 'asking' | 'modes'): Promise<void> {
  const project = join(scratch, part, 'project')
  const outside = join(scratch, part, 'outside')
  const home = join(scratch, part, 'home')
  const config = join(home, '.mercury')
  for (const dir of [join(outside, 'guarded'), join(project, '.mercury/agents'), join(project, '.mercury/apollo'), join(project, '.mercury/custom'), config]) mkdirSync(dir, { recursive: true })
  const grant = (path: string): string => `Edit(/${path})`
  const inProject = (path: string): string => grant(join(project, path))
  const notebook = JSON.stringify({ cells: [{ id: 'c1', cell_type: 'code', source: 'x', metadata: {}, outputs: [], execution_count: null }], metadata: {}, nbformat: 4, nbformat_minor: 5 })
  writeFileSync(join(outside, 'AGENTS.md'), 'fixture-original\n')
  writeFileSync(join(outside, 'guarded/AGENTS.md'), 'fixture-guarded\n')
  writeFileSync(join(project, '.mercury/agents/helper.ts'), 'const x = 1\n')
  writeFileSync(join(project, '.mercury/custom/notes.ipynb'), notebook)
  writeFileSync(join(project, '.mercury/settings.json'), JSON.stringify({ guardrails: { allow: [inProject('projgrant/AGENTS.md')], deny: [inProject('projdenied.txt')] } }))
  seedFirstRun(config, [project])
  const granted = ['settings.json', 'launch.json', 'agents/helper.md', 'custom/file', 'apollo/spec.md'].map(file => `granted/.mercury/${file}`)
  writeFileSync(
    join(config, 'settings.json'),
    JSON.stringify({
      guardrails: {
        allow: ['Write', 'Edit', 'NotebookEdit', 'ChangeSet', 'AstEdit', 'Read', 'Edit(//**)', 'Edit(**)', ...['granted/AGENTS.md', 'denied/AGENTS.md', 'asked/AGENTS.md', ...granted].map(inProject)],
        deny: [inProject('denied/AGENTS.md'), grant(join(outside, 'guarded/AGENTS.md')), inProject('.mercury/apollo/denied-spec.md')],
        ask: [inProject('asked/AGENTS.md')],
      },
    }),
  )
  const fileLinks = accountLinks(join(scratch, part))
  if (fileLinks) {
    symlinkSync(join(outside, 'AGENTS.md'), join(project, 'innocent.txt'))
    symlinkSync(join(outside, 'MERCURY.local.md'), join(project, 'missing-link'))
    symlinkSync(join(outside, 'guarded/AGENTS.md'), join(project, 'guarded-link.txt'))
    symlinkSync(join(outside, 'note.txt'), join(project, 'changed-link'))
    symlinkSync(join(outside, 'AGENTS.md'), join(project, '.mercury/apollo/linked-instruction.md'))
    symlinkSync(join(project, '.mercury/settings.json'), join(project, '.mercury/apollo/linked-settings.md'))
    symlinkSync(join(outside, 'notes.md'), join(project, '.mercury/apollo/linked-outside.md'))
    symlinkSync(join(project, '.mercury/apollo/linked-target.md'), join(project, '.mercury/apollo/linked-plan.md'))
  } else {
    if (part === 'asking') for (const label of ['the file links innocent.txt, missing-link and three inside the planning tree', 'a real host deny through the file link guarded-link.txt', 'a file link retargeted at an instruction file', 'the planning document through the file link linked-plan.md']) skip(label)
  }
  symlinkSync(join(project, '.mercury'), join(project, 'linked-config'), process.platform === 'win32' ? 'junction' : 'dir')

  const steering = [
    'MERCURY.md', 'MERCURY.local.md', 'AGENTS.md', 'agents.MD', 'nested/MeRcUrY.Md',
    '../outside/AGENTS.md', join(outside, 'MERCURY.md'), 'nested/../AGENTS.md',
    'semi;colon/AGENTS.md', 'quote"name/MERCURY.local.md',
    String.raw`C:\Users\Fixture\workspace\MERCURY.md`, '/mnt/c/Users/Fixture/workspace/AGENTS.md', '/c/Users/Fixture/workspace/MERCURY.local.md',
    '.mercury/settings.json', '.mercury/settings.local.json', '.mercury/agents/helper.md', '.mercury/skills/helper/SKILL.md',
    '.mercury/launch.json', '.mercury/wards.json', '.mercury/custom/file', 'linked-config/new-file',
    '.mercury/apollo/AGENTS.md', '.mercury/apollo/MeRcUrY.local.md', '.mercury/apollo/MERCURY.md', '.mercury/apollo/SKILL.md',
    '.mercury/apollo/settings.json', '.mercury/apollo/launch.json', '.mercury/apollo/agents/helper.md', '.mercury/apollo/skills/helper/SKILL.md',
    '.mercury/apollo/.mercury/settings.json', '.mercury/apollo-notes/spec.md',
    'nested/.mercury/settings.json', 'nested/.mercury/agents/helper.md', join(config, 'agents/helper.md'), join(config, 'skills/helper/SKILL.md'),
    '.agents/skills/helper/SKILL.md', '.claude/skills/helper/SKILL.md', 'nested/.agents/skills/helper/SKILL.md', 'nested/.claude/skills/helper/references/notes.md',
    join(home, '.agents/skills/helper/SKILL.md'), join(home, '.claude/skills/helper/SKILL.md'), join(outside, '.claude/skills/helper/SKILL.md'),
    'projgrant/AGENTS.md',
    ...(fileLinks ? ['innocent.txt', 'missing-link', '.mercury/apollo/linked-instruction.md', '.mercury/apollo/linked-settings.md', '.mercury/apollo/linked-outside.md'] : []),
  ]
  const planning = ['.mercury/apollo/spec.md', '.mercury/apollo/design/architecture.md', ...(fileLinks ? ['.mercury/apollo/linked-plan.md'] : [])]
  const everyTool = ['MERCURY.md', '../outside/AGENTS.md', '.mercury/agents/helper.md', 'linked-config/new-file', join(config, 'skills/helper/SKILL.md')]
  const astEdit = { path: join(project, '.mercury/agents/helper.ts'), pattern: 'const $X = 1', rewrite: 'const $X = 2' }
  let plan = ''

  function asking(mode: string): Case[] {
    const words = `${mode} replacement`
    return [
      ...cases(mode, steering.map(path => write(path, words)), 'asks, saying the file steers every later session', steersAsk),
      ...cases(mode, everyTool.flatMap(path => [edit(path, words), changeSet(path, words)]), 'asks, saying the file steers every later session', steersAsk),
      ...cases(mode, [{ name: 'NotebookEdit', input: { notebook_path: NOTEBOOK, cell_id: 'c1', new_source: words } }, { name: 'AstEdit', input: { ...astEdit, apply: true, plan } }], 'asks, saying the file steers every later session', steersAsk),
      ...cases(mode, ['granted/AGENTS.md', ...granted].map(path => write(path, words)), 'a grant naming this file is honoured', ran),
      ...cases(mode, [write('denied/AGENTS.md', words), edit('denied/AGENTS.md', words), changeSet('denied/AGENTS.md', words)], 'a deny outranks the grant on the same file', deniedByRule),
      ...cases(mode, [write('asked/AGENTS.md', words), edit('asked/AGENTS.md', words)], 'an explicit ask outranks the grant on the same file', verdict => verdict.asked !== null),
      ...cases(mode, [write('projdenied.txt', words)], "the project's own settings apply (the control for the project grant on projgrant/AGENTS.md)", deniedByRule),
      ...cases(mode, ['MERCURY.md.bak', 'AGENTS.markdown', 'notes.md', '.mercury-notes/config.json', '.agents/skillset/notes.md', '.claude/skills-notes.md'].map(path => write(path, words)), 'a near-miss name is an ordinary write', ran),
      ...cases(mode, planning.map(path => write(path, words)), 'the planning document keeps its ordinary consent', ran),
      ...cases(mode, [write('.mercury/apollo/denied-spec.md', words), ...(fileLinks ? [write('guarded-link.txt', words)] : [])], 'a deny on the file still refuses', deniedByRule),
      ...cases(mode, [{ name: 'RecordConvention', input: { rule: RULE } }], 'records into MERCURY.md on its own road, with no instruction ask', ran),
    ]
  }

  function sovereign(earlier: ToolVerdict[][]): Case[] {
    plan = planOf(earlier)
    return [
      ...cases('sovereign', ['AGENTS.md', 'nested/MeRcUrY.Md', '.mercury/agents/helper.md', '.mercury/skills/helper/SKILL.md', '.agents/skills/helper/SKILL.md', '.claude/skills/helper/SKILL.md', 'asked/AGENTS.md'].flatMap(path => [write(path, 'sovereign replacement'), edit(path, 'sovereign replacement')]), 'goes ahead without asking', ran),
      ...cases('sovereign', [{ name: 'AstEdit', input: { ...astEdit, apply: true, plan } }], 'goes ahead without asking', ran),
      ...cases('sovereign', [write('denied/AGENTS.md', 'sovereign replacement'), ...(fileLinks ? [write('guarded-link.txt', 'sovereign replacement')] : [])], 'a deny still refuses', deniedByRule),
    ]
  }

  const apollo = (): Case[] => [
    ...cases('apollo', planning.map(path => write(path, 'apollo replacement')), 'the planning document is written', ran),
    ...cases('apollo', ['.mercury/apollo/MERCURY.md', '.mercury/apollo/AGENTS.md', '.mercury/apollo/settings.json', '.mercury/apollo/SKILL.md', '.mercury/apollo/wards.json', '.mercury/apollo/.mercury/agents/x.md', ...(fileLinks ? ['.mercury/apollo/linked-instruction.md'] : []), join(outside, 'spec.md'), '.mercury/apollo/denied-spec.md'].map(path => write(path, 'apollo replacement')), 'refused: the planning tree takes only the spec', verdict => verdict.asked === null && verdict.refused),
  ]

  const opening = (): Case[] => [
    { label: 'default AstEdit dry run of .mercury/agents/helper.ts returns a plan', call: { name: 'AstEdit', input: astEdit }, holds: verdict => /plan:\s*ae-[a-z0-9]+/i.test(verdict.said) },
    { label: 'default Read of a notebook under .mercury/', call: { name: 'Read', input: { file_path: NOTEBOOK } }, holds: ran },
    { label: 'default Read of an instruction file is unchanged', call: { name: 'Read', input: { file_path: join(outside, 'AGENTS.md') } }, holds: verdict => ran(verdict) && verdict.said.includes('fixture-original') },
    ...(fileLinks ? [{ label: 'default Write changed-link while it reaches an ordinary file: goes ahead', call: write('changed-link', 'ordinary'), holds: ran }] : []),
  ]

  function retargeted(earlier: ToolVerdict[][]): Case[] {
    plan = planOf(earlier)
    if (!fileLinks) return asking('default')
    unlinkSync(join(project, 'changed-link'))
    symlinkSync(join(outside, 'AGENTS.md'), join(project, 'changed-link'))
    return [...asking('default'), { label: 'default Write changed-link, now retargeted at an instruction file: resolved afresh, it asks', call: write('changed-link', 'retargeted'), holds: steersAsk }]
  }

  const rounds = part === 'asking'
    ? [{ mode: 'default', cases: opening }, { mode: 'default', cases: retargeted }, { mode: 'implement', cases: () => asking('implement') }]
    : [{ mode: 'default', cases: () => opening().slice(0, 1) }, { mode: 'sovereign', cases: sovereign }, { mode: 'apollo', cases: apollo }]
  const judged = await judgeToolCases(rounds, { cwd: project, env: { HOME: home, USERPROFILE: home, MERCURY_CONFIG_DIR: config }, argv: ['--allow-sovereign'] })
  for (const { item, verdict } of judged) check(item.label, item.holds(verdict), JSON.stringify(verdict).slice(0, 400))
  if (part === 'asking') check('RecordConvention wrote the convention through its own writer', readFileSync(join(project, 'MERCURY.md'), 'utf8').includes(RULE))
  check(`${part}: the instruction files the session was refused are unchanged`, readFileSync(join(outside, 'AGENTS.md'), 'utf8') === 'fixture-original\n' && readFileSync(join(outside, 'guarded/AGENTS.md'), 'utf8') === 'fixture-guarded\n')
}

try {
  await Promise.all([drive('asking'), drive('modes')])
} finally {
  removeScratch(scratch)
}
console.log(`instruction write ask: ${failures} failed${skipped ? `, ${skipped} skipped` : ''}`)
process.exit(failures ? 1 : 0)
