#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { randomUUID } from 'node:crypto'
import { prepare, root, turn } from '../provider-compat/compatWarmthFixture.ts'
import { startStandInServer, type Seen } from './lib/signInStandIn.ts'
import type { SignIn, SignInUi } from '../../src/models/sign-in/slot/signIn.ts'

const AT = 'src/models/sign-in/slot/google-vertex/signIn.ts'
const PAGE = 'https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/locations'
const PROJECT = 'walker-project'
const KEY = 'walker-google-vertex-key-0001-zz'
const MULTI_REGIONS: Readonly<Record<string, string>> = { us: 'aiplatform.us.rep.googleapis.com', eu: 'aiplatform.eu.rep.googleapis.com' }

let failures = 0
let passes = 0
function check(label: string, ok: boolean, remedy: string): void {
  if (ok) passes++
  else failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${remedy}`}`)
}

console.log('============================================================')
console.log(" PROVAUTH — Google Vertex AI's multi-region locations us and eu (loopback stand-in)")
console.log('============================================================')

for (const name of ['GOOGLE_CLOUD_API_KEY', 'GOOGLE_CLOUD_ACCESS_TOKEN', 'CLOUDSDK_AUTH_ACCESS_TOKEN', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT', 'GCP_PROJECT', 'GCLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'GOOGLE_VERTEX_LOCATION', 'VERTEX_LOCATION']) delete process.env[name]
const api = await prepare()
const fetchBefore = globalThis.fetch
const stray: string[] = []
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const address = typeof input === 'string' || input instanceof URL ? String(input) : input.url
  if (['127.0.0.1', 'localhost', '[::1]'].includes(new URL(address).hostname)) return fetchBefore(input, init)
  stray.push(address)
  return new Response('the proof stays on loopback', { status: 599 })
}) as typeof fetch

const standIns = startStandInServer(async () => new Response('no chat engine here', { status: 404 }))
process.env.MERCURY_SIGN_IN_STAND_IN = standIns.origin
const TURN = /^\/v1\/projects\/walker-project\/locations\/([a-z0-9-]+)\/publishers\/google\/models\/[^/]+:streamGenerateContent$/
standIns.serve({
  id: 'google-vertex',
  answer(seen) {
    const at = TURN.exec(seen.path)
    const served = seen.method === 'POST' && at !== null && (seen.host === MULTI_REGIONS[at[1]!] || seen.host === `${at[1]}-aiplatform.googleapis.com` || (at[1] === 'global' && seen.host === 'aiplatform.googleapis.com'))
    if (!served) return undefined
    if (seen.headers.get('x-goog-api-key') !== KEY) return Response.json({ error: { code: 401, message: 'API key not valid.', status: 'UNAUTHENTICATED' } }, { status: 401 })
    const frame = { candidates: [{ index: 0, content: { role: 'model', parts: [{ functionCall: { name: 'WarmthEcho', args: { text: 'hello' } } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 4, totalTokenCount: 16 } }
    return new Response(`data: ${JSON.stringify(frame)}\r\n\r\n`, { headers: { 'content-type': 'text/event-stream' } })
  },
})

const { googleVertex } = (await import(`${root}/src/models/sign-in/slot/all.ts`)) as { googleVertex: SignIn }
const { runSignIn } = await import(`${root}/src/models/sign-in/slot/run.ts`)
const catalogue = await import(`${root}/src/models/roads/openaicompat/compatCatalogue.ts`)
const { executeSlotRemoval } = await import(`${root}/src/models/roads/account-slots/removal.ts`)
const { deriveFamilySlotGroups } = await import(`${root}/src/models/roads/accountSlots.ts`)

function surface(typed: Readonly<Record<string, string>>): SignInUi {
  return {
    signal: new AbortController().signal,
    say: () => undefined,
    open: () => undefined,
    ask: field => (typed[field.name] !== undefined ? Promise.resolve(typed[field.name]!) : field.optional === true ? new Promise<string>(() => undefined) : Promise.reject(new Error(`nothing is typed for ${field.name}`))),
  }
}

const callsOf = (rows: { message: { content: { type: string; name?: string; input?: { text?: string } }[] } }[]) => rows.flatMap(row => row.message.content).filter(block => block.type === 'tool_use')
const echoed = (rows: any[]): boolean => rows.every(row => !row.isApiErrorMessage) && callsOf(rows).length === 1 && callsOf(rows)[0]!.name === 'WarmthEcho' && callsOf(rows)[0]!.input?.text === 'hello'

for (const location of ['us', 'eu']) {
  const host = MULTI_REGIONS[location]!
  console.log(`\n${location} · signed in with a key, a project and the location ${location}`)
  standIns.reset()
  const outcome: { ok: boolean; words: string } = await runSignIn(googleVertex, surface({ road: 'key', key: KEY, project: PROJECT, location: location.toUpperCase() }))
  check(`the sign-in takes ${location}, which Google lists as a multi-region location`, outcome.ok, `${outcome.words} — locationOf and apiHost in ${AT} take global and a region only; ${PAGE} lists us and eu`)
  if (!outcome.ok) continue
  const fields = { road: 'key', location, project: PROJECT }
  check(`its hosts name ${host}`, googleVertex.hosts(fields).includes(host), `${googleVertex.hosts(fields).join(', ')} — hosts() in ${AT}`)
  check(`its wire is https://${host}/v1/projects/${PROJECT}/locations/${location}`, googleVertex.wire?.({ accessToken: KEY, fields }).baseUrl === `https://${host}/v1/projects/${PROJECT}/locations/${location}`, `wire() in ${AT}`)
  await catalogue.refreshCompatCatalogues({ name: 'google-vertex', force: true })
  api.switchSession(randomUUID())
  const before = standIns.log.length
  const rows = await turn(api, 'compat/google-vertex/gemini-4-argon', [api.createUserMessage({ content: 'Call the echo tool with hello.' })], { owner: `walker-${location}` })
  const sent: Seen[] = standIns.log.slice(before)
  check(`a turn on gemini-4-argon goes to ${host} with the key in x-goog-api-key and comes back whole`, echoed(rows) && sent.length === 1 && sent[0]!.host === host && sent[0]!.path === `/v1/projects/${PROJECT}/locations/${location}/publishers/google/models/gemini-4-argon:streamGenerateContent`, `${sent.map(seen => `${seen.host}${seen.path}`).join(', ') || 'no request'} — wire().stream in ${AT}`)
  for (const slot of deriveFamilySlotGroups().flatMap((group: { slots: { id: string }[] }) => group.slots).filter((slot: { id: string }) => slot.id === 'openai-compat:google-vertex:sign-in')) executeSlotRemoval(slot)
}

console.log('\nthe environment · GOOGLE_CLOUD_LOCATION names a multi-region location')
const ambient = googleVertex.ambient?.({ GOOGLE_CLOUD_API_KEY: KEY, GOOGLE_CLOUD_PROJECT: PROJECT, GOOGLE_CLOUD_LOCATION: 'eu' })
check('GOOGLE_CLOUD_LOCATION=eu signs in with the key there', ambient !== undefined && 'login' in ambient && ambient.login.fields?.location === 'eu', `${JSON.stringify(ambient)} — ambient() in ${AT}`)

console.log('\nwhat stands as it stood')
const region = { road: 'key', location: 'us-central1', project: PROJECT }
check('a region still goes to its own regional host', googleVertex.wire?.({ accessToken: KEY, fields: region }).baseUrl === `https://us-central1-aiplatform.googleapis.com/v1/projects/${PROJECT}/locations/us-central1`, `wire() in ${AT}`)
check('global still goes to aiplatform.googleapis.com', googleVertex.wire?.({ accessToken: KEY, fields: { ...region, location: 'global' } }).baseUrl === `https://aiplatform.googleapis.com/v1/projects/${PROJECT}/locations/global`, `wire() in ${AT}`)
const refused = await runSignIn(googleVertex, surface({ road: 'key', key: KEY, project: PROJECT, location: 'constructor' }))
check('a word that is no location is still refused before anything is stored', !refused.ok && refused.words.includes('is not a location Mercury reaches'), `${refused.words} — locationOf in ${AT}`)
check('no request left loopback', stray.length === 0, stray.join(', '))

standIns.close()
console.log(`\n${failures === 0 ? 'GOOGLE VERTEX LOCATIONS GREEN' : 'GOOGLE VERTEX LOCATIONS RED'} — ${passes} passed, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
