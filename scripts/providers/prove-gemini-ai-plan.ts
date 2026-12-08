#!/usr/bin/env bun
import '../lib/hermetic.ts'
import type { AiPlanProof } from './gemini-ai-plan/proof.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { ALL_PROVIDER_CREDENTIAL_ENV_VARS } = await import('../../src/models/sign-in/credentials/credentialEnvSpellings.ts')
for (const name of [...ALL_PROVIDER_CREDENTIAL_ENV_VARS, 'MERCURY_GEMINI_API_BASE', 'MERCURY_GEMINI_OAUTH_CLIENT_ID', 'MERCURY_GEMINI_OAUTH_CLIENT_SECRET', 'MERCURY_EFFORT_LEVEL', 'MERCURY_GEMINI_WIRE_DUMP', 'MERCURY_DISABLE_NONESSENTIAL_TRAFFIC', 'MERCURY_MODEL']) delete process.env[name]

const LOOPBACK: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]'])
const strayed: string[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const address = typeof input === 'string' || input instanceof URL ? String(input) : input.url
  if (LOOPBACK.has(new URL(address).hostname)) return realFetch(input, init)
  strayed.push(address)
  throw new Error(`tripwire: a request left loopback for ${address}`)
}) as typeof fetch

let passes = 0
let failures = 0
let hint = ''
const proof: AiPlanProof = {
  check(label, ok, detail = '') {
    if (ok) passes++
    else failures++
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` — ${detail ? `${detail.slice(0, 1200)} | ` : ''}${hint}` : ''}`)
  },
  hint(words) {
    hint = words
  },
}

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const parts: Array<[string, string, () => Promise<{ rows(proof: AiPlanProof): Promise<void> }>]> = [
  ['the wire: request, stream, tools, images, thinking and its replay, each refusal, the usage row', 'scripts/providers/gemini-ai-plan/wire-rows.ts', () => import('./gemini-ai-plan/wire-rows.ts')],
  ['the source on the road: the roster, the dispatch, the picker rows, the levels, /usage, the indicator', 'scripts/providers/gemini-ai-plan/road-rows.ts', () => import('./gemini-ai-plan/road-rows.ts')],
  ['the sign-in, its storage and resolution, hidden and shown', 'scripts/providers/gemini-ai-plan/signin-rows.ts', () => import('./gemini-ai-plan/signin-rows.ts')],
  ['the cache prefix: the static system first, the volatile sections in the latest turn', 'scripts/providers/gemini-ai-plan/prefix-rows.ts', () => import('./gemini-ai-plan/prefix-rows.ts')],
]
try {
  for (const [name, file, load] of parts) {
    console.log(`══ ${name} ══`)
    let part: { rows(proof: AiPlanProof): Promise<void> }
    try {
      part = await load()
    } catch (error) {
      proof.hint(`to fix, make ${file} load: what it imports must exist`)
      proof.check(`${file} loads`, false, error instanceof Error ? error.message : String(error))
      continue
    }
    await part.rows(proof)
  }
  proof.hint('to fix, find which road sent the request named above; every request of this member stays on loopback')
  proof.check('the tripwire saw no request leave loopback', strayed.length === 0, JSON.stringify(strayed))
} finally {
  globalThis.fetch = realFetch
}
console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
