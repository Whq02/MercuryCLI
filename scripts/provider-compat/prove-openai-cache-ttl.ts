#!/usr/bin/env bun
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const WHERE =
  'opt-in 12h OpenAI prefix breakpoint is configured by routing.openai.promptCacheTtl in src/platform/settings/settingsSchema.ts and placed on input[0] developer input_text by openaiSystemText.ts + responsesBridge.ts + prepareTurn.ts (GPT-5.6+ API key only; default 30m sends no breakpoint)'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

const sha = (value: unknown): string => createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex').slice(0, 16)

type ContentBlock = { type?: string; text?: string; prompt_cache_breakpoint?: { mode?: string; ttl?: string } }
type InputItem = { type?: string; role?: string; content?: ContentBlock[] }
type Body = { model?: string; instructions?: string; tools?: unknown[]; input?: InputItem[]; prompt_cache_options?: unknown }

const captured: Array<{ tag: string; body: Body }> = []
let currentTag = ''

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    const path = new URL(request.url).pathname
    if (request.method === 'GET') {
      return Response.json({
        data: ['gpt-6-sol', 'gpt-5.6-sol', 'gpt-5.4'].map(id => ({
          id,
          supported_reasoning_levels: ['low', 'medium', 'high'],
          visibility: 'list',
          supported_in_api: true,
          context_window: 1_050_000,
        })),
      })
    }
    const raw = await request.text()
    if (raw.includes(HANDOFF_ASK_MARK)) return Response.json({ error: { message: 'no handoff' } }, { status: 400 })
    const body = JSON.parse(raw) as Body
    captured.push({ tag: currentTag, body })
    const id = `resp_${randomUUID()}`
    const events = [
      { type: 'response.created', response: { id, model: body.model } },
      { type: 'response.output_text.delta', delta: 'OK' },
      { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] } },
      { type: 'response.completed', response: { id, model: body.model, usage: { input_tokens: 200, output_tokens: 4 } } },
    ]
    return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
  },
})

const root = realpathSync(mkdtempSync(join(tmpdir(), 'openai-cache-ttl-')))
const project = join(root, 'project')
mkdirSync(project, { recursive: true })
writeFileSync(join(project, 'README.md'), '# OpenAI 12h TTL proof\n')

async function runOne(
  tag: string,
  home: string,
  model: string,
  ttlSetting: '30m' | '12h' | undefined,
  mode: 'api-key' | 'chatgpt-subscription' = 'api-key',
): Promise<number> {
  currentTag = tag
  mkdirSync(home, { recursive: true })
  seedFirstRun(home, [project])
  if (ttlSetting !== undefined) {
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ routing: { openai: { promptCacheTtl: ttlSetting } } }))
  }
  if (mode === 'chatgpt-subscription') {
    writeFileSync(
      join(home, '.openai-auth.json'),
      JSON.stringify({
        version: 1,
        preferredSource: 'chatgpt-subscription',
        tokens: {
          idToken: 'proof-id-token-not-real',
          accessToken: 'proof-access-token-not-real',
          refreshToken: 'proof-refresh-token-not-real',
          planType: 'plus',
          accessTokenExpiresAtMs: Date.now() + 24 * 3600_000,
        },
      }),
      { mode: 0o600 },
    )
  }
  const node = nodeBinPath()
  const child = Bun.spawn([node, builtDist(), 'run', '--model', model, '--format', 'rows', 'Say OK.'], {
    cwd: project,
    env: {
      PATH: `/usr/bin:/bin:${dirname(node)}`,
      HOME: root,
      TERM: 'dumb',
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      TMPDIR: tmpdir(),
      ...(mode === 'api-key'
        ? { OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/v1` }
        : { MERCURY_OPENAI_CHATGPT_BASE: `http://127.0.0.1:${server.port}/backend-api/codex` }),
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return child.exited
}

try {
  console.log('\n1. Default (unset) and explicit 30m on gpt-6-sol API key: no explicit breakpoint sent')
  const rcDefault = await runOne('default-6', join(root, 'h-def'), 'gpt-6-sol', undefined)
  const rc30m = await runOne('30m-6', join(root, 'h-30m'), 'gpt-6-sol', '30m')
  check('default and 30m runs exit 0', rcDefault === 0 && rc30m === 0, JSON.stringify({ rcDefault, rc30m }))
  const bDef = captured.find(r => r.tag === 'default-6')?.body
  const b30 = captured.find(r => r.tag === '30m-6')?.body
  check('default sends no prompt_cache_breakpoint or prompt_cache_options', bDef !== undefined && !JSON.stringify(bDef).includes('prompt_cache_breakpoint') && bDef.prompt_cache_options === undefined)
  check('explicit 30m sends no prompt_cache_breakpoint or prompt_cache_options', b30 !== undefined && !JSON.stringify(b30).includes('prompt_cache_breakpoint') && b30.prompt_cache_options === undefined)

  console.log('\n2. Opt-in 12h on gpt-6-sol (two sessions) and gpt-5.6-sol API key')
  const h12 = join(root, 'h-12h')
  const rc12a = await runOne('12h-6-s1', h12, 'gpt-6-sol', '12h')
  const rc12b = await runOne('12h-6-s2', h12, 'gpt-6-sol', '12h')
  const rc56 = await runOne('12h-56', join(root, 'h-56'), 'gpt-5.6-sol', '12h')
  check('12h runs on gpt-6-sol (s1, s2) and gpt-5.6-sol exit 0', rc12a === 0 && rc12b === 0 && rc56 === 0, JSON.stringify({ rc12a, rc12b, rc56 }))
  const b12a = captured.find(r => r.tag === '12h-6-s1')?.body
  const b12b = captured.find(r => r.tag === '12h-6-s2')?.body
  const b56 = captured.find(r => r.tag === '12h-56')?.body
  if (b12a && b12b && b56) {
    const dev0a = b12a.input?.[0]
    const dev1a = b12a.input?.[1]
    const bpA = dev0a?.content?.[0]?.prompt_cache_breakpoint
    const bp56 = b56.input?.[0]?.content?.[0]?.prompt_cache_breakpoint
    check(
      'gpt-6-sol 12h places shared prefix in input[0] developer with prompt_cache_breakpoint { mode: explicit, ttl: 12h } and omits instructions',
      dev0a?.role === 'developer' && bpA?.mode === 'explicit' && bpA?.ttl === '12h' && (b12a.instructions === undefined || b12a.instructions === ''),
      JSON.stringify({ role0: dev0a?.role, bpA, hasInstr: Boolean(b12a.instructions) }),
    )
    check(
      'gpt-6-sol 12h places session facts in input[1] developer WITHOUT a 12h breakpoint',
      dev1a?.role === 'developer' && dev1a?.content?.[0]?.prompt_cache_breakpoint === undefined && String(dev1a?.content?.[0]?.text ?? '').includes('Scratchpad directory:'),
      JSON.stringify({ role1: dev1a?.role, bp1: dev1a?.content?.[0]?.prompt_cache_breakpoint }),
    )
    check(
      'gpt-6-sol 12h keeps tools and input[0] byte-identical across two sessions',
      sha(b12a.tools) === sha(b12b.tools) && sha(b12a.input?.[0]) === sha(b12b.input?.[0]),
      JSON.stringify({ t1: sha(b12a.tools), t2: sha(b12b.tools), d1: sha(b12a.input?.[0]), d2: sha(b12b.input?.[0]) }),
    )
    check(
      'gpt-5.6-sol 12h also places prompt_cache_breakpoint { mode: explicit, ttl: 12h } on input[0] developer',
      b56.input?.[0]?.role === 'developer' && bp56?.mode === 'explicit' && bp56?.ttl === '12h',
      JSON.stringify({ role0: b56.input?.[0]?.role, bp56 }),
    )
  }

  console.log('\n3. Opt-in 12h on gpt-5.4 (below 5.6 floor) and ChatGPT sign-in: never sends breakpoint')
  const rc54 = await runOne('12h-54', join(root, 'h-54'), 'gpt-5.4', '12h')
  const rcSub = await runOne('12h-sub', join(root, 'h-sub'), 'gpt-6-sol', '12h', 'chatgpt-subscription')
  check('gpt-5.4 and chatgpt-subscription runs exit 0', rc54 === 0 && rcSub === 0, JSON.stringify({ rc54, rcSub }))
  const b54 = captured.find(r => r.tag === '12h-54')?.body
  const bSub = captured.find(r => r.tag === '12h-sub')?.body
  check('gpt-5.4 with 12h setting sends no prompt_cache_breakpoint (floor is GPT-5.6+)', b54 !== undefined && !JSON.stringify(b54).includes('prompt_cache_breakpoint') && typeof b54.instructions === 'string' && b54.instructions.length > 0)
  check('chatgpt-subscription with 12h setting sends no prompt_cache_breakpoint (API key only)', bSub !== undefined && !JSON.stringify(bSub).includes('prompt_cache_breakpoint'))
} finally {
  server.stop(true)
  removeScratch(root)
}

console.log(`\nprove-openai-cache-ttl: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
