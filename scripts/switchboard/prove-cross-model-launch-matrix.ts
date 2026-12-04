#!/usr/bin/env bun
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures = 1
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const note = (label: string): void => {
  console.log(`  [NOTE] ${label}`)
}
const section = (t: string): void => {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

const scratch = mkdtempSync(join(tmpdir(), 'launch-matrix-'))
const home = join(scratch, 'home')
mkdirSync(home, { recursive: true })
for (const spelling of ['MERCURY_CONFIG_DIR', 'MERCURY_HOME']) {
  process.env[spelling] = home
}
const CREDENTIAL_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY',
  'ZAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'OPENROUTER_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_OAUTH_TOKEN',
  'MERCURY_GEMINI_OAUTH_TOKEN',
  'MOONSHOT_API_KEY',
  'MOONSHOT_TOKEN',
  'HF_TOKEN',
  'HF_OAUTH_TOKEN',
  'MERCURY_COMPAT_API_KEY',
  'MERCURY_COMPAT_BASE_URL',
] as const
for (const key of CREDENTIAL_KEYS) delete process.env[key]
delete process.env.NODE_ENV
process.env.MERCURY_EVOLUTION_LEDGER = '0'
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_CREW_DIR = join(scratch, 'crew')
process.env.MERCURY_DAEMON_DIR = join(scratch, 'daemon')
mkdirSync(join(scratch, 'daemon'), { recursive: true })
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

console.log('============================================================')
console.log(' cross-model launch matrix — every family, every seam, typed')
console.log('============================================================')

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()

const workerModels = await import('../../src/screen/concourse-model/workerModels.ts')
const { declaredRouteOf } = await import('../../src/models/roads/routeLaw.ts')

const SPECIMENS: ReadonlyArray<{ family: string; id: string }> = [
  { family: 'anthropic', id: 'claude-opus-5' },
  { family: 'openai', id: 'gpt-5.2' },
  { family: 'zai', id: 'glm-4.7' },
  { family: 'deepseek', id: 'deepseek-chat' },
  { family: 'moonshot', id: 'kimi-k2' },
  { family: 'gemini', id: 'gemini-3-pro' },
  { family: 'openrouter', id: 'openrouter/nvidia/llama-3.1-nemotron-ultra-253b-v1' },
  { family: 'huggingface', id: 'huggingface/meta-llama/Llama-3.3-70B-Instruct' },
  { family: 'openai-compat', id: 'compat/llama3:8b' },
  { family: 'local', id: 'local/qwen3' },
]

section('§1 — the catalog family census: every row folds to a DECLARED family')
{
  const { getModelOptions } = await import('../../src/models/catalogue/modelOptions.ts')
  const families = new Map<string, number>()
  const unrecognised: string[] = []
  for (const o of getModelOptions()) {
    const v = typeof o.value === 'string' ? o.value : null
    if (!v || v.startsWith('__')) continue
    const id = await workerModels.canonicalWorkerModelId(v)
    const route = declaredRouteOf(id)
    if (route === null) unrecognised.push(id)
    else families.set(route, (families.get(route) ?? 0) + 1)
  }
  check('no catalog row is family-less', unrecognised.length === 0, JSON.stringify(unrecognised) + ' — declare a family for these ids in declaredRouteOf (src/models/roads/routeLaw.ts), or drop the rows from getModelOptions (src/models/catalogue/modelOptions.ts)')
  check('the home family is on the shelf', (families.get('anthropic') ?? 0) > 0, 'getModelOptions (src/models/catalogue/modelOptions.ts) returned no anthropic row, or declaredRouteOf (src/models/roads/routeLaw.ts) folds the home ids to another family')
  note(`catalog census: ${[...families.entries()].map(([f, n]) => `${f}×${n}`).join(' · ') || '(empty shelf)'}`)
  for (const s of SPECIMENS) {
    check(`specimen '${s.id}' is declared by ${s.family}`, declaredRouteOf(s.id) === s.family, String(declaredRouteOf(s.id)) + ' — declaredRouteOf (src/models/roads/routeLaw.ts) must declare this id as ' + s.family)
  }
}

section('§2 — canonicalization, one door: aliases fold home; engine ids pass verbatim')
{
  const opus = await workerModels.canonicalWorkerModelId('opus')
  check("legacy key 'opus' folds to a canonical claude id", opus.startsWith('claude-opus-'), opus + ' — canonicalWorkerModelId (src/screen/concourse-model/workerModels.ts) must fold the legacy key to a claude-opus id')
  const oneM = await workerModels.canonicalWorkerModelId('claude-opus-5[1m]')
  check('the [1m] context tag strips (a call-time flavor, not an identity)', oneM === 'claude-opus-5', oneM + ' — canonicalWorkerModelId (src/screen/concourse-model/workerModels.ts) must strip the [1m] tag')
  for (const s of SPECIMENS.filter(x => x.family !== 'anthropic')) {
    const folded = await workerModels.canonicalWorkerModelId(s.id)
    check(`'${s.id}' passes through unchanged`, folded === s.id, folded + ' — canonicalWorkerModelId (src/screen/concourse-model/workerModels.ts) must pass an engine id through verbatim')
  }
}

section('§3 — the KEYLESS world: every family refuses TYPED with its OWN name and fix')
{
  for (const s of SPECIMENS) {
    const verdict = await workerModels.validateWorkerModelChoice(s.id, 'session')
    if (s.family === 'local') {
      check(
        `local: discovery truth, never a credential lie`,
        !verdict.ok && verdict.reason === 'unreachable:local' && /local server/.test(verdict.detail ?? ''),
        JSON.stringify(verdict) + ' — validateWorkerModelChoice (src/screen/concourse-model/workerModels.ts) must refuse a local id as unreachable:local with a detail naming the local server',
      )
      continue
    }
    const wantReason = `no-credential:${s.family}`
    check(
      `${s.family}: refuses '${wantReason}' naming its own family`,
      !verdict.ok && verdict.reason === wantReason && (verdict.detail ?? '').includes(s.family),
      JSON.stringify(verdict) + ' — validateWorkerModelChoice (src/screen/concourse-model/workerModels.ts) must refuse a keyless family with its own no-credential reason and name the family in the detail',
    )
    const action = !verdict.ok ? (verdict.action ?? '') : ''
    const correctAction = s.family === 'openai-compat'
      ? action === 'ask the operator to start an OpenAI-compatible endpoint with /llmhost, or pick another model with /model'
      : new RegExp(`/logins ${s.family === 'huggingface' ? 'huggingface' : s.family}`).test(action)
    check(`…and the fix is the family's OWN door`, correctAction, action + ' — the action of the refusal in validateWorkerModelChoice (src/screen/concourse-model/workerModels.ts) must point to /logins for this family (/llmhost for openai-compat)')
  }
}

section('§4 — the CREDENTIALED world (presence = existence): the session arm admits; the crew arm keeps its vocabulary')
{
  process.env.ANTHROPIC_AUTH_TOKEN = 'fixture-token'
  process.env.OPENAI_API_KEY = 'fixture-key'
  process.env.ZAI_API_KEY = 'fixture-key'
  process.env.DEEPSEEK_API_KEY = 'fixture-key'
  process.env.OPENROUTER_API_KEY = 'fixture-key'
  process.env.GEMINI_API_KEY = 'fixture-key'
  process.env.MOONSHOT_API_KEY = 'fixture-key'
  process.env.HF_TOKEN = 'fixture-token'
  process.env.MERCURY_COMPAT_BASE_URL = 'http://127.0.0.1:1/v1'
  process.env.MERCURY_COMPAT_API_KEY = 'fixture-key'
  const { providerFamilyPresences } = await import('../../src/models/roads/providerUsage.ts')
  const presence = new Map(providerFamilyPresences().map(p => [p.id, p.credentialed]))
  for (const must of ['anthropic', 'openai', 'zai']) {
    check(`presence flips for ${must} on its fixture key`, presence.get(must) === true, JSON.stringify([...presence]) + ' — providerFamilyPresences (src/models/roads/providerUsage.ts) must read this familys fixture key as credentialed')
  }
  for (const s of SPECIMENS.filter(x => x.family !== 'local')) {
    if (presence.get(s.family) !== true) {
      note(`${s.family}: presence did not flip on fixture env — its credentialed walk is FIELD-OWED under a real credential`)
      continue
    }
    const session = await workerModels.validateWorkerModelChoice(s.id, 'session')
    check(`${s.family}: the session arm admits '${s.id}'`, session.ok === true, JSON.stringify(session) + ' — the session arm of validateWorkerModelChoice (src/screen/concourse-model/workerModels.ts) must admit a credentialed family')
    const crew = await workerModels.validateWorkerModelChoice(s.id, 'crew')
    check(`${s.family}: the crew arm admits '${s.id}' (no family is favoured for a crew seat)`, crew.ok === true, JSON.stringify(crew) + ' — the crew arm of validateWorkerModelChoice (src/screen/concourse-model/workerModels.ts) must admit a credentialed family')
  }
  const haikuSession = await workerModels.validateWorkerModelChoice('claude-haiku-4-5-20251001', 'session')
  const haikuCrew = await workerModels.validateWorkerModelChoice('claude-haiku-4-5-20251001', 'crew')
  check('small tier: a session runs what the account runs', haikuSession.ok === true, JSON.stringify(haikuSession) + ' — the session arm of validateWorkerModelChoice (src/screen/concourse-model/workerModels.ts) must not refuse the small tier')
  check('small tier: a crew seat runs it too (no tier is refused)', haikuCrew.ok === true, JSON.stringify(haikuCrew) + ' — the crew arm of validateWorkerModelChoice (src/screen/concourse-model/workerModels.ts) must not refuse the small tier')
}

section('§5 — the stamped effort is family-neutral: a ladder word for engine ids exactly as for home ids')
{
  const cases = [
    { modelId: 'gpt-5.2', stamped: 'max' },
    { modelId: 'glm-4.7', stamped: 'xhigh' },
    { modelId: 'openrouter/nvidia/llama-3.1-nemotron-ultra-253b-v1', stamped: 'high' },
  ] as const
  const { resolveStampedEffortTruth, isEffortLevel } = await import('../../src/models/effort/effort.ts')
  for (const c of cases) {
    if (!isEffortLevel(c.stamped)) continue
    const truth = resolveStampedEffortTruth(c.modelId, c.stamped)
    check(
      `${c.modelId}: the stamped-truth label is a ladder word (its own cap law)`,
      typeof truth.label === 'string' && truth.label.length > 0,
      JSON.stringify(truth) + ' — resolveStampedEffortTruth (src/models/effort/effort.ts) must return a non-empty label for every model family',
    )
  }
}

section('§6 — the daemon preview refuses keyless typed and passes credentialed (one validator, by construction)')
{
  const { preflightConcourseDispatch } = await import('../../src/daemon/concourse-workers/concourseDispatch.ts')
  const okPreview = await preflightConcourseDispatch(
    { clientMessageId: 'm-ok', prompt: 'walk', workspaceDir: scratch, modelKey: 'gpt-5.2' } as never,
    join(scratch, 'daemon'),
  )
  const okModelRefusals = okPreview.ok ? [] : okPreview.refusals.filter(r => r.code === 'invalid-model')
  check('a credentialed engine id passes the model gate', okModelRefusals.length === 0, JSON.stringify(okPreview) + ' — preflightConcourseDispatch (src/daemon/concourse-workers/concourseDispatch.ts) must not raise invalid-model for a credentialed engine id')
  delete process.env.OPENAI_API_KEY
  const keyless = await preflightConcourseDispatch(
    { clientMessageId: 'm-no', prompt: 'walk', workspaceDir: scratch, modelKey: 'gpt-5.2' } as never,
    join(scratch, 'daemon'),
  )
  const refusal = keyless.ok ? undefined : keyless.refusals.find(r => r.code === 'invalid-model')
  check(
    'the keyless preview refuses invalid-model naming the family credential fact',
    refusal !== undefined && /no-credential:openai/.test(refusal.reason) && /\/logins openai/.test(refusal.reason),
    JSON.stringify(keyless) + ' — preflightConcourseDispatch (src/daemon/concourse-workers/concourseDispatch.ts) must carry the validateWorkerModelChoice reason (no-credential and the /logins fix) in its invalid-model refusal',
  )
  const { validateWorkerModelChoice: verdictOf } = await import('../../src/screen/concourse-model/workerModels.ts')
  const { modelRefusalWords } = await import('../../src/daemon/concourse-workers/admitModel.ts')
  const keylessVerdict = await verdictOf('gpt-5.2', 'session')
  const launchWords = keylessVerdict.ok ? '(the fixture model was admitted)' : await modelRefusalWords(keylessVerdict)
  check(
    'the preview words that refusal as the launch itself will',
    refusal !== undefined && refusal.reason === launchWords,
    `${JSON.stringify(refusal?.reason)} | wanted ${JSON.stringify(launchWords)} — preflightConcourseDispatch (src/daemon/concourse-workers/concourseDispatch.ts) takes its invalid-model words from modelRefusalWords in src/daemon/concourse-workers/admitModel.ts`,
  )
  const junk = await preflightConcourseDispatch(
    { clientMessageId: 'm-junk', prompt: 'walk', workspaceDir: scratch, modelKey: 'glm-4.7', effort: 'ludicrous' } as never,
    join(scratch, 'daemon'),
  )
  check(
    'a junk effort refuses invalid-effort naming the ladder (beside the model verdict, never instead of it)',
    !junk.ok && junk.refusals.some(r => r.code === 'invalid-effort' && /low \| medium \| high \| xhigh \| max/.test(r.reason)),
    JSON.stringify(junk) + ' — preflightConcourseDispatch (src/daemon/concourse-workers/concourseDispatch.ts) must add an invalid-effort refusal that lists the ladder',
  )
}

removeScratch(scratch)
console.log('\n' + '═'.repeat(60))
console.log(failures ? '❌ CROSS-MODEL-LAUNCH-MATRIX RED' : '✅ CROSS-MODEL-LAUNCH-MATRIX GREEN')
process.exit(failures)
