import assert from 'node:assert/strict'
import { symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { llmhostFixture } from '../providers/lib/llmhostFixture.ts'
import { runpodFixture } from './runpodFixture.mjs'
import { vastFixture } from './vastFixture.mjs'
import { hfEndpointsFixture } from './hfEndpointsFixture.mjs'
import { hostListSettled, unsettled } from './hostList.ts'
import type { LlmHostQuestion } from '../../src/models/llm-host/index.ts'

if (!process.env.MERCURY_CONFIG_DIR) throw new Error('A scratch MERCURY_CONFIG_DIR is required')
const f = await llmhostFixture()
const rp = await runpodFixture()
const vast = await vastFixture()
const hf = await hfEndpointsFixture()
const nativeFetch = globalThis.fetch
const escaped: string[] = []
globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (!['127.0.0.1', '[::1]'].includes(url.hostname)) { escaped.push(url.origin); throw new Error('Only loopback fixtures are allowed') }
  return nativeFetch(request)
}, nativeFetch)
try {
  const { createHostRoad } = await import('../../src/models/hosting/index.ts')
  const secrets = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
  const { hostDirectory, hostRecords, writeHostRecord } = await import('../../src/models/hosting/store.ts')
  const { runModelDoor } = await import('../../src/models/hosting/door.ts')
  secrets.writeStoredRunpodApiKey(rp.key)
  secrets.writeStoredVastApiKey(vast.key)
  const record = { name: 'Never created', recipe: 'gpt-oss-120b-h100', status: 'ERROR', price: 9, startedAt: new Date().toISOString(), vendor: 'vast' as const }
  writeHostRecord({ ...record, id: 'failed-create', jobKind: 'setup', jobState: 'failed', creating: 'never-confirmed' })
  writeHostRecord({ ...record, id: 'dead-watch', jobKind: 'watch', jobState: 'failed' })
  const vanished = join(hostDirectory(), 'pods', 'vanished.json')
  symlinkSync(join(hostDirectory(), 'pods', 'never-written.json'), vanished)
  assert.deepEqual(hostRecords().map(row => row.id).sort(), ['dead-watch', 'failed-create'], 'a record file that vanished between readdir and read is skipped, not the whole list')
  unlinkSync(vanished)
  const road = createHostRoad({ vendorApiBaseUrls: { runpod: rp.baseUrl, vast: vast.baseUrl, huggingface: hf.baseUrl }, sessionId: 'paid-count' })
  const inspect = async (paid = false) => {
    const questions: LlmHostQuestion[] = []
    await road(async question => { if (question.step === 'door-models' && !hostListSettled(question.list)) return unsettled(); questions.push(question); return paid && question.step === 'door-models' ? 'pods' : null }, () => {}, new AbortController().signal)
    return questions
  }
  const running = (questions: LlmHostQuestion[]) => questions.find(row => row.step === 'door-models')!.list!.groups.find(group => group.id === 'host:running')
  assert.equal(running(await inspect()), undefined, 'two never-confirmed local records leave nothing under RUNNING, so no count and no cost')
  const paid = (await inspect(true)).find(row => row.step === 'paid-pods')!
  assert.ok(paid.found.includes('Vast.ai: no instances') && paid.found.includes('Runpod: none'), paid.found)
  assert.equal(paid.rows!.filter(row => !row.value.startsWith('vendor-error:')).length, 0)
  secrets.writeStoredHuggingfaceApiKey('fixture-rejected-count')
  assert.equal(running(await inspect())?.status, 'nothing running · Hugging Face unread', 'an incomplete account list names the unread vendor, not an invented total')
  const unread = (await inspect(true)).find(row => row.step === 'paid-pods')!
  assert.ok(unread.found.includes('Vast.ai: no instances') && unread.found.includes('Runpod: none') && unread.found.includes('Hugging Face: unread'), unread.found)
  const countText = running(await inspect())!.status
  assert.ok(!countText.includes('last known'), `RUNNING's heading unexpectedly included 'last known' (got=${countText}); check runningGroup in src/models/hosting/doorList.ts`)
  rp.state.pods.set('live-one', { id: 'live-one', name: 'Live machine', status: 'RUNNING', cost: 2, createdAt: record.startedAt, startedAt: record.startedAt })
  const live = running(await inspect())!
  assert.ok(live.status.startsWith('1 model · Hugging Face unread · $2.00/hr now') && live.rows.some(row => row.value === 'pod:live-one'), 'the live machine is counted, and the unread vendor is named before any figure: ' + live.status)
  const fallback: LlmHostQuestion[] = []
  await runModelDoor(async question => { if (!hostListSettled(question.list)) return unsettled(); fallback.push(question); return null }, () => {}, new AbortController().signal, { stock: async () => ({ offers: [], shapes: [] }), machines: async () => { throw new Error('offline') }, records: () => [{ ...record, id: 'old-record' }], road })
  const failed = running(fallback)!
  assert.ok(failed.status.startsWith('nothing running · Runpod unread') && !failed.rows.some(row => row.value.includes('old-record')), 'a failed list never falls back to local records: ' + failed.status)
  assert.deepEqual(escaped, [])
  console.log('PAID MACHINE COUNT GREEN — only live lists count; rejected vendors stay unknown; empty lists name each connected vendor')
} finally { await rp.close(); await vast.close(); await hf.close(); f.close(); globalThis.fetch = nativeFetch }
