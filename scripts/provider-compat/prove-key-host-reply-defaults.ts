#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { prepare, root, startWarmthEngine, turn } from './compatWarmthFixture.ts'
import type { KeyHost } from '../../src/models/hosts/keyHost.ts'

let failures = 0
function check(label: string, cond: boolean, remedy = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && remedy ? ` — ${remedy}` : ''}`)
}

const shortDefaults: readonly { host: string; vendorDefault: number; page: string }[] = [
  { host: 'arkanecloud', vendorDefault: 512, page: 'https://docs.arkanecloud.com/arkane-cloud/api-reference/api-reference/chat-completions.md' },
  { host: 'baseten', vendorDefault: 4096, page: 'https://docs.baseten.co/reference/inference-api/chat-completions' },
  { host: 'gmi-cloud', vendorDefault: 2000, page: 'https://docs.gmicloud.ai/inference-engine/api-reference/llm-api-reference.md' },
  { host: 'novita', vendorDefault: 0, page: 'https://docs.novita.ai/api-reference/model-apis-llm-create-chat-completion' },
  { host: 'qianfan', vendorDefault: 4096, page: 'https://cloud.baidu.com/doc/qianfan-docs/s/7m95lyy43' },
  { host: 'singularityapi-dev', vendorDefault: 8192, page: 'https://docs.singularityapi.dev/get-started/models-pricing.md' },
]

const api = await prepare()
const { keyHostById } = await import(`${root}/src/models/hosts/keyHost.ts`)
const { refreshCompatCatalogues } = await import(`${root}/src/models/roads/openaicompat/compatCatalogue.ts`)
const engine = startWarmthEngine()
const fetchBefore = globalThis.fetch
let current: KeyHost | undefined
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const address = typeof input === 'string' || input instanceof URL ? String(input) : input.url
  if (new URL(address).hostname === '127.0.0.1') return fetchBefore(input, init)
  if (current === undefined || !address.startsWith(`${current.baseUrl}/`)) return new Response('the proof stays on loopback', { status: 599 })
  const path = address.slice(current.baseUrl.length)
  if (path === '/models') return Response.json({ object: 'list', data: current.models.map(model => ({ id: model.id, object: 'model' })) })
  return fetchBefore(`${engine.base}/${current.id}${path}`, init)
}) as typeof fetch

console.log('\nkey hosts whose vendor documents a short or required output limit send a reply cap on every ordinary turn\n')
try {
  for (const row of shortDefaults) {
    const host: KeyHost | undefined = keyHostById(row.host)
    check(`${row.host} is a built-in key host`, host !== undefined, `src/models/hosts/${row.host}.ts is gone; drop its row here`)
    if (host === undefined) continue
    current = host
    const envName = host.keyEnv[0]!
    process.env[envName] = `reply-default-key-${host.id}`
    try {
      await refreshCompatCatalogues({ name: host.id, force: true })
      const capName = host.replyCapField ?? 'max_tokens'
      const owed = row.vendorDefault === 0 ? 'the cap the vendor requires' : `a cap above the vendor's default of ${row.vendorDefault}`
      for (const model of host.models) {
        api.switchSession(randomUUID())
        const before = engine.captures.length
        await turn(api, `compat/${host.id}/${model.id}`, [api.createUserMessage({ content: 'Say hello.' })], { owner: `reply-default-${host.id}` })
        const body: Record<string, unknown> = engine.captures.slice(before)[0]?.body ?? {}
        const cap = body[capName]
        check(`${host.id}: an ordinary turn on ${model.id} sends ${owed} as ${capName}${model.maxOutputTokens !== undefined ? `, at most ${model.maxOutputTokens}` : ''}`,
          typeof cap === 'number' && cap > row.vendorDefault && (model.maxOutputTokens === undefined || cap <= model.maxOutputTokens),
          `the turn sent ${capName}: ${JSON.stringify(cap)}; ${row.page} gives a reply ${row.vendorDefault === 0 ? 'no default' : `${row.vendorDefault} tokens`} when none is sent, so src/models/hosts/${host.id}.ts needs needsReplyCap: true (read by hostRequestFacts in src/models/roads/openaicompat/hostRequest.ts)`)
      }
    } finally {
      delete process.env[envName]
    }
  }
} finally {
  globalThis.fetch = fetchBefore
  engine.close()
}

console.log(`\n${failures === 0 ? `KEY HOST REPLY DEFAULTS GREEN — ${shortDefaults.length} hosts, every file model capped above its vendor's default` : `KEY HOST REPLY DEFAULTS RED — ${failures} failing`}`)
process.exit(failures === 0 ? 0 : 1)
