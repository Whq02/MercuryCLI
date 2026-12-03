#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

delete process.env.NODE_ENV
delete process.env.CI
for (const ambient of [
  'MERCURY_MODEL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'MERCURY_OAUTH_TOKEN', 'MERCURY_HOME', 'OPENAI_API_KEY', 'ZAI_API_KEY', 'OPENROUTER_API_KEY',
  'GOOGLE_API_KEY', 'GEMINI_API_KEY', 'HF_TOKEN', 'DEEPSEEK_API_KEY', 'XAI_API_KEY', 'MOONSHOT_API_KEY', 'KIMI_API_KEY', 'MODEL_API_KEY', 'META_API_KEY', 'MISTRAL_API_KEY',
  'MERCURY_COMPAT_BASE_URL', 'MERCURY_LOCAL_BASE_URL', 'MERCURY_CUSTOM_MODEL_OPTION', 'MERCURY_DISABLE_NONESSENTIAL_TRAFFIC',
]) {
  delete process.env[ambient]
}
const home = mkdtempSync(join(tmpdir(), 'models-reference-home-'))
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'models-reference-cwd-')))
mkdirSync(join(home, '.mercury'), { recursive: true })
process.env.MERCURY_CONFIG_DIR = join(home, '.mercury')
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_EVOLUTION_LEDGER = '0'
for (const base of ['ANTHROPIC_BASE_URL', 'MERCURY_OPENAI_API_BASE', 'MERCURY_OPENAI_CHATGPT_BASE', 'MERCURY_OPENAI_AUTH_BASE', 'MERCURY_OPENROUTER_API_BASE', 'MERCURY_GEMINI_API_BASE', 'MERCURY_HUGGINGFACE_HUB_BASE', 'MERCURY_HUGGINGFACE_API_BASE', 'MERCURY_DEEPSEEK_API_BASE', 'MERCURY_MOONSHOT_API_BASE', 'MERCURY_META_API_BASE', 'MERCURY_MISTRAL_API_BASE']) {
  process.env[base] = 'http://127.0.0.1:1'
}

const XAI_KEY = 'xai-fixture-key-never-shown'
const ZAI_KEY = 'zai-fixture-key-never-shown'
const hits = { xai: 0, zai: 0 }
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname
    if (!path.endsWith('/models')) return new Response('not found', { status: 404 })
    if (path.startsWith('/xai/')) {
      hits.xai++
      return Response.json({ object: 'list', data: [{ id: 'grok-4.7', created: 2 }, { id: 'grok-fixture-new', created: 3 }] })
    }
    hits.zai++
    return Response.json({ error: 'fixture outage' }, { status: 500 })
  },
})
process.env.MERCURY_XAI_API_BASE = `http://127.0.0.1:${server.port}/xai/v1`
process.env.MERCURY_ZAI_API_BASE = `http://127.0.0.1:${server.port}/zai/v4`

let checks = 0
let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  if (cond) console.log(`  ✓ ${label}`)
  else {
    failures++
    console.log(`  ✗ ${label}${detail ? `\n      ${detail.slice(0, 900)}` : ''}`)
  }
}
function section(title: string): void {
  console.log(`\n── ${title}`)
}
const j = (v: unknown): string => JSON.stringify(v)

const { resolveResource, resourceAdapterKinds, listResourceKind } = await import('../../src/integrations/resources/registry.ts')
const owner = (await import('../../src/engine/run-owner/resolveOwner.ts')).ownerFromToolUseContext({})
const pages = (await import('../../src/integrations/resources/adapters/models.ts').catch(() => null)) as typeof import('../../src/integrations/resources/adapters/models.ts') | null
const { reachableModelEntries } = await import('../../src/models/catalogue/modelNameRoad.ts')
const { BARE_FAMILY_WORDS } = await import('../../src/models/catalogue/bareFamilyWords.ts')
const { declaredRouteOf } = await import('../../src/models/roads/routeLaw.ts')
const { MERCURY_VERSION } = await import('../../src/platform/product/product.ts')
const xai = await import('../../src/models/roads/xai/xaiCatalogue.ts')
const zai = await import('../../src/models/roads/zai/zaiCatalogue.ts')
const discovery = await import('../../src/models/roads/providerDiscovery.ts')
const { XAI_DISPLAY_PINS } = await import('../../src/models/facts/pins/xaiPins.ts')
const { GLM_DISPLAY_PINS } = await import('../../src/models/facts/pins/glmPins.ts')
const { KIMI_DISPLAY_PINS } = await import('../../src/models/facts/pins/kimiPins.ts')
const { GPT_DISPLAY_PINS } = await import('../../src/models/facts/pins/gptPins.ts')

type LivePage = import('../../src/integrations/resources/adapters/models.ts').LiveModelsReference
type KnownPage = import('../../src/integrations/resources/adapters/models.ts').KnownModelsReference

section('§1 the models kind exists beside the seat, with two forms and a listing')
{
  check('the models adapter module exists (RED on the base: absent)', pages !== null, 'src/integrations/resources/adapters/models.ts must exist and import cleanly')
  check('the models kind is registered for the Inspect prompt and names both pages', (await resourceAdapterKinds()).some(kind => kind.kind === 'models' && kind.describe.includes('mercury://models') && kind.describe.includes('mercury://models/known')), 'register modelsAdapter (src/integrations/resources/adapters/models.ts) in src/integrations/resources/registry.ts with a describe naming both pages; kinds: ' + j((await resourceAdapterKinds()).map(kind => kind.kind)))
  const wrong = await resolveResource('mercury://models/other', { owner, cwd })
  check('an id other than known is absent, with the two forms named', wrong.state === 'absent' && wrong.note.includes('mercury://models/known'), 'modelsAdapter in src/integrations/resources/adapters/models.ts must answer an unknown id as absent and name both forms; got ' + j(wrong))
  const listing = await listResourceKind('models', { owner, cwd })
  check('the kind lists its two pages', listing.state === 'ok' && listing.children.map(child => child.ref).join(',') === 'mercury://models,mercury://models/known', 'modelsAdapter in src/integrations/resources/adapters/models.ts must list its two pages in this order; got ' + j(listing))
  const { InspectTool } = await import('../../src/tools/inspect/InspectTool.ts')
  const prompt = await InspectTool.prompt({} as never)
  check('the Inspect kinds list distinguishes live reachability from build pins once', prompt.includes("models — mercury://models lists reachable models live; mercury://models/known lists this build's pin tables, not reachability.") && prompt.split('mercury://models/known').length === 2, 'fix the models line of the Inspect kinds text in src/tools/inspect/InspectTool.ts; prompt: ' + prompt)
}

section('§2 the live page: two sign-ins, one list reading, one list failing — the picker\'s rows, one owner')
{
  process.env.XAI_API_KEY = XAI_KEY
  process.env.ZAI_API_KEY = ZAI_KEY
  discovery.__resetProviderDiscoveryForTest()
  xai.__resetXaiCatalogueForTest()
  zai.__resetZaiCatalogueForTest()
  check('the xAI cache is cold before the page is read', xai.getCachedXaiCatalogue() === null && hits.xai === 0, 'the xAI catalogue cache was not cold; reset it with __resetXaiCatalogueForTest in src/models/roads/xai/xaiCatalogue.ts before the page is read')
  const live = await resolveResource('mercury://models', { owner, cwd, engineModel: 'grok-4.7' })
  check('mercury://models resolves ok outside a turn-bound fact (sign-ins and lists are facts of the machine)', live.state === 'ok', 'modelsAdapter in src/integrations/resources/adapters/models.ts must resolve mercury://models as ok without a turn-bound fact; got ' + j(live))
  const page = live.state === 'ok' ? (live.resource.structured as LivePage) : null
  const text = live.state === 'ok' ? live.resource.text ?? '' : ''
  check('the page read the cold xAI list itself, live', hits.xai === 1 && hits.zai >= 1, 'liveModelsReference in src/integrations/resources/adapters/models.ts must read each signed-in provider list itself; hits ' + j(hits))
  check('exactly the two signed-in providers are listed, in the router\'s order', page !== null && page.providers.map(provider => provider.provider).join(',') === 'zai,xai', 'liveModelsReference in src/integrations/resources/adapters/models.ts must list exactly the signed-in providers in the router order; got ' + j(page?.providers.map(provider => provider.provider)))
  const xaiPage = page?.providers.find(provider => provider.provider === 'xai')
  const zaiPage = page?.providers.find(provider => provider.provider === 'zai')
  check('each provider carries its account label, never the key', xaiPage?.account === 'XAI_API_KEY (env)' && zaiPage?.account === 'ZAI_API_KEY (env)' && !text.includes(XAI_KEY) && !text.includes(ZAI_KEY) && !j(page).includes(XAI_KEY), 'liveModelsReference in src/integrations/resources/adapters/models.ts must show the account label and never the key; got ' + j({ xai: xaiPage?.account, zai: zaiPage?.account }))
  check('the xAI list is live with its count and read time', xaiPage?.list.kind === 'live' && xaiPage.list.count === 2 && /\d{4}-\d{2}-\d{2} \d{2}:\d{2} \(UTC/.test(xaiPage.list.readAt), 'liveModelsReference in src/integrations/resources/adapters/models.ts must report a live list with its count and read time; got ' + j(xaiPage?.list))
  const pickerXai = reachableModelEntries().filter(entry => declaredRouteOf(entry.id) === 'xai').map(entry => entry.id)
  const pickerZai = reachableModelEntries().filter(entry => declaredRouteOf(entry.id) === 'zai').map(entry => entry.id)
  check('the xAI rows are exactly the picker\'s reachable xAI rows, in order (one owner: getModelOptions)', xaiPage !== undefined && xaiPage.models.map(row => row.id).join(',') === pickerXai.join(',') && pickerXai.length === 2, 'liveModelsReference in src/integrations/resources/adapters/models.ts must take its rows from reachableModelEntries in src/models/catalogue/modelNameRoad.ts; ' + j({ page: xaiPage?.models.map(row => row.id), picker: pickerXai }))
  check('the Z.AI rows are exactly the picker\'s rows while its list is unread (the floor rows)', zaiPage !== undefined && zaiPage.models.map(row => row.id).join(',') === pickerZai.join(',') && pickerZai.length > 0, 'liveModelsReference in src/integrations/resources/adapters/models.ts must show the picker floor rows while the list is unread; ' + j({ page: zaiPage?.models.map(row => row.id), picker: pickerZai }))
  const everyPageId = page?.providers.flatMap(provider => provider.models.map(row => row.id)) ?? []
  const everyPickerId = reachableModelEntries().filter(entry => ['xai', 'zai'].includes(declaredRouteOf(entry.id) ?? '')).map(entry => entry.id)
  check('the page as a whole lists exactly the picker\'s reachable rows of the signed-in providers', everyPageId.slice().sort().join(',') === everyPickerId.slice().sort().join(','), 'liveModelsReference in src/integrations/resources/adapters/models.ts must list exactly the reachableModelEntries rows of the signed-in providers; ' + j({ page: everyPageId, picker: everyPickerId }))
  check('the row this turn runs on is marked, with its display name, window and efforts (the picker\'s facts)', xaiPage?.models.some(row => row.id === 'grok-4.7' && row.current === true && row.displayName === 'Grok 4.7' && row.contextWindow === 500_000 && (row.efforts ?? []).includes('high')) === true, 'liveModelsReference in src/integrations/resources/adapters/models.ts must mark the engineModel row current with the display name, window and efforts of the picker row; ' + j(xaiPage?.models))
  check("the newest live row is marked as what the family word 'grok' runs, and as live-but-unknown to this build", xaiPage?.models.some(row => row.id === 'grok-fixture-new' && row.familyWord === 'grok' && row.liveUnknown === true) === true, 'liveModelsReference in src/integrations/resources/adapters/models.ts must mark the newest live row with its family word and liveUnknown; ' + j(xaiPage?.models))
  check('the Z.AI list says it could not be read, with the failure', zaiPage?.list.kind === 'unread' && (zaiPage.list.error ?? '').includes('HTTP 500'), 'liveModelsReference in src/integrations/resources/adapters/models.ts must report a failed list as unread with the failure; got ' + j(zaiPage?.list))
  check("…and names the known default the family word 'glm' will run", zaiPage?.knownDefault?.id === 'glm-5.3' && zaiPage.knownDefault.familyWord === 'glm', 'knownDefaultOf in src/integrations/resources/adapters/models.ts must give the glm default for an unread list; got ' + j(zaiPage?.knownDefault))
  check('the text carries both facts in words, the read failure with the service\'s own words', text.includes('Z.AI — ZAI_API_KEY (env) · the live list could not be read (Z.AI models endpoint returned HTTP 500 — fixture outage)') && text.includes("the family word 'glm' runs GLM-5.3 (glm-5.3), the default this build knows") && text.includes('xAI — XAI_API_KEY (env) · live list read '), 'liveModelsReferenceText in src/integrations/resources/adapters/models.ts must word both facts; text: ' + text)
  check('the text marks the seat\'s row and the family-word row under their names, and the family-word row as live-but-unknown', text.includes('grok-4.7  Grok 4.7 · this turn runs on it') && text.includes("grok-fixture-new  Grok Fixture New · the family word 'grok' runs this · listed live, unknown to this build"), 'liveModelsReferenceText in src/integrations/resources/adapters/models.ts must print each row as its id, its name (xaiDisplayName in src/models/facts/pins/xaiPins.ts names an id it has no pin for), then its marks; the xAI rows read: ' + text.split('\n').filter(line => line.startsWith('  grok-')).join(' | '))
  check('the providers not signed in are named with the door, and the model is told how to name a model and never to switch provider', text.includes('not signed in: Anthropic, OpenAI') && text.includes('/logins connects one') && text.includes('Never switch to another provider on your own') && text.includes('mercury://models/known'), 'liveModelsReferenceText in src/integrations/resources/adapters/models.ts must name the signed-out providers, the /logins door and the naming advice; text: ' + text)
  const known = page?.notSignedIn ?? []
  check('the not-signed-in list names the sign-in families only, never the local or custom slots', known.includes('Anthropic') && known.includes('Moonshot') && !known.includes('Local models') && !known.includes('Custom endpoint'), 'liveModelsReference in src/integrations/resources/adapters/models.ts must put only sign-in families in notSignedIn; got ' + j(known))
  const liveAgain = await resolveResource('mercury://models', { owner, cwd })
  check('read again outside a turn the page still answers, with no row marked as this turn\'s', liveAgain.state === 'ok' && !(liveAgain.resource.text ?? '').includes('this turn runs on it'), 'liveModelsReferenceText in src/integrations/resources/adapters/models.ts must mark a row current only when engineModel is passed; state ' + j(liveAgain.state))
}

section('§3 the known page: the pin tables this build ships, with the version, never a reachability claim')
{
  const known = await resolveResource('mercury://models/known', { owner, cwd })
  check('mercury://models/known resolves ok (RED on the base: unknown kind)', known.state === 'ok', 'modelsAdapter in src/integrations/resources/adapters/models.ts must resolve mercury://models/known as ok; got ' + j(known))
  const page = known.state === 'ok' ? (known.resource.structured as KnownPage) : null
  const text = known.state === 'ok' ? known.resource.text ?? '' : ''
  check('the page carries the build version and says it is not what is reachable now', page?.version === MERCURY_VERSION && text.startsWith(`what this build knows (Mercury ${MERCURY_VERSION}), not what is reachable now`), 'knownModelsReferenceText in src/integrations/resources/adapters/models.ts must open with the build version and the not-reachable line; text: ' + text.slice(0, 200))
  check('the resource is immutable and versioned by the build', known.state === 'ok' && known.resource.mutable === false && known.resource.version === MERCURY_VERSION, 'modelsAdapter in src/integrations/resources/adapters/models.ts must return the known page as immutable with version MERCURY_VERSION')
  const byRoute = new Map((page?.providers ?? []).map(provider => [provider.provider, provider]))
  check('xAI lists exactly the xAI pin table, in order, with grok-4.7 as the default the family word runs', byRoute.get('xai')?.models.map(row => row.id).join(',') === XAI_DISPLAY_PINS.map(pin => pin.id).join(',') && byRoute.get('xai')?.defaultId === 'grok-4.7' && byRoute.get('xai')?.familyWord === 'grok', 'knownModelsReference in src/integrations/resources/adapters/models.ts must list the xAI pin table in order with grok-4.7 as default; got ' + j(byRoute.get('xai')))
  check('Z.AI lists exactly the GLM pin table', byRoute.get('zai')?.models.map(row => row.id).join(',') === GLM_DISPLAY_PINS.map(pin => pin.id).join(','), 'knownModelsReference in src/integrations/resources/adapters/models.ts must list the GLM pin table (src/models/facts/pins/glmPins.ts); got ' + j(byRoute.get('zai')?.models.map(row => row.id)))
  check('Moonshot lists exactly the Kimi pin table with kimi-k3 as the default', byRoute.get('moonshot')?.models.map(row => row.id).join(',') === KIMI_DISPLAY_PINS.map(pin => pin.id).join(',') && byRoute.get('moonshot')?.defaultId === KIMI_DISPLAY_PINS[0]!.id, 'knownModelsReference in src/integrations/resources/adapters/models.ts must list the Kimi pin table (src/models/facts/pins/kimiPins.ts) with its first pin as default; got ' + j(byRoute.get('moonshot')?.models.map(row => row.id)))
  check('OpenAI lists exactly the GPT pin table', byRoute.get('openai')?.models.map(row => row.id).join(',') === GPT_DISPLAY_PINS.map(pin => pin.id).join(','), 'knownModelsReference in src/integrations/resources/adapters/models.ts must list the GPT pin table (src/models/facts/pins/gptPins.ts); got ' + j(byRoute.get('openai')?.models.map(row => row.id)))
  for (const entry of BARE_FAMILY_WORDS) {
    check(`${entry.route} on the known page is the table's knownRows() for '${entry.word}' (one owner)`, byRoute.get(entry.route)?.models.map(row => row.id).join(',') === entry.knownRows().map(row => row.id).join(','), 'knownModelsReference in src/integrations/resources/adapters/models.ts must use knownRows() of the BARE_FAMILY_WORDS entry (src/models/catalogue/bareFamilyWords.ts); got ' + j(byRoute.get(entry.route)?.models.map(row => row.id)))
  }
  check('Anthropic, Gemini, Hugging Face and OpenCode Zen are listed from their own tables', ['anthropic', 'gemini', 'huggingface', 'zen'].every(route => (byRoute.get(route)?.models.length ?? 0) > 0) && byRoute.get('anthropic')!.models.some(row => row.id === 'claude-fable-5-1' && row.displayName === 'Fable 5.1'), 'knownModelsReference in src/integrations/resources/adapters/models.ts must list a block for each of these routes; routes: ' + j([...byRoute.keys()]))
  check('the text names the default each family word runs when its list cannot be read, and closes on reachability being the live page\'s to say', text.includes("xAI — family word 'grok' — runs grok-4.7 when the live list cannot be read") && text.includes('this page never says a model is reachable'), 'knownModelsReferenceText in src/integrations/resources/adapters/models.ts must name each family-word default and close on reachability; text end: ' + text.slice(-300))
  check('the known page never claims a live read', !text.includes('live list read') && !j(page).includes('readAt'), 'knownModelsReference and knownModelsReferenceText in src/integrations/resources/adapters/models.ts must carry no live-read wording or readAt')
  const routes = (page?.providers ?? []).map(provider => provider.provider)
  check('every provider has one block on the known page (Qwen rode twice: once from the family-word table and once from its own pins)', new Set(routes).size === routes.length && routes.filter(route => route === 'qwen').length === 1, 'knownModelsReference in src/integrations/resources/adapters/models.ts must emit one block per provider; routes: ' + j(routes))
  const ids = (page?.providers ?? []).flatMap(provider => provider.models.map(row => row.id))
  check('no model id is listed twice', new Set(ids).size === ids.length, 'knownModelsReference in src/integrations/resources/adapters/models.ts must list each model id once; repeated: ' + j(ids.filter((id, index) => ids.indexOf(id) !== index)))
}

section('§4 the Read tool renders both pages like mercury://seat')
{
  const { renderResourceTarget } = await import('../../src/tools/read/readTarget.ts')
  const rendered = await renderResourceTarget('mercury://models', { owner, cwd, engineModel: 'grok-4.7' })
  check('Read renders the live page with its kind, title and the known page as a child', rendered.content.includes('(target: resource · owner: resources · state: ok · kind: models)') && rendered.content.includes('models reachable now') && rendered.content.includes('mercury://models/known — models this build knows') && rendered.content.includes('xAI — XAI_API_KEY (env)'), 'renderResourceTarget in src/tools/read/readTarget.ts must render the live page header, title, known-page child and provider block; content: ' + rendered.content.slice(0, 600))
  const renderedKnown = await renderResourceTarget('mercury://models/known', { owner, cwd })
  check('Read renders the known page with the build version', renderedKnown.content.includes(`models this build knows [v ${MERCURY_VERSION}]`) && renderedKnown.content.includes('grok-4.7  Grok 4.7'), 'renderResourceTarget in src/tools/read/readTarget.ts must render the known page with its version; content: ' + renderedKnown.content.slice(0, 400))
  delete process.env.XAI_API_KEY
  delete process.env.ZAI_API_KEY
  discovery.__resetProviderDiscoveryForTest()
  const signedOut = await resolveResource('mercury://models', { owner, cwd })
  check('with no sign-in the live page says so and names /logins, listing nothing as reachable', signedOut.state === 'ok' && (signedOut.resource.structured as LivePage).providers.length === 0 && (signedOut.resource.text ?? '').includes('no provider is signed in — /logins connects one'), 'liveModelsReferenceText in src/integrations/resources/adapters/models.ts must say no provider is signed in and name /logins; got ' + j(signedOut))
}

server.stop(true)
rmSync(home, { recursive: true, force: true })
rmSync(cwd, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'}: ${checks - failures}/${checks} checks`)
process.exit(failures === 0 ? 0 : 1)
