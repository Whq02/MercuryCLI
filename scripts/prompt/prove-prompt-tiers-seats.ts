#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.NODE_ENV = 'test'
process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'prompt-tiers-seats-home-'))
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const SWITCH = 'MERCURY_LIGHT_PROMPT'
for (const key of ['MERCURY_HOME', 'MERCURY_BARE', 'MERCURY_PROMPT_LAYERS', 'MERCURY_PROMPT_REPLACE_FILE', 'MERCURY_LOCAL_PROMPT_PROFILE', 'MERCURY_ANTISYC_ALWAYS_ON', 'MERCURY_MODEL', 'MERCURY_DEFAULT_OPUS_MODEL', SWITCH, 'MERCURY_LIGHT_LOCAL_PROMPT']) delete process.env[key]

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

const fixture = (name: string): string => readFileSync(join(import.meta.dir, 'fixtures', 'prompt-tiers', name), 'utf8').replace(/\n$/, '')
const SHORT_CREWMATE = fixture('short-crewmate.txt')
const SHORT_SCOUT = fixture('short-scout.txt')
const SHORT_TEXTS = [fixture('short-main.txt'), SHORT_CREWMATE, SHORT_SCOUT]

const contract = await import('../../src/engine/system-prompt/mercuryContract.ts')
const prompts = await import('../../src/engine/system-prompt/defaultSystemPrompt.ts')
const { clearSystemPromptSections } = await import('../../src/engine/system-prompt/systemPromptSections.ts')
const { getOriginalCwd, setOriginalCwd, setCwdState } = await import('../../src/boot/process-state/processState.ts')
const { buildCrewmateMercurySections } = await import('../../src/tools/crewmate/crewmateDoctrine.ts')
const { MERCURY_CREW_AGENT } = await import('../../src/tools/crewmate/built-in/mercuryCrewAgent.ts')
const scoutModule = await import('../../src/tools/crewmate/built-in/mercuryScoutAgent.ts')
const { getModelKnowledgeCutoff } = await import('../../src/models/facts/capabilities.ts')

const scratch = mkdtempSync(join(tmpdir(), 'prompt-tiers-seats-cwd-'))
const cwd = process.cwd()
const originalCwd = getOriginalCwd()
process.chdir(scratch)
setOriginalCwd(scratch)
setCwdState(scratch)

const LOCAL_MODEL = 'local/qwen3.5-2b'
const AGENT_ID = 'aprooftiers02'
const SCOUT_OWN = scoutModule.MERCURY_SCOUT_AGENT.getSystemPrompt({ toolUseContext: { options: {} } } as never)
const SEARCH_NOTE = (scoutModule as { searchToolGuidance?: () => string }).searchToolGuidance?.().trim() ?? ''
const DOCTRINE = `<subagent-doctrine>\n${contract.MERCURY_CREWMATE_CONTRACT}\n</subagent-doctrine>`
const CUSTOM_OWN = 'TIER-SEAT-AGENT-WORDS: a custom crewmate, its words whole.'
const CUSTOM = { agentType: 'tierseat', source: 'flagSettings', getSystemPrompt: () => CUSTOM_OWN } as never
const BEHAVIOUR = [contract.MERCURY_CONSTITUTION, contract.MERCURY_HEADLESS_CONSTITUTION].flatMap(law => law.split('\n\n').filter(p => p.trim() !== ''))
const behaviourIn = (text: string): string[] => BEHAVIOUR.filter(p => text.includes(p))
const KEPT_NOTES = [/working directory does not survive between calls/, /folded automatically/]

async function withEnv<T>(env: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const saved = Object.keys(env).map(key => [key, process.env[key]] as const)
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return await run()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

async function composeSeat(model: string, seat: 'crew' | 'scout' | 'custom', env: Record<string, string | undefined> = {}, names?: readonly string[]): Promise<string[]> {
  return withEnv(env, async () => {
    clearSystemPromptSections()
    const agent = seat === 'scout' ? scoutModule.MERCURY_SCOUT_AGENT : seat === 'crew' ? MERCURY_CREW_AGENT : CUSTOM
    const own = seat === 'scout' ? SCOUT_OWN : seat === 'crew' ? '' : CUSTOM_OWN
    try {
      return await prompts.enhanceSystemPromptWithEnvDetails([...buildCrewmateMercurySections({ agentDefinition: agent }), own], model, names, AGENT_ID)
    } finally {
      clearSystemPromptSections()
    }
  })
}

const isNotes = (block: string): boolean => block.startsWith('Notes:\n')
const noteLines = (blocks: string[]): string[] => (blocks.find(isNotes) ?? '').split('\n').slice(1)
const lawFree = (blocks: string[]): string[] => blocks.filter(block => block !== contract.MERCURY_CONSTITUTION && block !== DOCTRINE && block !== SCOUT_OWN && !isNotes(block))
const SEAT_FIX = 'enhanceSystemPromptWithEnvDetails in src/engine/system-prompt/defaultSystemPrompt.ts must put the seat\'s short text where the constitution was, drop the doctrine and the scout\'s own text, and keep the rest'
const NOTES_FIX = 'on the short tier the Notes block in src/engine/system-prompt/defaultSystemPrompt.ts keeps the working-directory line and the fold line alone'

try {
  section('§1 the crewmate, the scout and a custom crewmate on Opus 5.5: the seat\'s short text, no constitution, no doctrine, the facts whole')
  {
    check('Fable 5.1 shares Opus 5.5\'s knowledge cutoff, so its blocks stand as the reference', getModelKnowledgeCutoff('claude-opus-5-5') === getModelKnowledgeCutoff('claude-fable-5-1'), '', 'pick a stock reference model with the same cutoff in this proof')
    for (const seat of ['crew', 'scout', 'custom'] as const) {
      const short = await composeSeat('claude-opus-5-5', seat)
      const stock = await composeSeat('claude-fable-5-1', seat)
      const text = short.join('\n\n')
      const head = seat === 'scout' ? [SHORT_SCOUT, ...(SEARCH_NOTE === '' ? [] : [SEARCH_NOTE])] : [SHORT_CREWMATE]
      check(`${seat}: the seat's short text leads, word for word${seat === 'scout' ? ', the search note after it when this build has no search' : ''}`, j(short.slice(0, head.length)) === j(head), j(short[0]?.slice(0, 100)), SEAT_FIX)
      check(`${seat}: no paragraph of either constitution, no doctrine, no scout text`, behaviourIn(text).length === 0 && !text.includes('<subagent-doctrine>') && !text.includes(SCOUT_OWN), behaviourIn(text).map(p => p.slice(0, 40)).join(' · '), SEAT_FIX)
      check(`${seat}: every other block is the stock composition's, in order${seat === 'custom' ? ', the custom crewmate\'s own words whole' : ''}`, j(lawFree(short).slice(head.length)) === j(lawFree(stock)) && (seat !== 'custom' || short.includes(CUSTOM_OWN)), `${lawFree(short).length - head.length} against ${lawFree(stock).length} blocks`, SEAT_FIX)
      const kept = noteLines(stock).filter(line => KEPT_NOTES.some(re => re.test(line)))
      check(`${seat}: the Notes keep the working-directory line and the fold line alone`, j(noteLines(short)) === j(kept) && kept.length >= 1, j(noteLines(short)), NOTES_FIX)
    }
  }

  section('§1b a seat whose roster holds no CrewBoard keeps today\'s text, since the short texts tell it to use the board')
  {
    const roster = ['Read', 'Grep', 'Bash']
    for (const seat of ['crew', 'scout'] as const) {
      const without = await composeSeat('claude-opus-5-5', seat, {}, roster)
      check(`${seat} on Opus 5.5 with no CrewBoard: byte for byte the stock seat (Fable 5.1, same cutoff, same roster)`, j(without) === j(await composeSeat('claude-fable-5-1', seat, {}, roster)), j(without[0]?.slice(0, 60)), 'the short seat texts in src/engine/system-prompt/defaultSystemPrompt.ts apply only where enabledToolNames holds CrewBoard')
      const withBoard = await composeSeat('claude-opus-5-5', seat, {}, [...roster, 'CrewBoard'])
      check(`${seat} on Opus 5.5 with CrewBoard in its roster: the short text`, withBoard[0] === (seat === 'scout' ? SHORT_SCOUT : SHORT_CREWMATE), j(withBoard[0]?.slice(0, 60)), SEAT_FIX)
    }
  }

  section('§2 every other model keeps today\'s crewmate and scout')
  for (const model of ['claude-fable-5-1', 'claude-opus-5', 'claude-sonnet-5-5', 'gpt-6-sol', 'deepseek-v4.1-flash']) {
    const crew = await composeSeat(model, 'crew')
    const scout = await composeSeat(model, 'scout')
    const custom = await composeSeat(model, 'custom')
    const all = [crew, scout, custom].flat().join('\n\n')
    check(`${model}: the constitution and the doctrine lead every seat; the scout keeps its own text`, [crew, scout, custom].every(blocks => blocks[0] === contract.MERCURY_CONSTITUTION && blocks[1] === DOCTRINE) && scout.includes(SCOUT_OWN), j(crew[0]?.slice(0, 60)), 'promptTierOf must answer stock for this model')
    check(`${model}: the Notes hold all six lines and no short text appears`, noteLines(crew).length >= 5 && noteLines(crew).some(line => line.includes('Do not use emoji.')) && !SHORT_TEXTS.some(t => all.includes(t)), j(noteLines(crew)), 'a stock seat keeps today\'s Notes block')
  }

  section('§3 Light prompt: every hosted seat takes its short text; a local seat is untouched')
  {
    const on = { [SWITCH]: '1' }
    const crew = await composeSeat('claude-sonnet-5-5', 'crew', on)
    const scout = await composeSeat('claude-sonnet-5-5', 'scout', on)
    const gpt = await composeSeat('gpt-6-sol', 'crew', on)
    check('Sonnet 5.5 and GPT-6 Sol with the switch on: the short crewmate and scout texts', crew[0] === SHORT_CREWMATE && scout[0] === SHORT_SCOUT && gpt[0] === SHORT_CREWMATE, j([crew[0], scout[0]].map(b => b?.slice(0, 40))), 'promptTierOf reads MERCURY_LIGHT_PROMPT for hosted models')
    check('a local crewmate and scout compose byte for byte the same with the switch on', j(await composeSeat(LOCAL_MODEL, 'crew', on)) === j(await composeSeat(LOCAL_MODEL, 'crew')) && j(await composeSeat(LOCAL_MODEL, 'scout', on)) === j(await composeSeat(LOCAL_MODEL, 'scout')), '', 'promptTierOf must answer stock for a model on the local prompt route')
  }
} finally {
  process.chdir(cwd)
  setOriginalCwd(originalCwd)
  setCwdState(cwd)
  clearSystemPromptSections()
  rmSync(scratch, { recursive: true, force: true })
  rmSync(process.env.MERCURY_CONFIG_DIR!, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '✅' : '❌'} prompt tiers, the seats: ${checks - failures}/${checks} checks passed`)
process.exit(failures === 0 ? 0 : 1)
