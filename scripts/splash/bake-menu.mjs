#!/usr/bin/env bun
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerGeneratedAsset, registerOnlyRequested } from '../lib/generated-assets-map.mjs'

const ROW = {
  assets: 'assets/splash/splash-core.mjs',
  generator: 'bun scripts/splash/bake-menu.mjs',
  check: 'bun scripts/splash/bake-menu.mjs --check',
  sources: 'src/platform/substrate/startupMenu.ts src/models/facts/builtInModelTable.ts src/models/facts/aliases.ts src/models/catalogue/engineModel.ts src/models/facts/pins/xaiPins.ts src/models/facts/pins/metaPins.ts src/models/facts/pins/mistralPins.ts src/models/facts/pins/minimaxPins.ts src/models/facts/pins/coherePins.ts src/models/facts/pins/groqPins.ts src/models/facts/pins/cerebrasPins.ts src/models/facts/pins/fireworksPins.ts src/models/facts/pins/bedrockPins.ts src/models/facts/pins/qwenPins.ts src/models/facts/pins/deepseekPins.ts src/models/facts/pins/kimiPins.ts src/models/roads/zai/zaiAdapter.ts',
  build: true,
}
if (registerOnlyRequested(ROW)) process.exit(0)

for (const k of [
  'MERCURY_DEFAULT_OPUS_MODEL',
  'MERCURY_DEFAULT_SONNET_MODEL',
  'MERCURY_DEFAULT_FABLE_MODEL',
  'MERCURY_DEFAULT_HAIKU_MODEL',
  'MERCURY_MODEL',
  'MERCURY_DISABLE_1M_CONTEXT',
]) {
  delete process.env[k]
}
const scratchHome = mkdtempSync(join(tmpdir(), 'bake-menu-home-'))
for (const spelling of ['MERCURY_HOME', 'MERCURY_CONFIG_DIR']) {
  process.env[spelling] = scratchHome
}

const { STARTUP_MENU, menuRowChoices } = await import('../../src/platform/substrate/startupMenu.ts')
const { ALL_MODEL_CONFIGS } = await import('../../src/models/facts/builtInModelTable.ts')
const { MODEL_ALIASES } = await import('../../src/models/facts/aliases.ts')
const { getMarketingNameForModel, parseUserSpecifiedModel } =
  await import('../../src/models/catalogue/engineModel.ts')
const { XAI_DISPLAY_PINS } = await import('../../src/models/facts/pins/xaiPins.ts')
const { DEEPSEEK_DISPLAY_PINS, DEEPSEEK_RETIRED_ALIASES, deepseekDisplayName } =
  await import('../../src/models/facts/pins/deepseekPins.ts')
const { KIMI_DISPLAY_PINS, KIMI_PLAN_PINS } = await import('../../src/models/facts/pins/kimiPins.ts')
const { GLM_STATIC_CATALOGUE } = await import('../../src/models/roads/zai/zaiAdapter.ts')
const GLM_DISPLAY_PINS = GLM_STATIC_CATALOGUE.map(entry => ({ id: entry.id, displayName: entry.displayLabel }))

const { META_DISPLAY_PINS } = await import('../../src/models/facts/pins/metaPins.ts')
const { MISTRAL_DISPLAY_PINS } = await import('../../src/models/facts/pins/mistralPins.ts')
const { MINIMAX_DISPLAY_PINS } = await import('../../src/models/facts/pins/minimaxPins.ts')
const { COHERE_DISPLAY_PINS } = await import('../../src/models/facts/pins/coherePins.ts')
const { GROQ_DISPLAY_PINS, groqQualifiedId } = await import('../../src/models/facts/pins/groqPins.ts')
const { CEREBRAS_DISPLAY_PINS, cerebrasQualifiedId } = await import('../../src/models/facts/pins/cerebrasPins.ts')
const { FIREWORKS_DISPLAY_PINS, fireworksQualifiedId } = await import('../../src/models/facts/pins/fireworksPins.ts')
const { BEDROCK_DISPLAY_PINS, bedrockQualifiedId } = await import('../../src/models/facts/pins/bedrockPins.ts')
const { QWEN_DISPLAY_PINS } = await import('../../src/models/facts/pins/qwenPins.ts')
const SPLASH = join(import.meta.dir, '..', '..', 'assets', 'splash', 'splash-core.mjs')

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const blockRange = (text, block) => {
  const m = new RegExp(`^${escapeRe(block.head)}\\n[\\s\\S]*?^${escapeRe(block.close)}$`, 'm').exec(text)
  return m === null ? null : { start: m.index, end: m.index + m[0].length }
}

function menuBlock() {
  const head = 'const MENU = ['
  const close = ']'
  const rows = STARTUP_MENU.map(row =>
    '  ' +
    JSON.stringify({
      env: row.env,
      label: row.label,
      group: row.group,
      summary: row.summary,
      detail: row.detail ?? null,
      defaultFollows: row.defaultFollows ?? null,
      warnWhenOn: row.warnWhenOn ?? null,
      choices: menuRowChoices(row).map(c => ({ v: c.value, l: c.label })),
    }) +
    ',',
  )
  return { head, close, text: `${head}\n${rows.join('\n')}\n${close}` }
}

function modelNamesBlock() {
  const head = 'const MODEL_NAMES = {'
  const close = '}'
  const names = {}
  for (const cfg of Object.values(ALL_MODEL_CONFIGS)) {
    const name = getMarketingNameForModel(cfg.firstParty)
    if (name) names[cfg.firstParty.toLowerCase()] = name
  }
  for (const pin of XAI_DISPLAY_PINS) {
    const id = pin.id.toLowerCase()
    if (names[id] === undefined) names[id] = pin.displayName
  }
  for (const pin of META_DISPLAY_PINS) names[pin.id.toLowerCase()] = pin.displayName
  names.muse = 'Muse'
  for (const pin of MISTRAL_DISPLAY_PINS) {
    names[pin.id.toLowerCase()] = pin.displayName
    for (const alias of pin.aliases) names[alias.toLowerCase()] = pin.displayName
  }
  names.mistral = 'Mistral'
  for (const pin of MINIMAX_DISPLAY_PINS) names[pin.id.toLowerCase()] = pin.displayName
  names.minimax = 'MiniMax'
  for (const pin of COHERE_DISPLAY_PINS) names[pin.id.toLowerCase()] = pin.displayName
  names.cohere = 'Cohere'
  for (const pin of GROQ_DISPLAY_PINS) names[groqQualifiedId(pin.id).toLowerCase()] = pin.displayName
  for (const pin of CEREBRAS_DISPLAY_PINS) names[cerebrasQualifiedId(pin.id).toLowerCase()] = pin.displayName
  for (const pin of FIREWORKS_DISPLAY_PINS) names[fireworksQualifiedId(pin.id).toLowerCase()] = pin.displayName
  for (const pin of BEDROCK_DISPLAY_PINS) names[bedrockQualifiedId(pin.id).toLowerCase()] = pin.displayName
  for (const pin of QWEN_DISPLAY_PINS) names[pin.id.toLowerCase()] = pin.displayName
  names.qwen = 'Qwen'
  const take = (id, name) => {
    const key = id.toLowerCase()
    if (names[key] === undefined) names[key] = name
  }
  for (const pin of DEEPSEEK_DISPLAY_PINS) take(pin.id, pin.displayName)
  for (const alias of DEEPSEEK_RETIRED_ALIASES.keys()) take(alias, deepseekDisplayName(alias))
  for (const pin of [...KIMI_DISPLAY_PINS, ...KIMI_PLAN_PINS]) take(pin.id, pin.displayName)
  for (const pin of GLM_DISPLAY_PINS) take(pin.id, pin.displayName)
  for (const alias of MODEL_ALIASES) {
    const bare = alias.replace(/\[1m\]$/i, '')
    if (names[bare]) continue
    names[bare] = getMarketingNameForModel(parseUserSpecifiedModel(bare)) ?? bare
  }
  const grokHead = XAI_DISPLAY_PINS[0]
  if (grokHead !== undefined && names.grok === undefined) names.grok = grokHead.displayName
  for (const [word, family] of [['deepseek', DEEPSEEK_DISPLAY_PINS], ['kimi', KIMI_DISPLAY_PINS], ['glm', GLM_DISPLAY_PINS]]) {
    const head = family[0]
    if (head !== undefined) take(word, head.displayName)
  }
  const rows = Object.entries(names).map(([id, l]) => `  ${JSON.stringify(id)}: ${JSON.stringify(l)},`)
  return { head, close, text: `${head}\n${rows.join('\n')}\n${close}` }
}

let src = readFileSync(SPLASH, 'utf8')
let drift = false
let changed = false

for (const block of [menuBlock(), modelNamesBlock()]) {
  const range = blockRange(src, block)
  if (range === null) {
    console.error(`bake-menu: declaration not found in ${SPLASH} — the splash must carry ${block.head} … ${block.close}`)
    process.exit(2)
  }
  const current = src.slice(range.start, range.end)
  if (current === block.text) continue
  drift = true
  if (!process.argv.includes('--check')) {
    src = src.slice(0, range.start) + block.text + src.slice(range.end)
    changed = true
  }
}

if (process.argv.includes('--check')) {
  if (!drift) {
    console.log('bake-menu --check: splash menu + model-name blocks match their owners')
    process.exit(0)
  }
  console.error('bake-menu --check: DRIFT — a src owner changed but the splash was not rebaked. Run: bun run scripts/splash/bake-menu.mjs')
  process.exit(1)
}

if (changed) {
  writeFileSync(SPLASH, src)
  console.log(`bake-menu: baked ${STARTUP_MENU.length} menu row(s) + the model-name table into ${SPLASH}`)
} else {
  console.log('bake-menu: already current')
}
registerGeneratedAsset(ROW)
