#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const scratch = mkdtempSync(join(tmpdir(), 'splash-key-lane-rows-'))
for (const spelling of ['MERCURY_CONFIG_DIR', 'MERCURY_HOME']) process.env[spelling] = scratch
for (const key of ['MERCURY_MODEL', 'MERCURY_DEFAULT_OPUS_MODEL', 'MERCURY_DEFAULT_SONNET_MODEL', 'MERCURY_DEFAULT_FABLE_MODEL', 'MERCURY_DEFAULT_HAIKU_MODEL', 'MERCURY_DISABLE_1M_CONTEXT', 'XAI_API_KEY', 'DEEPSEEK_API_KEY', 'MOONSHOT_API_KEY', 'ZAI_API_KEY']) delete process.env[key]
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'

const ROOT = join(import.meta.dir, '..', '..')
const CORE = join(ROOT, 'assets', 'splash', 'splash-core.mjs')
const SPLASH = join(ROOT, 'assets', 'splash', 'mercury-splash.mjs')
const splashSrc = readFileSync(SPLASH, 'utf8')

let failures = 0
function check(label: string, cond: boolean, detail?: string): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}${!cond ? ' — to fix: change the pin rows in the owner table (src/models/facts/pins/deepseekPins.ts, src/models/facts/pins/kimiPins.ts or GLM_STATIC_CATALOGUE in src/models/roads/zai/zaiAdapter.ts), then run node scripts/splash/bake-menu.mjs to rebake the MODEL_NAMES block in assets/splash/splash-core.mjs; a label failure in section 3 reads computeModelLabel in assets/splash/mercury-splash.mjs' : ''}`)
}
function section(title: string): void {
  console.log(`\n${title}`)
}

interface Pin {
  id: string
  displayName: string
}
interface Family {
  word: string
  label: string
  shape: RegExp
  owner: string
  pins: Pin[]
  head: Pin | undefined
}

const { DEEPSEEK_DISPLAY_PINS, DEEPSEEK_RETIRED_ALIASES, deepseekDisplayName } = await import('../../src/models/facts/pins/deepseekPins.ts')
const { KIMI_DISPLAY_PINS, KIMI_PLAN_PINS } = await import('../../src/models/facts/pins/kimiPins.ts')
const { GLM_STATIC_CATALOGUE } = await import('../../src/models/roads/zai/zaiAdapter.ts')
const glmPins: Pin[] = GLM_STATIC_CATALOGUE.map(entry => ({ id: entry.id, displayName: entry.displayLabel }))
const deepseekRetired: Pin[] = [...DEEPSEEK_RETIRED_ALIASES.keys()].map(id => ({ id, displayName: deepseekDisplayName(id) }))
const FAMILIES: Family[] = [
  { word: 'deepseek', label: 'DeepSeek', shape: /^deepseek-/, owner: 'src/models/facts/pins/deepseekPins.ts', pins: [...DEEPSEEK_DISPLAY_PINS, ...deepseekRetired], head: DEEPSEEK_DISPLAY_PINS[0] },
  { word: 'kimi', label: 'Kimi', shape: /^(?:kimi-|k3(?:[.-]|$))/, owner: 'src/models/facts/pins/kimiPins.ts', pins: [...KIMI_DISPLAY_PINS, ...KIMI_PLAN_PINS], head: KIMI_DISPLAY_PINS[0] },
  { word: 'glm', label: 'GLM', shape: /^glm-/, owner: 'src/models/roads/zai/zaiAdapter.ts', pins: glmPins, head: glmPins[0] },
]

section('§0 the owners: each family\'s pin table names the rows the splash bakes')
for (const family of FAMILIES) {
  check(`the ${family.label} table carries at least one row with a head`, family.pins.length > 0 && family.head !== undefined, family.owner)
  check(`every ${family.label} row is a ${family.word} id with a display name`, family.pins.every(pin => family.shape.test(pin.id.toLowerCase()) && pin.displayName.trim() !== ''), family.pins.map(pin => pin.id).join(','))
  check(`the ${family.label} ids are distinct`, new Set(family.pins.map(pin => pin.id.toLowerCase())).size === family.pins.length)
}
check('the retired DeepSeek spelling names its successor\'s words', deepseekRetired.length > 0 && deepseekRetired.every(pin => DEEPSEEK_DISPLAY_PINS.some(current => current.displayName === pin.displayName)), deepseekRetired.map(pin => `${pin.id}=${pin.displayName}`).join(','))
check('the Kimi plan rows ride the plan\'s own ids', KIMI_PLAN_PINS.length > 0 && KIMI_PLAN_PINS.every(pin => /^k3/.test(pin.id)), KIMI_PLAN_PINS.map(pin => pin.id).join(','))

section("§2 the core's exported table agrees with the owners")
{
  const { MODEL_NAMES } = (await import(CORE)) as { MODEL_NAMES: Record<string, string> }
  for (const family of FAMILIES) {
    for (const pin of family.pins) {
      check(`the export names ${pin.id} "${pin.displayName}"`, MODEL_NAMES[pin.id.toLowerCase()] === pin.displayName, String(MODEL_NAMES[pin.id.toLowerCase()]))
    }
    check(`the export's "${family.word}" is the newest ${family.label} row's name`, family.head !== undefined && MODEL_NAMES[family.word] === family.head.displayName, String(MODEL_NAMES[family.word]))
  }
  check('the export keeps prototype names out (a settings value of "constructor" renders raw)', !Object.hasOwn(MODEL_NAMES, 'constructor'))
}

section("§3 the strip's own label law, run from the splash's source against the baked table")
{
  const fn = /function computeModelLabel\(\) \{[\s\S]*?\n\}/.exec(splashSrc)?.[0]
  check('computeModelLabel is in the splash source', fn !== undefined)
  const { MODEL_NAMES } = (await import(CORE)) as { MODEL_NAMES: Record<string, string> }
  const home = join(scratch, 'strip-home')
  mkdirSync(home, { recursive: true })
  const label = (model: string): string => {
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ engine: { model } }))
    const factory = new Function('readJson', 'join', 'CONFIG_HOME', 'MODEL_NAMES', `${fn}\nreturn computeModelLabel()`) as (a: (path: string) => unknown, b: typeof join, c: string, d: Record<string, string>) => string
    return factory((path: string) => JSON.parse(readFileSync(path, 'utf8')), join, home, MODEL_NAMES)
  }
  for (const family of FAMILIES) {
    const head = family.head
    if (head === undefined) continue
    check(`a settings pin of ${head.id} paints "${head.displayName}"`, label(head.id) === head.displayName, label(head.id))
    check(`a settings pin of "${family.word}" paints the newest row: "${head.displayName}"`, label(family.word) === head.displayName, label(family.word))
    check(`a settings pin of ${head.id.toUpperCase()} folds to the row`, label(head.id.toUpperCase()) === head.displayName, label(head.id.toUpperCase()))
    check(`an unknown ${family.word} id still paints raw`, label(`${family.word}-0.1-stub`) === `${family.word}-0.1-stub`, label(`${family.word}-0.1-stub`))
  }
  for (const pin of deepseekRetired) check(`a settings pin of the retired ${pin.id} paints its successor's words: "${pin.displayName}"`, label(pin.id) === pin.displayName, label(pin.id))
  for (const pin of KIMI_PLAN_PINS) check(`a settings pin of the plan's ${pin.id} paints "${pin.displayName}"`, label(pin.id) === pin.displayName, label(pin.id))
  check('a settings pin of claude-sonnet-5-5 still paints "Sonnet 5.5"', label('claude-sonnet-5-5') === 'Sonnet 5.5', label('claude-sonnet-5-5'))
  check('a settings pin of grok-4.7 still paints "Grok 4.7"', label('grok-4.7') === 'Grok 4.7', label('grok-4.7'))
}

rmSync(scratch, { recursive: true, force: true })
console.log('\n' + '='.repeat(60))
if (failures > 0) {
  console.log(` FAIL — ${failures} splash DeepSeek/Kimi/GLM row check(s) failed`)
  process.exit(1)
}
console.log(' ALL SPLASH DEEPSEEK/KIMI/GLM ROW PROOFS PASS')
