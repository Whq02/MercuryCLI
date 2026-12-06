#!/usr/bin/env bun
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fixtureTool, prepare, root, startWarmthEngine, turn } from './compatWarmthFixture.ts'
import type { KeyHost } from '../../src/models/hosts/keyHost.ts'

let failures = 0
function check(label: string, cond: boolean, remedy = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && remedy ? ` — ${remedy}` : ''}`)
}

const api = await prepare()
const { keyHosts, keyHostEnvNames } = await import(`${root}/src/models/hosts/keyHost.ts`)
const all: Record<string, { id: string }> = await import(`${root}/src/models/hosts/all.ts`)
const { PROVIDER_CREDENTIAL_ENV_VARS, CHILD_WITHHELD_CREDENTIAL_ENV_VARS } = await import(`${root}/src/models/sign-in/credentials/credentialEnvSpellings.ts`)
const { isRankedWireEffort } = await import(`${root}/src/models/facts/pins/gptPins.ts`)
const { configuredCompatEndpoints, compatModelEndpoint, compatModelRefusal, resolveCompatApiKey, isCompatEndpointCredentialed } = await import(`${root}/src/models/roads/openaicompat/compatAccounts.ts`)
const { refreshCompatCatalogues, compatEndpointModelIds, compatContextWindowFor, namedCompatModelOptions } = await import(`${root}/src/models/roads/openaicompat/compatCatalogue.ts`)
const { resetSettingsCache } = await import(`${root}/src/platform/settings/settingsCache.ts`)
const { getModelMaxOutputTokens } = await import(`${root}/src/models/facts/capabilities.ts`)
const { compatSlots } = await import(`${root}/src/models/roads/account-slots/compat.ts`)
const cappedTurn = async (model: string, messages: unknown[], owner: string, cap: number): Promise<void> => {
  for await (const _event of api.routedCallModel({ messages, tools: [fixtureTool()], systemPrompt: api.asSystemPrompt(['Fixture system']), thinkingConfig: { type: 'enabled', budgetTokens: 1024 }, signal: new AbortController().signal,
    options: { model, effortValue: 'max', ownerKey: owner, querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => ({}), agents: [], hasAppendSystemPrompt: false, mcpTools: [], maxOutputTokensOverride: cap } } as never)) continue
}
const oversizedImage = (await (await import('sharp')).default({ create: { width: 8200, height: 4, channels: 3, background: { r: 255, g: 255, b: 255 } } }).png().toBuffer()).toString('base64')

type Host = KeyHost
const hosts: readonly Host[] = keyHosts()
const dir = `${root}/src/models/hosts`
const files = readdirSync(dir).filter(name => name.endsWith('.ts') && name !== 'keyHost.ts' && name !== 'all.ts').map(name => name.slice(0, -3)).sort()
const camel = (id: string): string => id.replace(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase())
const httpsUrl = (value: string, plain = false): boolean => {
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || (plain && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) && url.username === '' && url.password === '' && url.search === '' && url.hash === ''
  } catch { return false }
}
const settle = (compatProvider?: unknown): void => {
  writeFileSync(join(process.env.MERCURY_CONFIG_DIR!, 'settings.json'), JSON.stringify(compatProvider === undefined ? {} : { compatProvider }))
  resetSettingsCache()
}

console.log(`\nkey hosts: ${hosts.length} in the list, ${files.length} files in src/models/hosts\n`)
console.log('1 · every file has its line in all.ts, and every line its file')
for (const id of files) check(`${id}.ts is exported from all.ts as ${camel(id)}`, all[camel(id)]?.id === id, `add this line to src/models/hosts/all.ts: export { host as ${camel(id)} } from './${id}.js' (and the file's id must be '${id}')`)
for (const [name, host] of Object.entries(all)) check(`all.ts export ${name} has its file ${host.id}.ts`, files.includes(host.id) && camel(host.id) === name, `src/models/hosts/${host.id}.ts must exist and the export must be named ${camel(host.id)}`)

console.log('\n2 · every file has the shape the road reads')
const firstClassEnv = new Set(Object.values(PROVIDER_CREDENTIAL_ENV_VARS as Record<string, readonly string[]>).flat())
const generalCredentials = new Set(['WANDB_API_KEY', 'SCW_SECRET_KEY', 'HF_TOKEN', 'HUGGING_FACE_HUB_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN', 'GITLAB_TOKEN', 'NPM_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'CLOUDFLARE_API_TOKEN'])
const headerName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const credentialWord = /auth|key|token|secret|cookie/i
const reservedHeader = /^(authorization|host|content-length|transfer-encoding|connection|content-type|accept)$/i
const credentialHeader = /^(x-)?api-key$|auth|token|secret|cookie/i
const routeEnd = /\/(chat\/completions|responses|models)$/
const roadFields = new Set(['model', 'messages', 'tools', 'tool_choice', 'parallel_tool_calls', 'stream', 'stream_options', 'max_tokens', 'max_completion_tokens', 'max_output_tokens', 'reasoning_effort', 'reasoning', 'thinking', 'chat_template_kwargs', 'prompt_cache_key', 'input', 'instructions', 'include', 'store'])
const withholdable = new Set(['prompt_cache_key', 'stream_options'])
const plainPattern = (source: string): string | undefined => {
  const sample = source.replace(/^\^/, '').replace(/\$$/, '').replace(/\\(.)/g, '$1')
  try { return /^[A-Za-z0-9._/:-]+$/.test(sample) && new RegExp(source, 'i').test(sample) ? sample : undefined } catch { return undefined }
}
const today = new Date().toISOString().slice(0, 10)
const faulty = new Set<string>()
for (const host of hosts) {
  const at = `src/models/hosts/${host.id}.ts`
  const shared = hosts.filter(other => other.id !== host.id && other.keyEnv.some(name => host.keyEnv.includes(name))).map(other => other.id)
  const twins = hosts.filter(other => other.id !== host.id && other.label === host.label).map(other => other.id)
  const others = host.otherAddresses ?? []
  const fixed = Object.keys(host.headers ?? {})
  const affinity = host.sessionAffinityHeader
  const unowned = host.keyEnv.filter(name => firstClassEnv.has(name) || generalCredentials.has(name))
  const faults = [
    /^[a-z0-9-]{1,32}$/.test(host.id) && host.id !== 'default' ? '' : `id '${host.id}' must match [a-z0-9-]{1,32} and not be 'default'`,
    host.label.trim() === host.label && host.label.length > 0 && host.label.length <= 40 && !host.label.includes(' — ') ? '' : 'label must be 1 to 40 characters with no dash separator',
    twins.length === 0 ? '' : `label '${host.label}' is also the label of ${twins.join(', ')}; a user must be able to tell the rows apart`,
    httpsUrl(host.baseUrl, host.addressIsYours === true) && !host.baseUrl.endsWith('/') && !routeEnd.test(host.baseUrl) ? '' : `baseUrl '${host.baseUrl}' must be the https address /chat/completions, /responses and /models hang off: no trailing slash, credentials, query or fragment, and not ending in one of those routes (http only on loopback, with addressIsYours)`,
    others.every(address => httpsUrl(address) && !address.endsWith('/') && !routeEnd.test(address) && address !== host.baseUrl) && new Set(others).size === others.length && !(host.addressIsYours === true && host.otherAddresses !== undefined) ? '' : 'otherAddresses holds the provider\'s other https addresses for the same API and the same key: shaped as baseUrl, none of them the baseUrl, none twice, and none for a gateway the user runs',
    host.dialect === 'chat-completions' || host.dialect === 'responses' ? '' : `dialect '${String(host.dialect)}' must be chat-completions or responses`,
    host.keyEnv.length > 0 && host.keyEnv.every(name => /^[A-Z][A-Z0-9_]*_(KEY|TOKEN)$/.test(name) && !name.startsWith('MERCURY_')) ? '' : 'keyEnv needs at least one upper-case environment name that ends _KEY or _TOKEN and does not start with MERCURY_',
    unowned.length === 0 ? '' : `keyEnv names a variable another provider of Mercury or another tool reads for its own work (${unowned.join(', ')}); leave it out, since Mercury withholds every keyEnv name from the commands it runs`,
    shared.length === 0 ? '' : `keyEnv shares a name with ${shared.join(', ')}; one key would switch both on`,
    httpsUrl(host.keyPage) || (() => { try { return new URL(host.keyPage).protocol === 'https:' } catch { return false } })() ? '' : `keyPage '${host.keyPage}' must be an https address`,
    host.keyPrefix === undefined || (host.keyPrefix.length > 0 && host.keyPrefix === host.keyPrefix.trim()) ? '' : 'keyPrefix must be the documented start of a key, or be left out',
    fixed.every(name => headerName.test(name) && !credentialWord.test(name)) ? '' : `headers holds a name that is not a header name or that carries a credential (${fixed.filter(name => !headerName.test(name) || credentialWord.test(name)).join(', ')}); the key rides Authorization and a file holds no secret`,
    affinity === undefined || (headerName.test(affinity) && !reservedHeader.test(affinity) && !credentialHeader.test(affinity) && !fixed.some(name => name.toLowerCase() === affinity.toLowerCase())) ? '' : `sessionAffinityHeader '${String(affinity)}' must be a header name that carries no credential, that the transport does not own and that headers does not also set`,
    host.models.length >= (host.liveList && (host.addressIsYours === true || host.note !== undefined) ? 0 : 1) && host.models.length <= 6 ? '' : `models holds ${host.models.length}; one to six are wanted (none only with liveList true, for a gateway the user runs or with a note that says what the user makes first)`,
    new Set(host.models.map(model => model.id)).size === host.models.length && host.models.every(model => model.id.length > 0 && model.id === model.id.trim() && !/\s/.test(model.id)) ? '' : 'model ids must be unique, non-empty and free of spaces',
    host.models.every(model => (model.contextWindow === undefined || (Number.isInteger(model.contextWindow) && model.contextWindow > 0)) && (model.maxOutputTokens === undefined || (Number.isInteger(model.maxOutputTokens) && model.maxOutputTokens > 0))) ? '' : 'contextWindow and maxOutputTokens must be positive whole numbers of tokens',
    host.models.every(model => model.contextWindow === undefined || model.maxOutputTokens === undefined || model.maxOutputTokens <= model.contextWindow) ? '' : 'a model\'s maxOutputTokens cannot exceed its contextWindow',
    host.models.every(model => (model.efforts ?? []).every((word: string) => isRankedWireEffort(word))) ? '' : `efforts holds a word the wire does not rank (${host.models.flatMap(model => (model.efforts ?? []).filter((word: string) => !isRankedWireEffort(word))).join(', ')})`,
    (host.skip ?? []).every((source: string) => { try { new RegExp(source, 'i'); return true } catch { return false } }) ? '' : 'skip holds a pattern that is not a regular expression',
    host.models.every(model => !(host.skip ?? []).some((source: string) => { try { return new RegExp(source, 'i').test(model.id) } catch { return false } })) ? '' : 'skip drops one of the file\'s own models',
    host.replyCapField === undefined || ((host.replyCapField === 'max_tokens' || host.replyCapField === 'max_completion_tokens') && host.dialect === 'chat-completions') ? '' : `replyCapField '${String(host.replyCapField)}' is max_tokens or max_completion_tokens, on a chat-completions host only (the responses dialect always sends max_output_tokens)`,
    host.needsReplyCap === undefined || host.needsReplyCap === true ? '' : 'needsReplyCap is true or left out',
    host.alwaysSend === undefined || (host.dialect === 'chat-completions' && Object.keys(host.alwaysSend).length > 0 && Object.entries(host.alwaysSend).every(([name, value]) => /^[a-z][a-z0-9_]*$/.test(name) && !roadFields.has(name) && !credentialWord.test(name) && value !== undefined && JSON.stringify(value) !== undefined && !credentialWord.test(JSON.stringify(value)))) ? '' : `alwaysSend holds fields the road does not build, on a chat-completions host only, with no credential in a name or a value (${Object.keys(host.alwaysSend ?? {}).filter(name => roadFields.has(name) || credentialWord.test(name)).join(', ') || host.dialect})`,
    host.neverSend === undefined || (host.neverSend.length > 0 && new Set(host.neverSend).size === host.neverSend.length && host.neverSend.every((name: string) => withholdable.has(name))) ? '' : `neverSend names only ${[...withholdable].join(' and ')}, each once`,
    host.needsReasoningBack === undefined || (host.dialect === 'chat-completions' && host.needsReasoningBack.length > 0 && host.needsReasoningBack.every((source: string) => plainPattern(source) !== undefined)) ? '' : 'needsReasoningBack holds model-id patterns the walker can sample (a plain id fragment, optionally anchored with ^ or $, or . for every model), on a chat-completions host',
    host.note === undefined || (host.note.length > 0 && host.note.length <= 80 && !host.note.endsWith('.') && host.note === host.note.trim()) ? '' : 'note must be one line of 80 characters at most with no closing full stop',
    host.sources.length >= 1 && host.sources.length <= 5 && host.sources.every(source => httpsUrl(source.url.split('?')[0]!.split('#')[0]!) && /^\d{4}-\d{2}-\d{2}$/.test(source.read) && !Number.isNaN(Date.parse(source.read)) && source.read <= today) ? '' : 'sources needs one to five https pages, each with read as YYYY-MM-DD, not in the future',
  ].filter(Boolean)
  if (faults.length > 0) faulty.add(host.id)
  check(`${host.id}: shape`, faults.length === 0, `${at}: ${faults.join('; ')}`)
}
check('every keyEnv name is withheld from the commands Mercury runs', hosts.every(host => host.keyEnv.every(name => (keyHostEnvNames() as readonly string[]).includes(name) && (CHILD_WITHHELD_CREDENTIAL_ENV_VARS as readonly string[]).includes(name))), 'CHILD_WITHHELD_CREDENTIAL_ENV_VARS in src/models/sign-in/credentials/credentialEnvSpellings.ts must hold every keyEnv name')
const walked = hosts.filter(host => !faulty.has(host.id))
if (faulty.size > 0) console.log(`  not walked until the shape is mended: ${[...faulty].join(', ')}`)

console.log('\n3 · every host carries a key, a model list and a turn through Mercury\'s road, on loopback')
const engine = startWarmthEngine()
const fetchBefore = globalThis.fetch
type Seen = { method: string; path: string; headers: Record<string, string> }
let current: Host | undefined
let seen: Seen[] = []
let stray: string[] = []
let listed: unknown[] = []
let listStatus = 200
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const address = typeof input === 'string' || input instanceof URL ? String(input) : input.url
  if (new URL(address).hostname === '127.0.0.1') return fetchBefore(input, init)
  if (current === undefined || !(address === current.baseUrl || address.startsWith(`${current.baseUrl}/`))) {
    stray.push(address)
    return new Response('the walker stays on loopback', { status: 599 })
  }
  const path = address.slice(current.baseUrl.length)
  const headers: Record<string, string> = {}
  new Headers(init?.headers ?? (typeof input === 'object' && 'headers' in input ? input.headers : undefined)).forEach((value, name) => { headers[name.toLowerCase()] = value })
  seen.push({ method: (init?.method ?? 'GET').toUpperCase(), path, headers })
  if (path === '/models') return listStatus === 200 ? Response.json({ object: 'list', data: listed }) : new Response('the walker refuses the list', { status: listStatus })
  return fetchBefore(`${engine.base}/${current.id}${path}`, init)
}) as typeof fetch

try {
  for (const host of walked) {
    current = host
    seen = []
    stray = []
    const key = `walker-key-${host.id}`
    const envName = host.keyEnv[0]!
    const first: KeyHost['models'][number] = host.models[0] ?? { id: 'walker/live-only' }
    const decoys = (host.skip ?? []).length > 0 ? ['walker-text-embedding-probe', 'walker-whisper-probe', 'walker-rerank-probe'].filter(id => (host.skip ?? []).some((source: string) => new RegExp(source, 'i').test(id))) : []
    const backs = host.needsReasoningBack ?? []
    const backsOn = (id: string): boolean => backs.some((source: string) => new RegExp(source, 'i').test(id))
    const backModel = backs.length === 0 ? undefined : host.models.find(model => backsOn(model.id))?.id ?? backs.map(plainPattern).find((sample: string | undefined) => sample !== undefined && sample !== '.') ?? 'walker/live-only'
    listed = [...host.models.map(model => ({ id: model.id, object: 'model' })), { id: 'walker/live-only', object: 'model', context_length: 4096 }, ...decoys.map(id => ({ id, object: 'model' })), ...(backModel !== undefined && backModel !== 'walker/live-only' && !host.models.some(model => model.id === backModel) ? [{ id: backModel, object: 'model' }] : [])]
    check(`${host.id}: off with no key`, !configuredCompatEndpoints().some((endpoint: { name: string }) => endpoint.name === host.id), `a host must not stand in the endpoint list before a key is present (${envName} is set in this environment, or a key is stored in the scratch home)`)
    const keyless: string = compatModelRefusal(`compat/${host.id}/${first.id}`) ?? ''
    check(`${host.id}: with no key its model is refused with the host named and ${host.addressIsYours === true ? 'the two ways to set a gateway up' : 'where the key goes'}`, keyless.includes(host.label) && keyless.includes(`/logins compat/${host.id}`) && keyless.includes(host.addressIsYours === true ? `compatProvider.${host.id}.baseUrl` : envName), `it said "${keyless}"; compatModelRefusal in src/models/roads/openaicompat/compatAccounts.ts names the host a model needs a key for`)
    check(`${host.id}: a string that names the host and no model is not told a key is missing`, !(compatModelRefusal(`compat/${host.id}/`) ?? '').includes(host.label))
    process.env[envName] = key
    try {
      const endpoint = configuredCompatEndpoints().find((entry: { name: string }) => entry.name === host.id)
      check(`${host.id}: on as the endpoint compat/${host.id} once ${envName} is set`, endpoint?.builtIn === true && endpoint.named === true && endpoint.baseUrl === host.baseUrl && endpoint.dialect === host.dialect && endpoint.label === host.label)
      const resolved = resolveCompatApiKey(process.env, host.id)
      check(`${host.id}: the key is read from ${envName}`, resolved?.key === key && resolved.envName === envName && endpoint !== undefined && isCompatEndpointCredentialed(endpoint))
      const accountRows: { name: string; signedIn: boolean; envPinned: boolean; kindLabel: string; identity: string; removal?: { route: string; envVar?: string } }[] = compatSlots({}).filter((slot: { name: string }) => slot.name === host.id)
      check(`${host.id}: its account row reads signed in from ${envName}, and names that variable as the one to unset`, accountRows.some(slot => slot.signedIn && slot.envPinned && slot.identity.startsWith(`${envName} (env)`) && slot.removal?.route === 'env' && slot.removal.envVar === envName), `its rows were ${JSON.stringify(accountRows.map(slot => [slot.kindLabel, slot.signedIn, slot.removal?.envVar]))}; compatSlots in src/models/roads/account-slots/compat.ts takes an endpoint's environment name from resolveCompatApiKey, so a host keyed by its own variable is not listed as not signed in`)
      if (endpoint === undefined) continue
      await refreshCompatCatalogues({ name: host.id, force: true })
      const lists = seen.filter(row => row.path === '/models')
      if (host.liveList) {
        check(`${host.id}: the list is asked for at ${host.baseUrl}/models with the key as a bearer`, lists.length === 1 && lists[0]!.method === 'GET' && lists[0]!.headers.authorization === `Bearer ${key}`, `saw ${JSON.stringify(lists.map(row => [row.method, row.headers.authorization === `Bearer ${key}`]))}`)
        check(`${host.id}: its own headers ride the list request`, Object.entries(host.headers ?? {}).every(([name, value]) => lists[0]?.headers[name.toLowerCase()] === value))
        const ids: string[] = compatEndpointModelIds(endpoint)
        check(`${host.id}: the live list stands, without the ids skip names`, host.models.every(model => ids.includes(model.id)) && ids.includes('walker/live-only') && decoys.every(id => !ids.includes(id)), `listed ${ids.join(', ')}`)
        if (host.models.length > 0) {
          listStatus = 403
          await refreshCompatCatalogues({ name: host.id, force: true })
          listStatus = 200
          const rows: { value: string; description?: string }[] = namedCompatModelOptions().filter((row: { value: string }) => row.value.startsWith(`compat/${host.id}/`))
          check(`${host.id}: when the list does not answer, the file's models stand and each row says so`, JSON.stringify(compatEndpointModelIds(endpoint)) === JSON.stringify(host.models.map(model => model.id)) && rows.length === host.models.length && rows.every(row => row.description?.includes('did not list its models') === true), `ids ${compatEndpointModelIds(endpoint).join(', ') || 'none'}; rows ${JSON.stringify(rows.map(row => [row.value, row.description])).slice(0, 300)}`)
          await refreshCompatCatalogues({ name: host.id, force: true })
        }
      } else {
        check(`${host.id}: no list is asked for (liveList is false)`, lists.length === 0)
        check(`${host.id}: the file's models stand`, JSON.stringify(compatEndpointModelIds(endpoint)) === JSON.stringify(host.models.map(model => model.id)))
      }
      if (first.contextWindow !== undefined) check(`${host.id}: ${first.id} takes its window from the file (${first.contextWindow})`, compatContextWindowFor(`compat/${host.id}/${first.id}`) === first.contextWindow)
      api.switchSession(randomUUID())
      engine.state.call = { name: 'WarmthEcho', arguments: '{"text":"hello"}' }
      const before = engine.captures.length
      const opening = api.createUserMessage({ content: 'Call the echo tool with hello.' })
      const rows = await turn(api, `compat/${host.id}/${first.id}`, [opening], { owner: `walker-${host.id}` })
      const sent = engine.captures.slice(before)
      const wanted = host.dialect === 'responses' ? '/responses' : '/chat/completions'
      const turnRequest = seen.find(row => row.path === wanted)
      check(`${host.id}: the turn goes to ${host.baseUrl}${wanted} with the key as a bearer`, turnRequest?.method === 'POST' && turnRequest.headers.authorization === `Bearer ${key}`, `saw ${seen.map(row => `${row.method} ${row.path}`).join(', ')}`)
      check(`${host.id}: its own headers ride the turn`, Object.entries(host.headers ?? {}).every(([name, value]) => turnRequest?.headers[name.toLowerCase()] === value))
      if (host.sessionAffinityHeader !== undefined) check(`${host.id}: ${host.sessionAffinityHeader} rides the turn with the session's id`, (turnRequest?.headers[host.sessionAffinityHeader.toLowerCase()] ?? '').length > 0, `the turn's headers were ${Object.keys(turnRequest?.headers ?? {}).join(', ')}`)
      check(`${host.id}: the model is sent as ${first.id}`, sent.length > 0 && sent.every(capture => capture.body.model === first.id), `sent ${sent.map(capture => String(capture.body.model)).join(', ')}`)
      const calls = rows.flatMap(row => row.message.content).filter((block: { type: string }) => block.type === 'tool_use')
      check(`${host.id}: the reply's tool call comes back whole`, rows.every(row => !row.isApiErrorMessage) && calls.length === 1 && calls[0].name === 'WarmthEcho' && calls[0].input?.text === 'hello', `rows ${JSON.stringify(rows.map(row => row.message.content)).slice(0, 300)}`)
      const body = sent[0]?.body ?? {}
      const capName = host.dialect === 'responses' ? 'max_output_tokens' : host.replyCapField ?? 'max_tokens'
      const capsIn = (sentBody: Record<string, unknown>): string => JSON.stringify(Object.fromEntries(['max_tokens', 'max_completion_tokens', 'max_output_tokens'].filter(name => sentBody[name] !== undefined).map(name => [name, sentBody[name]])))
      const onlyCap = (sentBody: Record<string, unknown>, most: number | undefined): boolean => typeof sentBody[capName] === 'number' && (sentBody[capName] as number) > 0 && (most === undefined || (sentBody[capName] as number) <= most) && ['max_tokens', 'max_completion_tokens', 'max_output_tokens'].filter(name => name !== capName).every(name => sentBody[name] === undefined)
      if (host.needsReplyCap === true) {
        const most = Math.min(getModelMaxOutputTokens(`compat/${host.id}/${first.id}`).default, first.maxOutputTokens ?? Infinity)
        check(`${host.id}: an ordinary turn sends a reply cap as ${capName}, at most ${most}`, onlyCap(body, most), `the turn's caps were ${capsIn(body)}; needsReplyCap is read through hostRequestFacts in src/models/roads/openaicompat/hostRequest.ts, which sets outputCeiling in compatCallModel.ts`)
      }
      for (const name of host.neverSend ?? []) check(`${host.id}: ${name} is never sent`, body[name] === undefined, `the turn sent ${name}; neverSend becomes the lane's neverSends, dropped in makeRequestExtra (src/models/roads/openaicompat/chat-call-model/prepare.ts)`)
      for (const [name, value] of Object.entries(host.alwaysSend ?? {})) check(`${host.id}: ${name} rides every turn as ${JSON.stringify(value)}`, JSON.stringify(body[name]) === JSON.stringify(value), `the turn sent ${name}: ${JSON.stringify(body[name])}; alwaysSend is merged by shapeHostExtras in src/models/roads/openaicompat/hostRequest.ts`)
      if (host.replyCapField !== undefined || first.maxOutputTokens !== undefined) {
        const asked = first.contextWindow ?? 1_000_000
        const beforeCapped = engine.captures.length
        await cappedTurn(`compat/${host.id}/${first.id}`, [opening], `walker-${host.id}`, asked)
        const capped = engine.captures.slice(beforeCapped)[0]?.body ?? {}
        check(`${host.id}: a cap the road sends rides as ${capName}${first.maxOutputTokens !== undefined ? ` and stops at ${first.maxOutputTokens}` : ''}`, onlyCap(capped, first.maxOutputTokens), `asked ${asked}, the request's caps were ${capsIn(capped)}; shapeHostExtras in src/models/roads/openaicompat/hostRequest.ts names the cap and holds it at the file model's maxOutputTokens`)
      }
      if (backModel !== undefined) {
        const backRows = backModel === first.id ? rows : await turn(api, `compat/${host.id}/${backModel}`, [opening], { owner: `walker-${host.id}` })
        const call = backRows.flatMap(row => row.message.content).find((block: { type: string }) => block.type === 'tool_use')
        engine.state.call = undefined
        const beforeBack = engine.captures.length
        await turn(api, `compat/${host.id}/${backModel}`, [opening, ...backRows, api.createUserMessage({ content: [{ type: 'tool_result', tool_use_id: call?.id ?? 'call-warmth', content: 'hello' }] })], { owner: `walker-${host.id}` })
        const back = engine.captures.slice(beforeBack)[0]?.body
        check(`${host.id}: on ${backModel} the second turn sends the first turn's reasoning back`, (back?.messages ?? []).some((row: { role?: string; reasoning_content?: unknown }) => row.role === 'assistant' && row.reasoning_content === 'thinking'), `the second turn's assistant rows were ${JSON.stringify((back?.messages ?? []).filter((row: { role?: string }) => row.role === 'assistant')).slice(0, 300)}; needsReasoningBack sets keepsReasoningHistory in compatCallModel.ts through hostNeedsReasoningBack`)
        const pictured = api.createUserMessage({ content: [{ type: 'text', text: 'Call the echo tool with hello.' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: oversizedImage } }] })
        const beforeEdited = engine.captures.length
        await turn(api, `compat/${host.id}/${backModel}`, [pictured, ...backRows, api.createUserMessage({ content: [{ type: 'tool_result', tool_use_id: call?.id ?? 'call-warmth', content: 'hello' }] })], { owner: `walker-${host.id}-edited` })
        const edited = engine.captures.slice(beforeEdited)[0]?.body
        check(`${host.id}: on ${backModel}, after an earlier image is resized for the request, the reasoning still goes back`, (edited?.messages ?? []).some((row: { role?: string; reasoning_content?: unknown }) => row.role === 'assistant' && row.reasoning_content === 'thinking'), `the turn's assistant rows were ${JSON.stringify((edited?.messages ?? []).filter((row: { role?: string }) => row.role === 'assistant')).slice(0, 300)}; keepsReasoningThroughEdits skips stripThinkingFromIndex in chat-call-model/prepare.ts for a model needsReasoningBack matches`)
      }
      check(`${host.id}: nothing left loopback`, stray.length === 0, `asked for ${stray.join(', ')}`)
    } finally {
      delete process.env[envName]
      engine.state.call = undefined
    }
  }

  console.log('\n4 · a settings block that takes a host\'s name is the user\'s own endpoint, as in 1.1.3, save the address choice the host\'s card writes')
  const elsewhere = 'https://elsewhere.invalid/v1'
  const named = (id: string): { baseUrl: string; builtIn?: true; label: string; models: string[]; dialect?: string } | undefined => configuredCompatEndpoints().find((entry: { name: string }) => entry.name === id)
  const where = 'configuredCompatEndpoints and builtInKeyHost in src/models/roads/openaicompat/compatAccounts.ts'
  for (const host of walked) {
    const envName = host.keyEnv[0]!
    const gateway = host.addressIsYours === true
    process.env[envName] = `walker-key-${host.id}`
    try {
      settle({ [host.id]: { baseUrl: host.baseUrl, models: ['walker-own-model'], headers: { 'x-walker-own': 'yes' } } })
      const written = named(host.id)
      const fromEnv = (): boolean => resolveCompatApiKey(process.env, host.id)?.envName === envName
      check(`${host.id}: a block a user wrote at the host's own address stays his endpoint: his name, his models, the chat dialect, and no key from ${envName}${gateway ? ' unless it is his gateway' : ''}`, written !== undefined && written.builtIn !== true && written.label === host.id && JSON.stringify(written.models) === '["walker-own-model"]' && written.dialect === undefined && fromEnv() === gateway, `${where} must leave a settings endpoint as 1.1.3 built it`)
      delete process.env[envName]
      check(`${host.id}: that endpoint still runs with no key, as in 1.1.3`, written !== undefined && isCompatEndpointCredentialed(written), `${where}: only a built-in host needs a key`)
      process.env[envName] = `walker-key-${host.id}`
      settle({ [host.id]: { baseUrl: host.baseUrl } })
      check(`${host.id}: a block that holds only the host's own address is the user's endpoint too`, named(host.id)?.builtIn !== true && fromEnv() === gateway)
      for (const address of host.otherAddresses ?? []) {
        settle({ [host.id]: { baseUrl: address } })
        const chosen = named(host.id)
        check(`${host.id}: a block that holds only ${address} is the host at that address, its key read from ${envName}`, chosen?.baseUrl === address && chosen.builtIn === true && chosen.label === host.label && chosen.dialect === host.dialect && fromEnv(), `${where} read the address choice through keyHostAlsoAt`)
        for (const [what, beside] of Object.entries({ models: { models: ['walker-own-model'] }, label: { label: 'Mine' }, headers: { headers: { 'x-walker-own': 'yes' } }, keyCommand: { keyCommand: 'true' }, hostPodId: { hostPodId: 'walker' }, sessionAffinityHeader: { sessionAffinityHeader: 'x-walker-session' }, dialect: { dialect: 'chat-completions' } })) {
          settle({ [host.id]: { baseUrl: address, ...beside } })
          check(`${host.id}: ${address} with ${what} beside it in the block is the user's own endpoint`, named(host.id)?.builtIn !== true && fromEnv() === gateway, `chosenHostAddress in src/models/roads/openaicompat/compatAccounts.ts takes a block for the address choice only when it holds nothing but baseUrl`)
        }
        delete process.env[envName]
        settle({ [host.id]: { baseUrl: address } })
        const unkeyed: string = compatModelRefusal(`compat/${host.id}/walker-model`) ?? ''
        check(`${host.id}: the address choice with no key is not offered, and its model is refused with the host named`, named(host.id) === undefined && unkeyed.includes(host.label) && unkeyed.includes(`/logins compat/${host.id}`), `it said "${unkeyed}"`)
        process.env[envName] = `walker-key-${host.id}`
      }
      settle({ [host.id]: { baseUrl: elsewhere } })
      const own = named(host.id)
      check(gateway ? `${host.id}: at the user's own address the key is still read from ${envName}` : `${host.id}: at an address its file does not name it is the user's endpoint, and ${envName} is not sent there`, own?.baseUrl === elsewhere && own.builtIn !== true && fromEnv() === gateway, 'a key from a host\'s environment names goes only to the host, or to a gateway the user runs')
      if (host.alwaysSend !== undefined || host.needsReplyCap === true) {
        const model = host.models[0]?.id ?? 'walker/live-only'
        const turnAt = async (address: string): Promise<Record<string, any>> => {
          current = { ...host, baseUrl: address }
          listed = [{ id: model, object: 'model' }]
          await refreshCompatCatalogues({ name: host.id, force: true })
          api.switchSession(randomUUID())
          const beforeAt = engine.captures.length
          await turn(api, `compat/${host.id}/${model}`, [api.createUserMessage({ content: 'Say hello.' })], { owner: `walker-${host.id}-settings` })
          return engine.captures.slice(beforeAt)[0]?.body ?? {}
        }
        const capFields = ['max_tokens', 'max_completion_tokens']
        const ownBody = await turnAt(elsewhere)
        check(`${host.id}: at an address its file does not name the turn carries none of the host's request fields, as in 1.1.3`, ownBody.model === model && Object.keys(host.alwaysSend ?? {}).every(name => ownBody[name] === undefined) && (host.needsReplyCap !== true || capFields.every(name => ownBody[name] === undefined)), `the turn sent ${JSON.stringify(ownBody).slice(0, 300)}; hostRequestFacts in src/models/roads/openaicompat/hostRequest.ts answers only for a built-in endpoint`)
        const other = host.otherAddresses?.[0]
        if (other !== undefined) {
          settle({ [host.id]: { baseUrl: other } })
          const hostBody = await turnAt(other)
          check(`${host.id}: a block holding only baseUrl at ${other} is the host, and its turn carries the host's request fields`, hostBody.model === model && Object.entries(host.alwaysSend ?? {}).every(([name, value]) => JSON.stringify(hostBody[name]) === JSON.stringify(value)) && (host.needsReplyCap !== true || typeof hostBody[host.replyCapField ?? 'max_tokens'] === 'number'), `the turn sent ${JSON.stringify(hostBody).slice(0, 300)}`)
        }
        current = undefined
      }
    } finally {
      settle()
      delete process.env[envName]
    }
  }

  console.log('\n5 · beside the one unnamed endpoint of 1.1.3 no built-in host is offered, and every string stays that endpoint\'s')
  const slotBase = 'http://127.0.0.1:9/v1'
  const target = (model: string): string => { const resolved = compatModelEndpoint(model); return resolved ? `${resolved.endpoint.baseUrl} ${resolved.wireId}` : 'nowhere' }
  process.env.MERCURY_COMPAT_BASE_URL = slotBase
  for (const host of walked) process.env[host.keyEnv[0]!] = `walker-key-${host.id}`
  try {
    for (const listedBySlot of [false, true]) {
      if (listedBySlot) process.env.MERCURY_COMPAT_MODELS = 'walker-listed-model'
      const standing: { name: string; named: boolean }[] = configuredCompatEndpoints()
      check(`with every host's key set and an unnamed endpoint that lists ${listedBySlot ? 'one model' : 'no models'}, the unnamed endpoint stands alone`, standing.length === 1 && standing[0]!.named === false, `the endpoints were ${standing.map(entry => entry.name).join(', ')}; configuredCompatEndpoints in src/models/roads/openaicompat/compatAccounts.ts adds no built-in host beside an unnamed endpoint`)
      const moved = walked.flatMap(host => [...host.models.map(model => model.id), 'walker-unlisted'].map(id => `compat/${host.id}/${id}`)).filter(model => target(model) !== `${slotBase} ${model.slice('compat/'.length)}`)
      check(`every compat/<host>/<model> string, a host's file models among them, is still that endpoint's model`, moved.length === 0, `${moved.length} went elsewhere, the first ${moved[0]} to ${moved[0] === undefined ? '' : target(moved[0])}`)
      const read = walked.filter(host => resolveCompatApiKey(process.env, host.id) !== undefined).map(host => host.id)
      check('no host\'s key is read there, a gateway\'s included', read.length === 0, `a key was read for ${read.join(', ')}; builtInKeyHost in src/models/roads/openaicompat/compatAccounts.ts answers no host beside an unnamed endpoint`)
    }
  } finally {
    delete process.env.MERCURY_COMPAT_BASE_URL
    delete process.env.MERCURY_COMPAT_MODELS
    for (const host of walked) delete process.env[host.keyEnv[0]!]
  }

  console.log('\n6 · where a vendor documents a short or required output limit, every file model sends a reply cap above it on an ordinary turn')
  const shortDefaults: readonly { host: string; vendorDefault: number; page: string }[] = [
    { host: 'arkanecloud', vendorDefault: 512, page: 'https://docs.arkanecloud.com/arkane-cloud/api-reference/api-reference/chat-completions.md' },
    { host: 'baseten', vendorDefault: 4096, page: 'https://docs.baseten.co/reference/inference-api/chat-completions' },
    { host: 'gmi-cloud', vendorDefault: 2000, page: 'https://docs.gmicloud.ai/inference-engine/api-reference/llm-api-reference.md' },
    { host: 'novita', vendorDefault: 0, page: 'https://docs.novita.ai/api-reference/model-apis-llm-create-chat-completion' },
    { host: 'qianfan', vendorDefault: 4096, page: 'https://cloud.baidu.com/doc/qianfan-docs/s/7m95lyy43' },
    { host: 'singularityapi-dev', vendorDefault: 8192, page: 'https://docs.singularityapi.dev/get-started/models-pricing.md' },
  ]
  for (const row of shortDefaults) {
    const host = walked.find(entry => entry.id === row.host)
    check(`${row.host} is a built-in key host the walker carries`, host !== undefined, `src/models/hosts/${row.host}.ts is gone or its shape is faulty; mend the shape, or drop its row here if the host is gone`)
    if (host === undefined) continue
    current = host
    stray = []
    listed = host.models.map(model => ({ id: model.id, object: 'model' }))
    const envName = host.keyEnv[0]!
    process.env[envName] = `walker-key-${host.id}`
    try {
      await refreshCompatCatalogues({ name: host.id, force: true })
      const capName = host.replyCapField ?? 'max_tokens'
      const owed = row.vendorDefault === 0 ? 'the cap the vendor requires' : `a cap above the vendor's default of ${row.vendorDefault}`
      for (const model of host.models) {
        api.switchSession(randomUUID())
        const before = engine.captures.length
        await turn(api, `compat/${host.id}/${model.id}`, [api.createUserMessage({ content: 'Say hello.' })], { owner: `walker-${host.id}-reply-default` })
        const body: Record<string, unknown> = engine.captures.slice(before)[0]?.body ?? {}
        const cap = body[capName]
        check(`${host.id}: an ordinary turn on ${model.id} sends ${owed} as ${capName}${model.maxOutputTokens !== undefined ? `, at most ${model.maxOutputTokens}` : ''}`,
          typeof cap === 'number' && cap > row.vendorDefault && (model.maxOutputTokens === undefined || cap <= model.maxOutputTokens),
          `the turn sent ${capName}: ${JSON.stringify(cap)}; ${row.page} gives a reply ${row.vendorDefault === 0 ? 'no default' : `${row.vendorDefault} tokens`} when none is sent, so src/models/hosts/${host.id}.ts needs needsReplyCap: true (read by hostRequestFacts in src/models/roads/openaicompat/hostRequest.ts)`)
      }
      check(`${host.id}: nothing left loopback while its reply caps were read`, stray.length === 0, `asked for ${stray.join(', ')}`)
    } finally {
      delete process.env[envName]
    }
  }
  current = undefined
} finally {
  globalThis.fetch = fetchBefore
  engine.close()
}

console.log(`\n${failures === 0 ? `KEY HOSTS GREEN — ${hosts.length} hosts: one file each, one line each in all.ts, each carried through the custom-endpoint road on loopback; none run live` : `KEY HOSTS RED — ${failures} failing`}`)
process.exit(failures === 0 ? 0 : 1)
