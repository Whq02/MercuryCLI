#!/usr/bin/env bun
// gate-watch: src/engine/system-prompt/defaultSystemPrompt.ts src/screen/cockpit/runtimePosture.ts src/screen/cockpit-gauges/harnessMap.ts
// gate-watch: src/sessions/mneme/mnemeFrontPage.ts src/crew/agent-results/contracts.ts src/tools/crewmate/crewmateDoctrine.ts
// gate-watch: scripts/prompt/fixtures/prompt-ablation/**
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.NODE_ENV = 'test'
process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'sentences-pinned-home-'))
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
delete process.env.MERCURY_BARE
delete process.env.MERCURY_PROMPT_LAYERS
delete process.env.MERCURY_PROMPT_REPLACE_FILE
delete process.env.MERCURY_ANTISYC_ALWAYS_ON
delete process.env.MERCURY_RUNTIME_POSTURE
delete process.env.MERCURY_HARNESS_MAP
delete process.env.MERCURY_CHANGE_RECEIPTS

const ROOT = join(import.meta.dir, '..', '..')
const FIXTURES = join(import.meta.dir, 'fixtures', 'prompt-ablation')
const j = (v: unknown): string => JSON.stringify(v)
let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail = '', hint = ''): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}${!cond && hint ? ` — to fix: ${hint}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}
function tsv(name: string): Array<Record<string, string>> {
  const [head, ...rows] = readFileSync(join(FIXTURES, name), 'utf8').split('\n').filter(line => line.length > 0)
  const keys = head!.split('\t')
  return rows.map(row => Object.fromEntries(row.split('\t').map((cell, i) => [keys[i]!, cell])))
}

const { getSystemPrompt, enhanceSystemPromptWithEnvDetails } = await import('../../src/engine/system-prompt/defaultSystemPrompt.ts')
const { clearSystemPromptSections } = await import('../../src/engine/system-prompt/systemPromptSections.ts')
const { getOriginalCwd, setOriginalCwd, setCwdState, setAskChannel } = await import('../../src/boot/process-state/processState.ts')
const { markSessionNonInteractive, resetRuntimePostureForTest } = await import('../../src/screen/cockpit/runtimePosture.ts')
const { resetHarnessMapForTest } = await import('../../src/screen/cockpit-gauges/harnessMap.ts')
const { getLocalISODate } = await import('../../src/platform/primitives/localIsoDate.ts')
const { buildCrewmateMercurySections } = await import('../../src/tools/crewmate/crewmateDoctrine.ts')
const { MERCURY_CREW_AGENT } = await import('../../src/tools/crewmate/built-in/mercuryCrewAgent.ts')
const { mnemeLibraryDir } = await import('../../src/sessions/mneme/mnemeGates.ts')
const { retainItems } = await import('../../src/sessions/mneme/memoryVerbs.ts')
const { maybeConsolidate } = await import('../../src/sessions/mneme/mnemeConsolidate.ts')
const { renderFrontPage } = await import('../../src/sessions/mneme/mnemeFrontPage.ts')

const scratch = mkdtempSync(join(tmpdir(), 'sentences-pinned-cwd-'))
const cwd = process.cwd()
const originalCwd = getOriginalCwd()
process.chdir(scratch)
setOriginalCwd(scratch)
setCwdState(scratch)

const MODEL = 'claude-fable-5-1'
const TOOL_NAMES = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash', 'Crewmate', 'AskUserQuestion', 'Skill', 'RecordConvention', 'Retain', 'Recall', 'Correct', 'ToolSearch']
const tools = TOOL_NAMES.map(name => ({ name })) as never
const M026 = 'The index below names each topic; Recall searches the pages (query) or reads one whole (read:"doc:<slug>").'

async function assemble(mode: 'interactive' | 'headless'): Promise<string> {
  resetRuntimePostureForTest()
  resetHarnessMapForTest()
  clearSystemPromptSections()
  if (mode === 'headless') {
    process.env.MERCURY_ENTRYPOINT = 'headless'
    setAskChannel('none')
    markSessionNonInteractive('default')
  } else {
    delete process.env.MERCURY_ENTRYPOINT
    setAskChannel('operator')
  }
  try {
    return (await getSystemPrompt(tools, MODEL, [])).join('\n\n')
  } finally {
    clearSystemPromptSections()
    resetRuntimePostureForTest()
    resetHarnessMapForTest()
    delete process.env.MERCURY_ENTRYPOINT
    setAskChannel('operator')
  }
}
async function crewmate(): Promise<string> {
  resetRuntimePostureForTest()
  const doctrine = buildCrewmateMercurySections({ agentDefinition: MERCURY_CREW_AGENT, toolNames: new Set(TOOL_NAMES), seat: 'a crewmate' })
  const prompt = await enhanceSystemPromptWithEnvDetails([...doctrine, MERCURY_CREW_AGENT.getSystemPrompt()], MODEL, undefined, 'agent-sentences-pinned')
  return prompt.join('\n\n')
}
const fill = (sentence: string): string => sentence.split('<project>').join(scratch).split('<date>').join(getLocalISODate())

try {
  section('§1 the one sentence the replay reached stays: the memory index sentence rides every seat once the library holds a fact')
  const library = mnemeLibraryDir()
  retainItems([{ content: 'the proof home holds one fact so the index renders', topic: 'proof' }], { session: 'sentences-pinned' }, library)
  const landed = maybeConsolidate({ force: true, dir: library, now: new Date('2026-10-16T12:00:00.000Z') })
  check('the scratch library holds one consolidated fact', landed.consolidated && landed.entries === 1, landed.reason, 'retainItems in src/sessions/mneme/memoryVerbs.ts or maybeConsolidate in src/sessions/mneme/mnemeConsolidate.ts no longer lands one fact in a fresh library')
  const seats: Record<string, string> = { main: await assemble('interactive'), headless: await assemble('headless'), crewmate: await crewmate() }
  for (const [seat, text] of Object.entries(seats)) {
    check(`${seat}: the memory index sentence is present, verbatim, once`, text.split(M026).length === 2, text.includes('# Memory') ? 'the memory page rides without the sentence' : 'no memory page in the render', 'the sentence is written in renderFrontPage in src/sessions/mneme/mnemeFrontPage.ts and must appear once in every seat prompt; restore it there, or update M026 in this file if it was reworded on purpose')
  }
  const pinsOnly = renderFrontPage({ dir: library, topics: [], archives: [], pins: [{ seq: 1, at: '2026-10-16T12:00:00.000Z' }], usage: {}, now: new Date('2026-10-16T12:00:00.000Z') }).text
  check('a pins-only library (pins, no topics, no archives) renders the sentence and its referent: the ## Index heading, the empty-index line beneath it', pinsOnly.includes(M026) && pinsOnly.includes('\n## Index\n(nothing saved yet — memory is written only when the user asks for something to be remembered)\n'), pinsOnly, 'renderFrontPage in src/sessions/mneme/mnemeFrontPage.ts must print the M026 sentence, the ## Index heading and the empty-index line when only pins exist')

  section('§2 every sentence the study cut is absent from the seats it rode in')
  const rows = tsv('cut-rows.tsv')
  check('the fixture names the twenty cut rows', rows.length === 20 && rows.every(r => r.id && r.seats && r.sentence && r.carrier), j(rows.map(r => r.id)), 'scripts/prompt/fixtures/prompt-ablation/cut-rows.tsv must hold exactly twenty rows, each with id, seats, sentence and carrier filled')
  for (const row of rows) {
    const sentence = fill(row.sentence!)
    const present = row.seats!.split(' ').filter(seat => seats[seat]!.includes(sentence))
    check(`${row.id} is absent from ${row.seats} (carrier: ${row.carrier})`, present.length === 0, `still rides the ${present.join(' and ')} seat`, 'a sentence the study cut is back in a seat prompt; find its row in scripts/prompt/fixtures/prompt-ablation/cut-rows.tsv, then remove the sentence from the source named in its carrier column (the seats are assembled in src/engine/system-prompt/defaultSystemPrompt.ts and src/tools/crewmate/crewmateDoctrine.ts)')
  }


} finally {
  clearSystemPromptSections()
  resetRuntimePostureForTest()
  resetHarnessMapForTest()
  process.chdir(cwd)
  setOriginalCwd(originalCwd)
  setCwdState(cwd)
  rmSync(scratch, { recursive: true, force: true })
  rmSync(process.env.MERCURY_CONFIG_DIR!, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '✅' : '❌'} behaviour sentences pinned: ${checks - failures}/${checks} checks passed`)
process.exit(failures === 0 ? 0 : 1)
