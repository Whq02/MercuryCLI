#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.NODE_ENV = 'test'
process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'prompt-tiers-home-'))
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const SWITCH = 'MERCURY_LIGHT_PROMPT'
const LOCAL_SWITCH = 'MERCURY_LIGHT_LOCAL_PROMPT'
for (const key of ['MERCURY_HOME', 'MERCURY_BARE', 'MERCURY_PROMPT_LAYERS', 'MERCURY_PROMPT_REPLACE_FILE', 'MERCURY_LOCAL_PROMPT_PROFILE', 'MERCURY_ANTISYC_ALWAYS_ON', 'MERCURY_ENTRYPOINT', 'MERCURY_MODEL', 'MERCURY_DEFAULT_OPUS_MODEL', 'MERCURY_DEFAULT_FABLE_MODEL', 'MERCURY_DEFAULT_SONNET_MODEL', SWITCH, LOCAL_SWITCH]) delete process.env[key]
writeFileSync(join(process.env.MERCURY_CONFIG_DIR, 'settings.json'), JSON.stringify({ engine: { pins: { 'claude-opus-5-5': 'acme-opus-deployment', 'claude-fable-5-1': 'acme-fable-deployment' } } }))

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
const SHORT_MAIN = fixture('short-main.txt')
const LIGHT_LOCAL = fixture('light-local.txt')

const contract = await import('../../src/engine/system-prompt/mercuryContract.ts')
const prompts = await import('../../src/engine/system-prompt/defaultSystemPrompt.ts')
const { clearSystemPromptSections } = await import('../../src/engine/system-prompt/systemPromptSections.ts')
const { staticCompositionChanged } = await import('../../src/engine/system-prompt/recordedComposition.ts')
const { buildEffectiveSystemPrompt } = await import('../../src/engine/system-prompt/systemPrompt.ts')
const { getOriginalCwd, setOriginalCwd, setCwdState, setAskChannel, getSystemPromptSectionCache, setSystemPromptSectionCacheEntry } = await import('../../src/boot/process-state/processState.ts')
const { markSessionNonInteractive, resetRuntimePostureForTest } = await import('../../src/screen/cockpit/runtimePosture.ts')
const { resetHarnessMapForTest } = await import('../../src/screen/cockpit-gauges/harnessMap.ts')
const { buildCrewmateMercurySections } = await import('../../src/tools/crewmate/crewmateDoctrine.ts')
const { MERCURY_CREW_AGENT } = await import('../../src/tools/crewmate/built-in/mercuryCrewAgent.ts')
const { LOCAL_CREWMATE_DOCTRINE } = await import('../../src/models/roads/localPromptProfile.ts')
const { ALL_MODEL_CONFIGS, parseFirstPartyGeneration } = await import('../../src/models/facts/builtInModelTable.ts')
const { GPT_DISPLAY_PINS, parseGptModelId } = await import('../../src/models/facts/pins/gptPins.ts')
const { GEMINI_REQUEST_PINS } = await import('../../src/models/facts/pins/geminiPins.ts')
const { STARTUP_MENU } = await import('../../src/platform/substrate/startupMenu.ts')
const { getFlagSpec } = await import('../../src/platform/substrate/flagRegistry.ts')
const tier = (await import('../../src/engine/system-prompt/promptTier.ts').catch(() => null)) as { promptTierOf?: (model: string) => string } | null
const { settleDapAdapterProbes } = await import('../../src/integrations/debugger/client/adapters.ts')
await settleDapAdapterProbes()

const scratch = mkdtempSync(join(tmpdir(), 'prompt-tiers-cwd-'))
const cwd = process.cwd()
const originalCwd = getOriginalCwd()
process.chdir(scratch)
setOriginalCwd(scratch)
setCwdState(scratch)

const tools = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash', 'Crewmate', 'AskUserQuestion', 'Skill', 'RecordConvention', 'Retain'].map(name => ({ name })) as never
const LOCAL_MODEL = 'local/qwen3.5-2b'
const SUMMARIZE = 'Write down important information from tool results in your response'
const SIX = contract.MERCURY_CONSTITUTION.split(/\n\n(?=## )/).slice(1)
const BEHAVIOUR = [contract.MERCURY_CONSTITUTION, contract.MERCURY_HEADLESS_CONSTITUTION].flatMap(law => law.split('\n\n').filter(p => p.trim() !== ''))
const behaviourIn = (text: string): string[] => BEHAVIOUR.filter(p => text.includes(p))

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

function enterMode(mode: 'interactive' | 'headless'): void {
  resetRuntimePostureForTest()
  resetHarnessMapForTest()
  if (mode === 'headless') {
    setAskChannel('none')
    markSessionNonInteractive('default')
  } else {
    setAskChannel('operator')
  }
}

async function composeMain(model: string, mode: 'interactive' | 'headless', env: Record<string, string | undefined> = {}): Promise<string[]> {
  return withEnv({ ...env, MERCURY_ENTRYPOINT: mode === 'headless' ? 'headless' : undefined }, async () => {
    enterMode(mode)
    clearSystemPromptSections()
    try {
      return await prompts.getSystemPrompt(tools, model, [])
    } finally {
      clearSystemPromptSections()
      resetRuntimePostureForTest()
      resetHarnessMapForTest()
    }
  })
}

async function composeCrew(model: string, env: Record<string, string | undefined> = {}): Promise<string[]> {
  return withEnv(env, async () => {
    clearSystemPromptSections()
    try {
      return await prompts.enhanceSystemPromptWithEnvDetails(buildCrewmateMercurySections({ agentDefinition: MERCURY_CREW_AGENT }), model, undefined, 'aprooftiers01')
    } finally {
      clearSystemPromptSections()
    }
  })
}

async function stockMain(model: string, mode: 'interactive' | 'headless'): Promise<string[]> {
  const slot = join(scratch, `${mode}-law.txt`)
  writeFileSync(slot, mode === 'headless' ? contract.MERCURY_HEADLESS_CONSTITUTION : contract.MERCURY_CONSTITUTION)
  return composeMain(model, mode, { MERCURY_PROMPT_LAYERS: 'replace', MERCURY_PROMPT_REPLACE_FILE: slot })
}

const TIER_FIX = 'promptTierOf in src/engine/system-prompt/promptTier.ts, with the released dates on the rows in src/models/facts'
const MAIN_FIX = 'getSystemPrompt in src/engine/system-prompt/defaultSystemPrompt.ts must put mainSeatLaw(model, stockLaw) in the constitution\'s slot and leave every other section as it is'
const wrongTier = (models: string[], want: string): string[] => models.filter(model => tier?.promptTierOf?.(model) !== want)
const firstDifference = (a: string[], b: string[]): string => {
  const at = Array.from({ length: Math.max(a.length, b.length) }, (_, i) => i).find(i => i !== 1 && a[i] !== b[i])
  if (at === undefined) return `${a.length} against ${b.length} segments`
  const linesA = (a[at] ?? '').split('\n'), linesB = (b[at] ?? '').split('\n')
  const line = Array.from({ length: Math.max(linesA.length, linesB.length) }, (_, i) => i).find(i => linesA[i] !== linesB[i]) ?? 0
  return `segment ${at}, line ${line}: ${j(linesA[line]?.slice(0, 160))} against ${j(linesB[line]?.slice(0, 160))}`
}

try {
  section('§1 one function answers which prompt a model gets: class and release date, from the model\'s own row, on every road')
  {
    check('src/engine/system-prompt/promptTier.ts exports promptTierOf', typeof tier?.promptTierOf === 'function', '', TIER_FIX)
    const short = ['claude-opus-5-5', 'claude-fable-5-2', 'claude-mythos-5-2', 'gpt-6-astra', 'gpt-6.2-astra', 'gemini-4-carbon', 'claude-opus-6', 'claude-fable-6', 'claude-mythos-6', 'gpt-7-astra', 'gemini-5-carbon']
    const stock = ['claude-fable-5-1', 'claude-mythos-5-1', 'claude-opus-5', 'claude-fable-5', 'claude-mythos-5', 'claude-opus-4-8', 'claude-opus-4-5-20251101', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-sonnet-6', 'gpt-6-sol', 'gpt-6.2-sol', 'gpt-5.5', 'gpt-7-sol', 'gemini-4-argon', 'gemini-4-neon', 'deepseek-v4.1-flash', 'glm-5.3', LOCAL_MODEL]
    check('Opus, Astra, Carbon, Fable and Mythos released on or after 2 Sep 2026, and unknown ids of those classes, are short', wrongTier(short, 'short').length === 0, wrongTier(short, 'short').join(' · '), TIER_FIX)
    check('every other model is stock: Fable 5.1, Mythos 5.1, Opus 5 and older, Sonnet, Haiku, Sol, Argon, Neon, DeepSeek, GLM, a local model', wrongTier(stock, 'stock').length === 0, wrongTier(stock, 'stock').join(' · '), TIER_FIX)
    const spellingsShort = ['claude-opus-5-5[1m]', 'claude-opus-5-5-20260922', 'claude-opus-5.5', 'openrouter/anthropic/claude-opus-5.5', 'openrouter/anthropic/claude-opus-5.5:nitro', 'gpt-6-astra[served]', 'openrouter/openai/gpt-6-astra:nitro', 'zen/gpt-6-astra', 'gemini-4-carbon-high', 'gemini-4-carbon-tiered-high', 'google/gemini-4-carbon', 'openrouter/google/gemini-4-carbon']
    const spellingsStock = ['claude-fable-5-1[1m]', 'claude-fable-5-1-20260901', 'claude-fable-5.1', 'openrouter/anthropic/claude-fable-5.1', 'openrouter/anthropic/claude-fable-5.1:nitro', 'gpt-6-sol[served]', 'gemini-4-argon-high']
    check('every spelling of a short model is short: [1m], a snapshot, dots, a carrier, :nitro, [served], a Gemini tier row', wrongTier(spellingsShort, 'short').length === 0, wrongTier(spellingsShort, 'short').join(' · '), TIER_FIX)
    check('every spelling of a stock model is stock', wrongTier(spellingsStock, 'stock').length === 0, wrongTier(spellingsStock, 'stock').join(' · '), TIER_FIX)
    const makerShape = ['acme/opus-3-instruct', 'claude-3-opus-20240229', 'opus-9', 'acme/fable-reader', 'gpt-7-opus', 'gemini-5-fable', 'claude-astra-6', 'gpt-7-carbon', 'gemini-5-astra']
    check('each class is read from its own maker\'s shape only: Opus, Fable, Mythos from claude-, Astra from gpt-, Carbon from gemini- (acme/opus-3-instruct, claude-3-opus-20240229, opus-9, gpt-7-opus, gemini-5-fable are stock)', wrongTier(makerShape, 'stock').length === 0, wrongTier(makerShape, 'stock').join(' · '), 'read the class from claude-<class>-<n>, gpt-<n>-<class> or gemini-<n>-<class> alone in src/engine/system-prompt/promptTier.ts')
    const aliasesShort = ['opus', 'opus[1m]', 'fable', 'fable52', 'mythos', 'best', 'claude-opus-4-1-20250805', 'acme-opus-deployment']
    const aliasesStock = ['fable51', 'sonnet', 'haiku', 'acme-fable-deployment']
    check('an alias, a retired id and an engine.pins id read as the model Mercury serves: opus, fable, mythos, best, Opus 4.1 (served as today\'s Opus) and the pinned Opus 5.5 id are short', wrongTier(aliasesShort, 'short').length === 0, wrongTier(aliasesShort, 'short').join(' · '), 'resolve aliases through parseUserSpecifiedModel and engine.pins through resolveOverriddenModel before reading the row')
    check('fable51, sonnet, haiku and the pinned Fable 5.1 id are stock', wrongTier(aliasesStock, 'stock').length === 0, wrongTier(aliasesStock, 'stock').join(' · '), TIER_FIX)
    const FIVE = ['opus', 'astra', 'carbon', 'fable', 'mythos']
    const dated = (row: { released?: string }): boolean => /^\d{4}-\d{2}-\d{2}$/.test(row.released ?? '')
    const undated = [
      ...Object.entries(ALL_MODEL_CONFIGS).filter(([, row]) => FIVE.includes(parseFirstPartyGeneration(row.firstParty)?.spelled.split('-')[1] ?? '') && !dated(row as { released?: string })).map(([key]) => `builtInModelTable.ts ${key}`),
      ...GPT_DISPLAY_PINS.filter(pin => FIVE.includes(parseGptModelId(pin.id)?.variant.split('-')[0] ?? '') && !dated(pin)).map(pin => `gptPins.ts ${pin.id}`),
      ...GEMINI_REQUEST_PINS.filter(pin => FIVE.includes(/^gemini-[\d.]+-([a-z]+)/.exec(pin.id)?.[1] ?? '') && !dated(pin)).map(pin => `geminiPins.ts ${pin.id}`),
    ]
    check('every row of the five classes carries its released date', undated.length === 0, undated.join(' · '), 'add released: \'YYYY-MM-DD\', read on the provider\'s own page, to each row named')
  }

  section('§2 the main seat on Opus 5.5: the short main text in the slot, none of the six sections, the facts whole')
  for (const mode of ['interactive', 'headless'] as const) {
    const short = await composeMain('claude-opus-5-5', mode)
    const stock = await stockMain('claude-opus-5-5', mode)
    const text = short.join('\n\n')
    check(`${mode}: the constitution splits into its six sections`, SIX.length === 6, `${SIX.length}`, 'MERCURY_CONSTITUTION in src/engine/system-prompt/mercuryContract.ts must keep its six ## sections')
    check(`${mode}: segment 1 is the short main text, word for word`, short[1] === SHORT_MAIN, j(short[1]?.slice(0, 120)), MAIN_FIX)
    check(`${mode}: no paragraph of either constitution survives`, behaviourIn(text).length === 0, behaviourIn(text).map(p => p.slice(0, 40)).join(' · '), MAIN_FIX)
    check(`${mode}: the head and every fact section are byte-identical to the composition with the stock law in the slot`, short[0] === stock[0] && j(short.slice(2)) === j(stock.slice(2)), firstDifference(short, stock), MAIN_FIX)
    check(`${mode}: the facts follow the stock law — the tool-result note ${mode === 'headless' ? 'is absent from a run' : 'stays in a session'}`, text.includes(SUMMARIZE) === (mode === 'interactive'), '', 'summarize_tool_results in src/engine/system-prompt/defaultSystemPrompt.ts must read stockLaw, not the short text')
  }

  section('§3 --brief, --agent and an SDK prompt: the short main text on a short-tier model, the caller\'s own prompt whole')
  {
    const agent = { agentType: 'tierproof', source: 'flagSettings', getSystemPrompt: () => 'TIER-AGENT-WORDS stay whole.' } as never
    const compose = (model: string, how: 'agent' | 'custom'): readonly string[] => buildEffectiveSystemPrompt({ mainThreadAgentDefinition: how === 'agent' ? agent : undefined, toolUseContext: { options: { engineModel: model } } as never, customSystemPrompt: how === 'custom' ? 'TIER-BRIEF-WORDS stay whole.' : undefined, defaultSystemPrompt: ['unused'], appendSystemPrompt: undefined })
    check('Opus 5.5: [short main text, the agent\'s prompt] and [short main text, the custom prompt]', j(compose('claude-opus-5-5', 'agent')) === j([SHORT_MAIN, 'TIER-AGENT-WORDS stay whole.']) && j(compose('claude-opus-5-5', 'custom')) === j([SHORT_MAIN, 'TIER-BRIEF-WORDS stay whole.']), j(compose('claude-opus-5-5', 'custom')).slice(0, 120), 'buildEffectiveSystemPrompt in src/engine/system-prompt/systemPrompt.ts must take mainSeatLaw(engineModel)')
    check('Sonnet 5.5: [constitution, the agent\'s prompt] and [constitution, the custom prompt], as today', j(compose('claude-sonnet-5-5', 'agent')) === j([contract.MERCURY_CONSTITUTION, 'TIER-AGENT-WORDS stay whole.']) && j(compose('claude-sonnet-5-5', 'custom')) === j([contract.MERCURY_CONSTITUTION, 'TIER-BRIEF-WORDS stay whole.']), '', 'a stock model keeps MERCURY_CONSTITUTION before a custom prompt')
  }

  section('§4 every other model keeps today\'s main seat')
  for (const model of ['claude-fable-5-1', 'claude-opus-5', 'claude-sonnet-5-5', 'gpt-6-sol', 'deepseek-v4.1-flash']) {
    const main = await composeMain(model, 'interactive')
    const headless = await composeMain(model, 'headless')
    check(`${model}: the constitution leads the session and the headless one leads the run; no short text`, main[1] === contract.MERCURY_CONSTITUTION && headless[1] === contract.MERCURY_HEADLESS_CONSTITUTION && ![...main, ...headless].join('\n\n').includes(SHORT_MAIN), j(main[1]?.slice(0, 60)), TIER_FIX)
  }

  section('§5 a model switch inside one process: Opus 5.5, Sonnet 5.5, Opus 5.5 give short, today\'s bytes, short')
  for (const mode of ['interactive', 'headless'] as const) {
    const fresh = { short: await composeMain('claude-opus-5-5', mode), stock: await composeMain('claude-sonnet-5-5', mode) }
    const walked = await withEnv({ MERCURY_ENTRYPOINT: mode === 'headless' ? 'headless' : undefined }, async () => {
      enterMode(mode)
      clearSystemPromptSections()
      const out: string[][] = []
      for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']) out.push(await prompts.getSystemPrompt(tools, model, []))
      clearSystemPromptSections()
      return out
    })
    check(`${mode}: the slot reads short, stock, short with no section cleared between`, walked[0]?.[1] === SHORT_MAIN && walked[1]?.[1] === fresh.stock[1] && walked[2]?.[1] === SHORT_MAIN, walked.map(p => p[1]?.slice(0, 30)).join(' · '), 'select the short text outside the cached constitution section in src/engine/system-prompt/defaultSystemPrompt.ts')
    check(`${mode}: each step is byte-identical to a fresh composition for its model`, j(walked[0]) === j(fresh.short) && j(walked[1]) === j(fresh.stock) && j(walked[2]) === j(fresh.short), '', 'no section of one model\'s composition may leak into the next')
  }

  section('§6 resume: a session recorded with the short text resumes on it; one recorded with the constitution on a short-tier model moves to it')
  {
    enterMode('interactive')
    clearSystemPromptSections()
    const first = await prompts.getSystemPrompt(tools, 'claude-opus-5-5', [])
    const recorded = [...getSystemPromptSectionCache()].map(([name, entry]) => ({ name, key: entry.key, value: entry.value }))
    const holding = (law: string): typeof recorded => recorded.map(row => row.name === 'static-composition' ? { ...row, value: j(['head', 'constitution-by-session', law]) } : row)
    check('a record holding the short text is current, so its sections are restored', staticCompositionChanged(holding(SHORT_MAIN)) === false, '', 'add MERCURY_SHORT_MAIN to currentStaticSets in src/engine/system-prompt/recordedComposition.ts')
    check('a record holding another edition of the short text is changed, so the recorded whole is kept, as for any edited law', staticCompositionChanged(holding(`${SHORT_MAIN} An older edition.`)) === true)
    const resume = async (rows: typeof recorded): Promise<string[]> => {
      clearSystemPromptSections()
      for (const row of rows) setSystemPromptSectionCacheEntry(row.name, row.value, row.key)
      return prompts.getSystemPrompt(tools, 'claude-opus-5-5', [])
    }
    check('the short-text record resumes byte for byte, the short text in the slot', first[1] === SHORT_MAIN && j(await resume(holding(SHORT_MAIN))) === j(first), j(first[1]?.slice(0, 60)))
    const fromBase = await resume(holding(contract.MERCURY_CONSTITUTION))
    check('a constitution record from the base build on Opus 5.5 is current, and the resumed session sends the short text with every fact as recorded', staticCompositionChanged(holding(contract.MERCURY_CONSTITUTION)) === false && fromBase[1] === SHORT_MAIN && j(fromBase) === j(first), j(fromBase[1]?.slice(0, 60)), 'the tier is read at every composition; only the slot moves')
    clearSystemPromptSections()
    resetRuntimePostureForTest()
  }

  section('§7 Light prompt: every hosted model takes the short main text; a local model is untouched')
  {
    const on = { [SWITCH]: '1' }
    check('Sonnet 5.5 and GPT-6 Sol with the switch on: the short main text in the slot, session and run', (await composeMain('claude-sonnet-5-5', 'interactive', on))[1] === SHORT_MAIN && (await composeMain('claude-sonnet-5-5', 'headless', on))[1] === SHORT_MAIN && (await composeMain('gpt-6-sol', 'interactive', on))[1] === SHORT_MAIN, '', TIER_FIX)
    check('a local model composes byte for byte the same with the switch on', j(await composeMain(LOCAL_MODEL, 'interactive', on)) === j(await composeMain(LOCAL_MODEL, 'interactive')) && j(await composeCrew(LOCAL_MODEL, on)) === j(await composeCrew(LOCAL_MODEL)), '', 'promptTierOf must answer stock for a model on the local prompt route whatever the switch says')
    const off = { MERCURY_LOCAL_PROMPT_PROFILE: '0' }
    check('a local model with the local profile off is untouched by the switch too', j(await composeMain(LOCAL_MODEL, 'interactive', { ...off, ...on })) === j(await composeMain(LOCAL_MODEL, 'interactive', off)), '', 'onLocalPromptRoute in src/models/roads/localPromptProfile.ts reads the route alone, not the profile flag')
  }

  section('§8 Light local prompt: a local model takes the light text in the local rules\' place; a hosted model is untouched')
  {
    const on = { [LOCAL_SWITCH]: '1' }
    const light = await composeMain(LOCAL_MODEL, 'interactive', on)
    const stock = await composeMain(LOCAL_MODEL, 'interactive')
    check('the light local text is 700 to 1,000 characters', LIGHT_LOCAL.length >= 700 && LIGHT_LOCAL.length <= 1000, `${LIGHT_LOCAL.length}`)
    check('local session: segment 1 is the light local text, word for word', light[1] === LIGHT_LOCAL, j(light[1]?.slice(0, 120)), 'localLaw in src/models/roads/localPromptProfile.ts must answer the light text when the switch is on')
    check('local session: the head and every other section are unchanged', light[0] === stock[0] && j(light.slice(2)) === j(stock.slice(2)), '', 'only the local law\'s slot changes under the local switch')
    const seat = await composeCrew(LOCAL_MODEL, on)
    check('local crewmate: the light local text first, the local crewmate doctrine kept', seat[0] === LIGHT_LOCAL && seat[1] === LOCAL_CREWMATE_DOCTRINE, j(seat[0]?.slice(0, 80)), 'the local branch of enhanceSystemPromptWithEnvDetails puts localLaw(model) where the constitution was')
    check('hosted models compose byte for byte the same with the local switch on', j(await composeMain('claude-sonnet-5-5', 'interactive', on)) === j(await composeMain('claude-sonnet-5-5', 'interactive')) && j(await composeMain('claude-opus-5-5', 'interactive', on)) === j(await composeMain('claude-opus-5-5', 'interactive')), '', 'the local switch must reach local models only')
  }

  section('§9 both switches are saved Boot Menu rows, off by default, saying what they cost')
  for (const [env, label, cost] of [[SWITCH, 'Light prompt', /weaker models can do worse/], [LOCAL_SWITCH, 'Light local prompt', /can do worse/]] as const) {
    const row = STARTUP_MENU.find(r => r.env === env)
    check(`${label}: a toggle row, off by default, its one value 1, its flag registered`, row?.label === label && row.kind === 'toggle' && row.defaultLabel === 'off' && j(row.options) === j(['1']) && getFlagSpec(env) !== undefined, j(row ?? null).slice(0, 120), 'add the row to STARTUP_MENU in src/platform/substrate/startupMenu.ts and its flag to FLAG_REGISTRY')
    check(`${label}: its summary says what it can cost`, cost.test(row?.summary ?? ''), row?.summary ?? '', 'say in the row\'s summary that it can make a model do worse')
  }
} finally {
  process.chdir(cwd)
  setOriginalCwd(originalCwd)
  setCwdState(cwd)
  clearSystemPromptSections()
  resetRuntimePostureForTest()
  resetHarnessMapForTest()
  rmSync(scratch, { recursive: true, force: true })
  rmSync(process.env.MERCURY_CONFIG_DIR!, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '✅' : '❌'} prompt tiers: ${checks - failures}/${checks} checks passed`)
process.exit(failures === 0 ? 0 : 1)
