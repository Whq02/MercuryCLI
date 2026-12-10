#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '..', '..')
const BIN = join(REPO, 'dist', 'mercury.mjs')

let failures = 0
function check(name: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${!cond && detail ? ` — ${detail}` : ''}`)
}
const section = (s: string): void => console.log(`\n── ${s} ──`)
const HEALTH_AUTH_HINT = 'fix the auth rows in authChecks in src/platform/health/sections/auth.ts (status, evidence, fix text)'
const AUTH_STATUS_HINT = 'fix authStatus and routedProviderRows in src/commands/verbs/auth.ts (providers rows, routedProvider, exit code)'

const scratchHome = mkdtempSync(join(tmpdir(), 'auth-routed-home-'))
mkdirSync(join(scratchHome, '.mercury'), { recursive: true })

const SCRUB = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'MERCURY_OAUTH_TOKEN',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'ZAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'XAI_API_KEY',
  'XAI_MANAGEMENT_API_KEY',
  'MODEL_API_KEY',
  'META_API_KEY',
  'MOONSHOT_API_KEY',
  'OPENROUTER_API_KEY',
  'HF_TOKEN',
  'MERCURY_COMPAT_API_KEY',
  'MERCURY_LOCAL_API_KEY',
  'MERCURY_MODEL',
]

function run(verb: string[], env: Record<string, string>): { status: number; json: Record<string, unknown> | null; stdout: string; stderr: string } {
  const childEnv: Record<string, string | undefined> = {
    ...process.env,
    MERCURY_CONFIG_DIR: join(scratchHome, '.mercury'),
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_XAI_API_BASE: 'http://127.0.0.1:1/v1',
    MERCURY_XAI_MANAGEMENT_API_BASE: 'http://127.0.0.1:1',
    MERCURY_META_API_BASE: 'http://127.0.0.1:1/v1',
    MERCURY_ZEN_API_BASE: 'http://127.0.0.1:1/zen/v1',
    MERCURY_ZEN_GO_API_BASE: 'http://127.0.0.1:1/zen/go/v1',
  }
  for (const name of SCRUB) delete childEnv[name]
  Object.assign(childEnv, env)
  let stdout = ''
  let stderr = ''
  let status = 0
  try {
    stdout = execFileSync('node', [BIN, ...verb], {
      cwd: scratchHome,
      env: childEnv,
      encoding: 'utf8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (e: unknown) {
    const err = e as { status?: number; stdout?: string; stderr?: string }
    status = err.status ?? -1
    stdout = err.stdout ?? ''
    stderr = err.stderr ?? ''
  }
  let json: Record<string, unknown> | null = null
  try {
    json = JSON.parse(stdout) as Record<string, unknown>
  } catch {
    json = null
  }
  return { status, json, stdout, stderr }
}

type HealthCheck = { id: string; status: string; evidence?: string }
const checksOf = (json: Record<string, unknown> | null): HealthCheck[] => {
  const sections = (json?.sections ?? []) as Array<{ checks?: HealthCheck[] }>
  return sections.flatMap(s => s.checks ?? [])
}
const rowOf = (json: Record<string, unknown> | null, id: string): HealthCheck | undefined =>
  checksOf(json).find(c => c.id === id)

section('§1 engine-routed with its credential: Anthropic absence is info, exit 0')
{
  const r = run(['health', '--json'], {
    DEEPSEEK_API_KEY: 'fixture-deepseek-key',
    MERCURY_MODEL: 'deepseek-chat',
  })
  const anthropicRow = rowOf(r.json, 'auth-anthropic')
  const deepseekRow = rowOf(r.json, 'auth-deepseek')
  check('health --json parsed', r.json !== null, r.stdout.slice(0, 200))
  check('the Anthropic row reads info (absence is a fact, not a failure)', anthropicRow?.status === 'info', `${JSON.stringify(anthropicRow)}; ${HEALTH_AUTH_HINT}`)
  check('the routed DeepSeek row is present and not failing', deepseekRow !== undefined && deepseekRow.status !== 'fail', `${JSON.stringify(deepseekRow)}; ${HEALTH_AUTH_HINT}`)
  check('exit 0 (no FAULT from the unused lane)', r.status === 0, `status=${r.status} verdict=${String(r.json?.verdict)}; ${HEALTH_AUTH_HINT}, so an unused Anthropic lane cannot fail the report`)
}

section('§2 engine-routed with the engine credential MISSING: warn, caution, exit 0 — signed out is not a fault')
{
  const r = run(['health', '--json'], {
    ANTHROPIC_API_KEY: 'fixture-anthropic-key',
    MERCURY_MODEL: 'deepseek-chat',
  })
  const deepseekRow = rowOf(r.json, 'auth-deepseek')
  check('the routed family with no credential reads warn and says not signed in', deepseekRow?.status === 'warn' && (deepseekRow.evidence ?? '').startsWith('not signed in'), `${JSON.stringify(deepseekRow)}; ${HEALTH_AUTH_HINT}`)
  check('its fix names the way in', ((deepseekRow as { fix?: string } | undefined)?.fix ?? '').includes('/logins'), `${JSON.stringify(deepseekRow)}; ${HEALTH_AUTH_HINT}`)
  check('verdict caution, exit 0 (a missing sign-in never reads as a broken install)', r.status === 0 && String(r.json?.verdict ?? '') === 'caution', `status=${r.status} verdict=${String(r.json?.verdict)}; ${HEALTH_AUTH_HINT}, so a missing sign-in is warn and not fail`)
}

section('§3 no credential anywhere warns on auth-sign-in, not auth-anthropic; explicit Anthropic pin warns on auth-anthropic')
{
  const r = run(['health', '--json'], {})
  const signInRow = rowOf(r.json, 'auth-sign-in')
  const anthropicRow = rowOf(r.json, 'auth-anthropic')
  check('no credential anywhere: auth-sign-in reads warn saying no provider is signed in', signInRow?.status === 'warn' && (signInRow.evidence ?? '').includes('no provider is signed in'), `${JSON.stringify(signInRow)}; ${HEALTH_AUTH_HINT}`)
  check('no credential anywhere: unconfigured auth-anthropic reads info, not warn', anthropicRow?.status === 'info' && (anthropicRow.evidence ?? '').startsWith('absent'), `${JSON.stringify(anthropicRow)}; ${HEALTH_AUTH_HINT}`)
  check('its fix names /logins', ((signInRow as { fix?: string } | undefined)?.fix ?? '').includes('/logins'), `${JSON.stringify(signInRow)}; ${HEALTH_AUTH_HINT}`)
  check('…and the report exits 0 with verdict caution, never fault', r.status === 0 && String(r.json?.verdict ?? '') === 'caution', `status=${r.status} verdict=${String(r.json?.verdict)}; ${HEALTH_AUTH_HINT}, so a missing sign-in is warn and not fail`)
  const pinnedAnthropic = run(['health', '--json'], { MERCURY_MODEL: 'claude-opus-5-5' })
  const pinnedAnthropicRow = rowOf(pinnedAnthropic.json, 'auth-anthropic')
  check('explicit Anthropic pin with no credential: auth-anthropic reads warn and says not signed in', pinnedAnthropicRow?.status === 'warn' && (pinnedAnthropicRow.evidence ?? '').startsWith('not signed in'), `${JSON.stringify(pinnedAnthropicRow)}; ${HEALTH_AUTH_HINT}`)
  const localRow = rowOf(r.json, 'auth-local') as (HealthCheck & { fix?: string }) | undefined
  const localLane = ((r.json?.readiness ?? []) as Array<{ id: string; state: string; remedy?: string }>).find(row => row.id === 'engine:backend:local-chat')
  check("with no local server the local row's fix is the local road, /localsetup, and no account", localRow?.status === 'info' && localRow.fix === '/localsetup sets one up (Ollama, LM Studio, vLLM, llama.cpp).', `${JSON.stringify(localRow)}; ${HEALTH_AUTH_HINT}: the local row's fix is LOCAL_SETUP_WORDS of src/models/roads/local/localAccounts.ts`)
  check("…and the local lane's remedy names /localsetup first, then a server of your own", localLane?.state === 'unavailable' && localLane.remedy === '/localsetup sets one up (Ollama, LM Studio, vLLM, llama.cpp), or point MERCURY_LOCAL_BASE_URL at your server', `${JSON.stringify(localLane)}; fix backendRemedy in src/platform/health/readiness.ts`)
  const routedLocal = rowOf(run(['health', '--json'], { MERCURY_MODEL: 'local/qwen3.5-2b' }).json, 'auth-local') as (HealthCheck & { fix?: string }) | undefined
  check('a session that routes to a local model with no server reads warn, and its fix is the same road with no word of signing in', routedLocal?.status === 'warn' && routedLocal.fix === '/localsetup sets one up (Ollama, LM Studio, vLLM, llama.cpp).', `${JSON.stringify(routedLocal)}; ${HEALTH_AUTH_HINT}`)
  const usage = run(['usage'], { MERCURY_MODEL: 'local/qwen3.5-2b' })
  check("…and its evidence is what usage says of that session, 'no local server answering', with no word of signing in: there is nothing to sign in to", (routedLocal?.evidence ?? '').startsWith('no local server answering — ') && routedLocal!.evidence!.endsWith('(the session routes to local)') && !/sign/i.test(routedLocal!.evidence!) && usage.stdout.includes('local/qwen3.5-2b · no local server answering'), `${JSON.stringify({ evidence: routedLocal?.evidence, usage: usage.stdout.slice(0, 200) })}; ${HEALTH_AUTH_HINT}: the words are LOCAL_NO_SERVER_ANSWERING of src/models/roads/local/localAccounts.ts, which usageLead in src/screen/settings/usageLine.ts says too`)
  const ok = run(['health', '--json'], { ANTHROPIC_API_KEY: 'fixture-anthropic-key' })
  const okRow = rowOf(ok.json, 'auth-anthropic')
  check('anthropic-routed with the credential: the row is ok', okRow?.status === 'ok', `${JSON.stringify(okRow)}; ${HEALTH_AUTH_HINT}`)
}

section('§4 auth status --json: per-family rows, frozen fields, routed exit')
{
  const engineRouted = run(['auth', 'status', '--json'], {
    CI: 'true',
    DEEPSEEK_API_KEY: 'fixture-deepseek-key',
    MERCURY_MODEL: 'deepseek-chat',
  })
  check('stdout is JSON-only', engineRouted.json !== null, `stdout: ${engineRouted.stdout.slice(0, 120)} · stderr: ${engineRouted.stderr.slice(0, 200)}; ${AUTH_STATUS_HINT}, and print nothing but the JSON payload with --json`)
  const providers = (engineRouted.json?.providers ?? []) as Array<{ id: string; kind: string; source: string; present: boolean }>
  check('one row per declared family (twenty-six including Anthropic)', providers.length === 26 && ['xai', 'meta', 'mistral', 'nous', 'zen', 'minimax', 'together', 'cohere', 'groq', 'melious', 'orcarouter', 'cerebras', 'fireworks', 'qwen', 'devin', 'bedrock'].every(id => providers.some(provider => provider.id === id)), `${String(providers.length)} rows; ${AUTH_STATUS_HINT}`)
  check(
    'each row carries id, kind, source, present — and no value is secret-shaped',
    providers.every(p => typeof p.id === 'string' && typeof p.kind === 'string' && typeof p.source === 'string' && typeof p.present === 'boolean') &&
      !engineRouted.stdout.includes('fixture-deepseek-key'),
    `${AUTH_STATUS_HINT}; every row needs string id, kind, source and boolean present, and the key value must never be printed`,
  )
  check('the routed family is named', engineRouted.json?.routedProvider === 'deepseek', `${String(engineRouted.json?.routedProvider)}; ${AUTH_STATUS_HINT}`)
  check('the DeepSeek row reads present', providers.find(p => p.id === 'deepseek')?.present === true, `${AUTH_STATUS_HINT}; DEEPSEEK_API_KEY is set in this run`)
  check('the frozen Anthropic fields are retained, and no constant provider field rides beside them', 'loggedIn' in (engineRouted.json ?? {}) && 'authMethod' in (engineRouted.json ?? {}) && !('apiProvider' in (engineRouted.json ?? {})), `${AUTH_STATUS_HINT}; keep loggedIn and authMethod and do not add apiProvider`)
  check('the exit answers for the ROUTED family (present ⇒ 0, Anthropic ladder empty or not)', engineRouted.status === 0, `status=${engineRouted.status}; ${AUTH_STATUS_HINT}`)

  const engineMissing = run(['auth', 'status', '--json'], {
    ANTHROPIC_API_KEY: 'fixture-anthropic-key',
    MERCURY_MODEL: 'deepseek-chat',
  })
  check('engine-routed with the credential missing exits 1', engineMissing.status === 1, `status=${engineMissing.status}; ${AUTH_STATUS_HINT}`)
  check('…while the Anthropic ladder still reports loggedIn true (frozen field, unchanged meaning)', engineMissing.json?.loggedIn === true, `${AUTH_STATUS_HINT}; loggedIn must still follow the Anthropic credential`)

  const anthropicDefault = run(['auth', 'status', '--json'], { ANTHROPIC_API_KEY: 'fixture-anthropic-key' })
  check('the Anthropic-routed default exits 0 exactly as before', anthropicDefault.status === 0 && anthropicDefault.json?.loggedIn === true, `status=${anthropicDefault.status}; ${AUTH_STATUS_HINT}`)
}

for (const lane of [
  { family: 'xai', model: 'grok-4.7', key: 'XAI_API_KEY' },
  { family: 'meta', model: 'muse-spark-1.3', key: 'MODEL_API_KEY' },
]) {
  const key = `fixture-${lane.family}-key`
  for (const present of [true, false]) {
    const env = { MERCURY_MODEL: lane.model, ...(present ? { [lane.key]: key } : { ANTHROPIC_API_KEY: 'fixture-anthropic-key' }) }
    const health = run(['health', '--json'], env)
    const row = rowOf(health.json, `auth-${lane.family}`)
    check(`${lane.family}: health follows its own ${present ? 'present' : 'missing'} credential`, row !== undefined && health.status === 0 && (present ? row.status !== 'fail' && row.status !== 'warn' : row.status === 'warn' && (row.evidence ?? '').startsWith('not signed in')), `${JSON.stringify({ row, exit: health.status })}; ${HEALTH_AUTH_HINT}`)
    const auth = run(['auth', 'status', '--json'], { ...env, CI: 'true' })
    const providers = (auth.json?.providers ?? []) as Array<{ id: string; present: boolean }>
    check(`${lane.family}: auth status names the routed family and its own presence`, auth.json?.routedProvider === lane.family && providers.find(provider => provider.id === lane.family)?.present === present && auth.status === (present ? 0 : 1), `${auth.stdout}; ${AUTH_STATUS_HINT}`)
    check(`${lane.family}: neither machine surface reveals the fixture credential`, !health.stdout.includes(key) && !auth.stdout.includes(key), `a credential value is printed; ${HEALTH_AUTH_HINT} and ${AUTH_STATUS_HINT}`)
  }
}

rmSync(scratchHome, { recursive: true, force: true })
console.log('\n' + '='.repeat(60))
if (failures > 0) {
  console.log(`❌ prove-slow-auth-routed-verdict — ${failures} check(s) failed`)
  process.exit(1)
}
console.log('✅ prove-slow-auth-routed-verdict — all checks pass')
process.exit(0)
