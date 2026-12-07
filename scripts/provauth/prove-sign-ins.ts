#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { proofHome } from '../lib/hermetic.ts'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import ts from 'typescript'
import { join } from 'node:path'
import { readImports, staticPairs } from '../lib/importCycle.ts'
import { prepare, root, startWarmthEngine, turn } from '../provider-compat/compatWarmthFixture.ts'
import { startStandInServer, type Seen, type StandIn } from './lib/signInStandIn.ts'
import type { Login, SignIn, SignInField, SignInUi } from '../../src/models/sign-in/slot/signIn.ts'
import type { SignInCard, SignInCardView } from '../../src/models/sign-in/slot/card.ts'

let failures = 0
let passes = 0
let last = 'nothing yet'
function check(label: string, ok: boolean, remedy = ''): void {
  if (ok) passes++
  else failures++
  last = label
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && remedy ? ` — ${remedy}` : ''}`)
}
const WALK_DEADLINE_MS = 240_000
const overdue = setTimeout(() => {
  console.log(`\nSIGN-INS RED — the walker did not finish in ${WALK_DEADLINE_MS / 1000} s; the last check it reached was "${last}". A sign-in or its stand-in is waiting for something that never comes: a page nobody opens, a poll nobody answers, a field nobody types.`)
  process.exit(1)
}, WALK_DEADLINE_MS)

const walkerHome = mkdtempSync(join(tmpdir(), 'walker-home-'))
process.env.HOME = walkerHome
process.env.USERPROFILE = walkerHome
process.env.APPDATA = join(walkerHome, 'AppData', 'Roaming')
process.env.LOCALAPPDATA = join(walkerHome, 'AppData', 'Local')
delete process.env.XDG_DATA_HOME
delete process.env.XDG_CONFIG_HOME
const api = await prepare()
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]']
const fetchBefore = globalThis.fetch
const stray: string[] = []
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const address = typeof input === 'string' || input instanceof URL ? String(input) : input.url
  if (LOOPBACK.includes(new URL(address).hostname)) return fetchBefore(input, init)
  stray.push(address)
  return new Response('the walker stays on loopback', { status: 599 })
}) as typeof fetch
const engine = startWarmthEngine()
const standIns = startStandInServer((path, body) => fetchBefore(`${engine.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }))
process.env.MERCURY_SIGN_IN_STAND_IN = standIns.origin

const slotDir = `${root}/src/models/sign-in/slot`
const AT = 'src/models/sign-in/slot'
let all: Record<string, SignIn>
try {
  all = await import(`${slotDir}/all.ts`)
} catch (error) {
  console.log(`SIGN-INS RED — ${AT}/all.ts did not load (${error instanceof Error ? error.message : String(error)}): each line names a folder that holds signIn.ts, and a merge can repeat a line. Keep one line a sign-in (sort -u the file) and give each line its folder.`)
  process.exit(1)
}
const { signIns, signInStoreName } = await import(`${slotDir}/list.ts`)
const store = await import(`${slotDir}/store.ts`)
const { runSignIn } = await import(`${slotDir}/run.ts`)
const { freshSignIn } = await import(`${slotDir}/refresh.ts`)
const road = await import(`${slotDir}/road.ts`)
const reach = await import(`${slotDir}/reach.ts`)
const { signInRows, signInRowsInto, offeredSignIn } = await import(`${slotDir}/rows.ts`)
const { signInFeed, signInFeedStands } = await import(`${slotDir}/feed.ts`)
const { keeper } = await import(`${slotDir}/keeper.ts`)
const { signInCard, signInCardLegend, signInCardLines } = await import(`${slotDir}/card.ts`)
const { signInAuthLogin } = await import(`${root}/src/commands/verbs/signInAuth.ts`)
const { neededWords } = await import(`${slotDir}/words.ts`)
const { keyHosts, keyHostEnvNames } = await import(`${root}/src/models/hosts/keyHost.ts`)
const { PROVIDER_CREDENTIAL_ENV_VARS, CHILD_WITHHELD_CREDENTIAL_ENV_VARS, ALL_PROVIDER_CREDENTIAL_ENV_VARS } = await import(`${root}/src/models/sign-in/credentials/credentialEnvSpellings.ts`)
const { isRankedWireEffort } = await import(`${root}/src/models/facts/pins/gptPins.ts`)
const accounts = await import(`${root}/src/models/roads/openaicompat/compatAccounts.ts`)
const catalogue = await import(`${root}/src/models/roads/openaicompat/compatCatalogue.ts`)
const { hostRequestFacts, hostNeedsReasoningBack } = await import(`${root}/src/models/roads/openaicompat/hostRequest.ts`)
const { deriveFamilySlotGroups } = await import(`${root}/src/models/roads/accountSlots.ts`)
const { evaluateComputedDefault, gatherComputedDefaultFacts, resetComputedDefaultMemo } = await import(`${root}/src/models/catalogue/computedDefault.ts`)
const { anyProviderSignedIn, choiceSignOuts, namedOnlyFamilies, runWithModelChoice } = await import(`${root}/src/models/roads/providerUsage.ts`)
const { resetProviderSnapshotMemo } = await import(`${root}/src/models/roads/modelRegistry.ts`)
const { executeSlotRemoval, signOutEveryEngineCredential } = await import(`${root}/src/models/roads/account-slots/removal.ts`)
const { readSignInRefusal } = await import(`${root}/src/models/roads/signInRefusal.ts`)
const { PROVIDER_ID_SPACES } = await import(`${root}/src/models/roads/idSpaces.ts`)
const { loginFamilyRows } = await import(`${root}/src/models/sign-in/flow-cards/loginFamilyRows.ts`)
const { normalizeTerminalAuthFamily } = await import(`${root}/src/commands/verbs/providerAuth.ts`)
const { authChecks } = await import(`${root}/src/platform/health/sections/auth.ts`)
const { sessionSecretValues } = await import(`${root}/src/platform/secrets/redactSecrets.ts`)
const { resetSettingsCache } = await import(`${root}/src/platform/settings/settingsCache.ts`)
const { settingsEnvironmentValues } = await import(`${root}/src/platform/environment/settingsEnv.ts`)

const listed: readonly SignIn[] = signIns()
const ids = listed.map(signIn => signIn.id)
const camel = (id: string): string => id.replace(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase())
const sha256 = (value: string): string => createHash('sha256').update(value).digest('base64url')
const storeFile = (id: string): string => join(proofHome, signInStoreName(id))
const stored = (id: string): { since?: number; borrowed?: boolean; login?: Login } | undefined => (existsSync(storeFile(id)) ? (JSON.parse(readFileSync(storeFile(id), 'utf8')) as { login?: Login }) : undefined)
const switchedOn = Object.fromEntries(listed.flatMap(signIn => (signIn.offUnless === undefined ? [] : [[signIn.offUnless.slice('credentials.'.length), true]])))
const settings = (compatProvider: unknown): void => {
  writeFileSync(join(proofHome, 'settings.json'), JSON.stringify({ credentials: switchedOn, ...(compatProvider === undefined ? {} : { compatProvider }) }))
  resetSettingsCache()
}
const endpointOf = (id: string): { name: string; builtIn?: true; named: boolean; baseUrl: string; label: string; dialect?: string } | undefined => accounts.configuredCompatEndpoints().find((endpoint: { name: string }) => endpoint.name === id)
const slotOf = (id: string, kind = 'sign-in'): { id: string; signedIn: boolean; expired?: boolean; identity: string; removal: { route: string } } | undefined =>
  deriveFamilySlotGroups().flatMap((group: { slots: { id: string }[] }) => group.slots).find((each: { id: string }) => each.id === `openai-compat:${id}:${kind}`)
const wordsOf = (rows: { isApiErrorMessage?: boolean; message: { content: { type: string; text?: string }[] } }[], errors: boolean): string =>
  rows.filter(row => Boolean(row.isApiErrorMessage) === errors).flatMap(row => row.message.content).flatMap(block => (block.type === 'text' && block.text ? [block.text] : [])).join(' ')
const callsOf = (rows: { message: { content: { type: string; name?: string; input?: { text?: string } }[] } }[]): { name?: string; input?: { text?: string } }[] => rows.flatMap(row => row.message.content).filter(block => block.type === 'tool_use')
const filesHolding = (secrets: readonly string[], dir = proofHome): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return filesHolding(secrets, path)
    const text = entry.isFile() ? readFileSync(path, 'latin1') : ''
    return secrets.some(secret => text.includes(secret)) ? [path] : []
  })

interface Page {
  address: string
  status?: number
  text?: string
}

interface Surface {
  ui: SignInUi
  said: string[]
  opened: { url: string; code?: string }[]
  asked: SignInField[]
  typedSecrets: string[]
  withdrawn: string[]
  stop(): void
  landed(): Promise<Page[]>
}

async function browse(url: string): Promise<Page> {
  let address = url
  for (let hop = 0; hop < 8; hop++) {
    const at = URL.canParse(address) ? new URL(address) : undefined
    if (at === undefined || at.protocol !== 'http:' || !LOOPBACK.includes(at.hostname)) return { address }
    const response = await fetchBefore(address, { redirect: 'manual' })
    const location = response.headers.get('location')
    const text = await response.text()
    if (response.status < 300 || response.status >= 400 || location === null) return { address, status: response.status, text }
    address = new URL(location, address).href
  }
  return { address }
}

function surfaceFor(typed: Readonly<Record<string, string>> = {}): Surface {
  const controller = new AbortController()
  const pages: Promise<Page>[] = []
  const surface: Surface = {
    said: [],
    opened: [],
    asked: [],
    typedSecrets: [],
    withdrawn: [],
    stop: () => controller.abort(),
    landed: () => Promise.all(pages),
    ui: {
      signal: controller.signal,
      say: words => void surface.said.push(words),
      open: page => {
        surface.opened.push(page)
        pages.push(browse(page.url))
      },
      ask: (field, withdrawn) =>
        new Promise((resolve, reject) => {
          surface.asked.push(field)
          withdrawn?.addEventListener('abort', () => void surface.withdrawn.push(field.name), { once: true })
          const answer = typed[field.name] ?? (field.name === 'warning' ? 'yes' : undefined)
          if (answer !== undefined) {
            if (field.secret === true && answer !== '') surface.typedSecrets.push(answer)
            resolve(answer)
            return
          }
          if (field.name === 'redirected') {
            void pages.at(-1)?.then(ended => {
              if (ended.status !== 200) resolve(ended.address)
            })
            return
          }
          if (field.optional !== true) reject(new Error(`the stand-in types nothing for the field '${field.name}' (${field.label}): give it an answer in typed`))
        }),
    },
  }
  return surface
}

console.log(`\nsign-ins: ${listed.length} in the list\n`)
console.log('0 · nothing changes for a user who signs in to nothing')
{
  const groups: string[] = catalogue.namedCompatModelOptions().map((option: { value: string }) => option.value)
  check('no sign-in stands as an endpoint', ids.every(id => endpointOf(id) === undefined))
  check('/model has no row for a sign-in', ids.every(id => !groups.some(value => value.includes(`compat/${id}`))) && ids.every(id => !accounts.compatSlotModelIds().some((model: string) => model.startsWith(`compat/${id}/`))))
  check('no file was written under the home', !readdirSync(proofHome).some(name => name.startsWith('.signin-')), readdirSync(proofHome).join(', '))
  check('no request was made', standIns.log.length === 0 && stray.length === 0, [...standIns.log.map(seen => seen.host), ...stray].join(', '))
}

console.log('\n1 · every folder has its line in all.ts and its stand-in, and every line its folder')
const folders = readdirSync(slotDir, { withFileTypes: true }).filter(entry => entry.isDirectory() && existsSync(join(slotDir, entry.name, 'signIn.ts'))).map(entry => entry.name).sort()
const STAND_INS = 'scripts/provauth/fixtures/sign-ins'
const standInFiles = readdirSync(`${root}/${STAND_INS}`).filter(name => name.endsWith('.ts')).map(name => name.slice(0, -3)).sort()
for (const id of folders) check(`${id}/signIn.ts is exported from all.ts as ${camel(id)}`, all[camel(id)]?.id === id, `add this line to ${AT}/all.ts: export { signIn as ${camel(id)} } from './${id}/signIn.js' (and the module's id must be '${id}')`)
for (const [name, signIn] of Object.entries(all)) check(`all.ts export ${name} has its folder ${signIn.id}/`, folders.includes(signIn.id) && camel(signIn.id) === name, `${AT}/${signIn.id}/signIn.ts must exist and the export must be named ${camel(signIn.id)}`)
const standInOf = new Map<string, StandIn>()
for (const id of ids) {
  const file = `${STAND_INS}/${id}.ts`
  const standIn: StandIn | undefined = standInFiles.includes(id) ? (await import(`${root}/${file}`)).standIn : undefined
  check(`${id} has its stand-in ${file}`, standIn?.id === id, `write ${file} exporting standIn: StandIn with id '${id}': the provider's routes by host and path, what a person types, the secrets it mints (${STAND_INS}/kilo.ts is the worked one)`)
  if (standIn?.id === id) standInOf.set(id, standIn)
}
for (const id of standInFiles) check(`stand-in ${id}.ts has its sign-in`, ids.includes(id), `${STAND_INS}/${id}.ts stands in for no sign-in of all.ts: remove it or add the sign-in`)

console.log('\n2 · every sign-in has the shape the slot reads')
const firstClassEnv = new Set<string>(Object.values(PROVIDER_CREDENTIAL_ENV_VARS as Record<string, readonly string[]>).flat())
const hostEnvNames = new Set<string>(keyHostEnvNames())
const today = new Date().toISOString().slice(0, 10)
const hostPattern = /^(?:\*\.(?=[^.]+\.))?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/
const ROAD_FIELDS = new Set(['model', 'messages', 'tools', 'tool_choice', 'parallel_tool_calls', 'stream', 'stream_options', 'max_tokens', 'max_completion_tokens', 'max_output_tokens', 'reasoning_effort', 'reasoning', 'thinking', 'chat_template_kwargs', 'prompt_cache_key', 'input', 'instructions', 'include', 'store'])
const httpsPage = (value: string): boolean => URL.canParse(value) && new URL(value).protocol === 'https:' && new URL(value).username === ''
function secretName(signIn: SignIn, name: string): boolean {
  if (/(?:KEY|TOKEN|PAT|SECRET|PASSWORD)$/.test(name)) return true
  if (!/CREDENTIALS?$/.test(name)) return false
  const probe = '/walker/a-credentials-file.json'
  return signIn.borrows?.paths({ env: { [name]: probe }, home: '/walker/home', windows: false, fields: {} }).includes(probe) !== true
}
function shapeFaults(signIn: SignIn, others: readonly SignIn[]): string[] {
  const env = signIn.env ?? []
  const shared = signIn.sharedEnv ?? []
  const plain = signIn.plainEnv ?? []
  const taken = others.filter(other => other.id !== signIn.id)
  return [
    /^[a-z0-9-]{1,32}$/.test(signIn.id) && signIn.id !== 'default' ? '' : `id '${signIn.id}' must match [a-z0-9-]{1,32} and not be 'default'`,
    keyHosts().every((host: { id: string }) => host.id !== signIn.id) ? '' : `id '${signIn.id}' is a key host's id (src/models/hosts/${signIn.id}.ts): one name, one endpoint`,
    Object.keys(PROVIDER_CREDENTIAL_ENV_VARS).includes(signIn.id) ? `id '${signIn.id}' is a provider family of Mercury` : '',
    signIn.label.trim() === signIn.label && signIn.label.length > 0 && signIn.label.length <= 40 && !signIn.label.includes(' — ') ? '' : 'label must be 1 to 40 characters with no dash separator',
    taken.every(other => other.label !== signIn.label) && keyHosts().every((host: { label: string }) => host.label !== signIn.label) ? '' : `label '${signIn.label}' is another sign-in's or a key host's`,
    signIn.how.trim() === signIn.how && signIn.how.length > 0 && !signIn.how.endsWith('.') && `${signIn.label} — ${signIn.how}`.length <= 60 ? '' : 'how has no closing full stop, and the row "<label> — <how>" is 60 characters at most: the boot face cuts a longer one with … (composeBootMenuWide in assets/splash/splash-core.mjs)',
    signIn.hosts({}).every(host => hostPattern.test(host)) ? '' : `hosts({}) holds a name that is not a lower-case host or *.<two labels or more> (${signIn.hosts({}).filter(host => !hostPattern.test(host)).join(', ')})`,
    [...env, ...shared, ...plain].every(name => /^[A-Z][A-Z0-9_]*$/.test(name) && !name.startsWith('MERCURY_')) ? '' : 'env, sharedEnv and plainEnv hold upper-case environment names that do not start with MERCURY_',
    env.every(name => /_(?:KEY|TOKEN|PAT)$/.test(name)) ? '' : `env names end _KEY, _TOKEN or _PAT; a name another tool reads belongs in sharedEnv (${env.filter(name => !/_(?:KEY|TOKEN|PAT)$/.test(name)).join(', ')})`,
    plain.every(name => !secretName(signIn, name) && !env.includes(name) && !shared.includes(name) && !firstClassEnv.has(name) && !hostEnvNames.has(name)) ? '' : `plainEnv holds names that carry no secret (an address, an account, a region, the path of a file the sign-in borrows), and none that env or sharedEnv holds (${plain.filter(name => secretName(signIn, name) || env.includes(name) || shared.includes(name)).join(', ')})`,
    env.every(name => !firstClassEnv.has(name) && !hostEnvNames.has(name)) ? '' : `env names a variable a provider or a key host of Mercury already reads (${env.filter(name => firstClassEnv.has(name) || hostEnvNames.has(name)).join(', ')})`,
    taken.every(other => [...(other.env ?? []), ...(other.sharedEnv ?? [])].every(name => !env.includes(name)) && (other.env ?? []).every(name => !shared.includes(name))) ? '' : 'an env name is also another sign-in\'s: one token would sign both in, or be withheld for one and not the other',
    env.every(name => !shared.includes(name)) ? '' : 'a name is in both env and sharedEnv',
    signIn.borrows === undefined || (signIn.borrows.whose.length > 0 && signIn.borrows.whose.length <= 40) ? '' : 'borrows.whose names whose login is read, in 40 characters at most',
    signIn.warning === undefined || (signIn.warning.trim() === signIn.warning && signIn.warning.length > 0) ? '' : 'warning must be words',
    signIn.offUnless === undefined ? (signIn.offNote === undefined ? '' : 'offNote belongs to a sign-in that is off by default (offUnless)') : /^credentials\.[a-z][A-Za-z]*AtOwnRisk$/.test(signIn.offUnless) && signIn.warning !== undefined ? '' : 'offUnless names a key credentials.<name>AtOwnRisk, and a sign-in that is off by default says why in its warning',
    signIn.note === undefined || (signIn.note.length > 0 && signIn.note.length <= 80 && !signIn.note.endsWith('.') && signIn.note === signIn.note.trim()) ? '' : 'note must be one line of 80 characters at most with no closing full stop',
    signIn.sources.length >= 1 && signIn.sources.length <= 5 && signIn.sources.every(source => httpsPage(source.url) && /^\d{4}-\d{2}-\d{2}$/.test(source.read) && !Number.isNaN(Date.parse(source.read)) && source.read <= today) ? '' : 'sources needs one to five https pages, each with read as YYYY-MM-DD, not in the future',
    [signIn.wire, signIn.into, signIn.feeds].filter(kind => kind !== undefined).length === 1 ? '' : 'a sign-in has a wire of its own, goes into a family of Mercury (into) or feeds a tool (feeds), one of the three',
    signIn.feeds === undefined || signIn.feeds === 'web-search' ? '' : `feeds '${String(signIn.feeds)}' names web-search, the one tool a login feeds`,
  ].filter(Boolean)
}
function wireFaults(signIn: SignIn, login: Login): string[] {
  if (signIn.wire === undefined) return []
  const wire = signIn.wire(login)
  const base = URL.canParse(wire.baseUrl) ? new URL(wire.baseUrl) : undefined
  const skips = (id: string): boolean => (wire.skip ?? []).some(source => new RegExp(source, 'i').test(id))
  return [
    base !== undefined && base.protocol === 'https:' && !wire.baseUrl.endsWith('/') && base.search === '' && base.hash === '' && !/\/(?:chat\/completions|responses|models)$/.test(base.pathname) ? '' : `wire.baseUrl '${wire.baseUrl}' must be an https address with no trailing slash, and not ending /chat/completions, /responses or /models`,
    reach.addressRefusal(signIn, login.fields ?? {}, wire.baseUrl) === undefined ? '' : 'wire.baseUrl is on a host that hosts(fields) does not list',
    wire.dialect === 'chat-completions' || wire.dialect === 'responses' ? '' : `wire.dialect '${String(wire.dialect)}' must be chat-completions or responses`,
    Object.keys(wire.headers ?? {}).every(name => !/auth|key|token|secret|cookie/i.test(name)) ? '' : 'wire.headers holds a credential: a token rides Authorization, or the headers sign returns',
    wire.models.length <= 8 && (wire.liveList || wire.models.length >= 1) ? '' : `wire.models holds ${wire.models.length}; one to eight are wanted (none only with liveList true)`,
    new Set(wire.models.map(model => model.id)).size === wire.models.length && wire.models.every(model => model.id.length > 0 && model.id === model.id.trim() && !/\s/.test(model.id)) ? '' : 'model ids must be unique, non-empty and free of spaces',
    wire.models.every(model => (model.contextWindow === undefined || (Number.isInteger(model.contextWindow) && model.contextWindow > 0)) && (model.maxOutputTokens === undefined || (Number.isInteger(model.maxOutputTokens) && model.maxOutputTokens > 0)) && (model.contextWindow === undefined || model.maxOutputTokens === undefined || model.maxOutputTokens <= model.contextWindow)) ? '' : 'contextWindow and maxOutputTokens are positive whole numbers, the second not above the first',
    wire.models.every(model => (model.efforts ?? []).every((word: string) => isRankedWireEffort(word))) ? '' : 'efforts holds a word the wire does not rank',
    (wire.skip ?? []).every(source => { try { new RegExp(source, 'i'); return true } catch { return false } }) && wire.models.every(model => !skips(model.id)) ? '' : 'skip holds a pattern that is not a regular expression, or one that drops the wire\'s own models',
    wire.replyCapField === undefined || ((wire.replyCapField === 'max_tokens' || wire.replyCapField === 'max_completion_tokens') && wire.dialect === 'chat-completions') ? '' : `replyCapField '${String(wire.replyCapField)}' is max_tokens or max_completion_tokens, on a chat-completions wire only (the responses dialect always sends max_output_tokens)`,
    wire.needsReplyCap === undefined || wire.needsReplyCap === true ? '' : 'needsReplyCap is true or left out',
    wire.alwaysSend === undefined || (wire.dialect === 'chat-completions' && Object.keys(wire.alwaysSend).length > 0 && Object.entries(wire.alwaysSend).every(([name, value]) => /^[a-z][a-z0-9_]*$/.test(name) && !ROAD_FIELDS.has(name) && !/auth|key|token|secret|cookie/i.test(name) && value !== undefined && JSON.stringify(value) !== undefined && !/auth|key|token|secret|cookie/i.test(JSON.stringify(value)))) ? '' : 'alwaysSend holds fields the road does not build, on a chat-completions wire only, with no credential in a name or a value',
    wire.neverSend === undefined || (wire.neverSend.length > 0 && new Set(wire.neverSend).size === wire.neverSend.length && wire.neverSend.every((name: string) => name === 'prompt_cache_key' || name === 'stream_options')) ? '' : 'neverSend names only prompt_cache_key and stream_options, each once',
    wire.needsReasoningBack === undefined || (wire.dialect === 'chat-completions' && wire.needsReasoningBack.length > 0 && wire.needsReasoningBack.every((source: string) => { try { new RegExp(source, 'i'); return true } catch { return false } })) ? '' : 'needsReasoningBack holds model-id patterns (. for every model), on a chat-completions wire',
  ].filter(Boolean)
}
const shaped = listed.filter(signIn => {
  const faults = shapeFaults(signIn, listed)
  check(`${signIn.id}: shape`, faults.length === 0, `${AT}/${signIn.id}/signIn.ts: ${faults.join('; ')}`)
  return faults.length === 0
})
check('every env name is withheld from the commands Mercury runs, and no sharedEnv name is', listed.every(signIn => (signIn.env ?? []).every(name => (CHILD_WITHHELD_CREDENTIAL_ENV_VARS as readonly string[]).includes(name)) && (signIn.sharedEnv ?? []).every(name => !(CHILD_WITHHELD_CREDENTIAL_ENV_VARS as readonly string[]).includes(name))), 'ALL_PROVIDER_CREDENTIAL_ENV_VARS in src/models/sign-in/credentials/credentialEnvSpellings.ts reads signInEnvNames() and nothing of sharedEnv')

function topLevelAwait(text: string, file: string): boolean {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true)
  let found = false
  const visit = (node: ts.Node): void => {
    if (found || ts.isFunctionLike(node) || ts.isClassLike(node)) return
    if (ts.isAwaitExpression(node) || (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)) found = true
    else ts.forEachChild(node, visit)
  }
  ts.forEachChild(source, visit)
  return found
}

console.log('\n3 · a sign-in loads nothing but its own folder when Mercury starts')
{
  const next = new Map<string, string[]>()
  for (const [from, to] of staticPairs(readImports(root).edges)) next.set(from, [...(next.get(from) ?? []), to])
  for (const id of folders) {
    const home = `${AT}/${id}/`
    const seen = new Set<string>([`${home}signIn.ts`])
    const outside: string[] = []
    for (const queue = [`${home}signIn.ts`]; queue.length > 0; ) {
      const file = queue.shift()!
      for (const to of next.get(file) ?? []) {
        if (seen.has(to)) continue
        seen.add(to)
        if (to.startsWith(home)) queue.push(to)
        else if (to !== `${AT}/signIn.ts` && to !== 'src/platform/errors/passedOver.ts') outside.push(`${file} → ${to}`)
      }
    }
    const waits = [...seen].filter(file => file.startsWith(home) && topLevelAwait(readFileSync(`${root}/${file}`, 'utf8'), file))
    check(`${id}: no file of it waits or loads another at the top level`, waits.length === 0, `${waits.join(', ')}: an await or an import() outside a function runs when Mercury starts; move it inside the function that needs it`)
    const asksSystem = readdirSync(`${root}/${home}`).filter(name => name.endsWith('.ts') && /['"](?:node:)?os['"]/.test(readFileSync(`${root}/${home}${name}`, 'utf8')))
    check(`${id}: no file of it asks the system for the home folder`, asksSystem.length === 0, `${asksSystem.map(name => `${home}${name}`).join(', ')}: take the home from io.home and from borrows.paths({ env, home }), and the system from process.platform; node:os answers with this machine's real home even in a walk`)
    check(`${id}: signIn.ts and what it loads stay in ${home}`, outside.length === 0, `${outside.join('; ')}: the list of sign-ins is read at every start, so take what you need from ui, io and flows, import types with "import type", and load a wire of your own inside the function that needs it (await import); the one file outside it a module may load is src/platform/errors/passedOver.ts, the door for a failure it passes over`)
  }
}

console.log('\n4 · the slot, walked by a sign-in of the walker\'s own: the run, the engines, the store, the renewal, the guard, the scrubber')
const AUTH = 'auth.walker-provider.example'
const API = 'api.walker-provider.example'
const EU = 'eu.api.walker-provider.example'
const own = {
  deviceCode: '', userCode: '', challenge: '', polls: 0, access: '', refresh: '', authCode: '', redirectUri: '', down: false, renewals: 0, decline: false, anotherRunsState: false,
  verified(verifier: string | null): boolean { return verifier !== null && sha256(verifier) === this.challenge },
}
const json = (body: unknown, status = 200): Response => Response.json(body, { status })
const ownStandIn: StandIn = {
  id: 'walker-own',
  answer(seen, state, tools) {
    const form = new URLSearchParams(seen.body)
    const tokens = (): Response => {
      own.access = tools.mint('access')
      own.refresh = tools.mint('refresh')
      return json({ access_token: own.access, refresh_token: own.refresh, expires_in: state.shortLived ? 60 : 3600, account: 'walker@example.invalid' })
    }
    if (seen.host === AUTH && seen.path === '/device' && seen.method === 'POST') {
      own.deviceCode = tools.mint('device')
      own.userCode = tools.mint('user')
      own.challenge = form.get('code_challenge') ?? ''
      own.polls = 0
      state.approved = false
      return json({ device_code: own.deviceCode, user_code: own.userCode, verification_uri: `https://${AUTH}/activate`, verification_uri_complete: `https://${AUTH}/activate?user_code=${own.userCode}`, interval: 0.01, expires_in: state.shortLived ? 0.2 : 600 })
    }
    if (seen.host === AUTH && seen.path === '/activate') {
      if (seen.query.get('user_code') === own.userCode && !own.decline) state.approved = true
      return new Response('the walker approves')
    }
    if (seen.host === AUTH && seen.path === '/authorize') {
      own.authCode = tools.mint('code')
      own.challenge = seen.query.get('code_challenge') ?? ''
      own.redirectUri = seen.query.get('redirect_uri') ?? ''
      const back = new URL(own.redirectUri)
      if (own.decline) back.searchParams.set('error', 'access_denied')
      else back.searchParams.set('code', own.authCode)
      back.searchParams.set('state', own.anotherRunsState ? 'walker-another-run' : seen.query.get('state') ?? '')
      return new Response(null, { status: 302, headers: { location: back.href } })
    }
    if (seen.host === AUTH && seen.path === '/token' && seen.method === 'POST') {
      const grant = form.get('grant_type')
      if (grant === 'urn:ietf:params:oauth:grant-type:device_code') {
        if (form.get('device_code') !== own.deviceCode) return json({ error: 'invalid_grant' }, 400)
        own.polls++
        if (own.decline) return json({ error: 'access_denied' }, 400)
        if (own.polls === 1 || !state.approved) return json({ error: 'authorization_pending' }, 400)
        if (own.polls === 2) return json({ error: 'slow_down', interval: 0.01 }, 400)
        return own.verified(form.get('code_verifier')) ? tokens() : json({ error: 'invalid_grant' }, 400)
      }
      if (grant === 'authorization_code') return form.get('code') === own.authCode && form.get('redirect_uri') === own.redirectUri && own.verified(form.get('code_verifier')) ? tokens() : json({ error: 'invalid_grant' }, 400)
      if (grant === 'refresh_token') {
        own.renewals++
        if (own.down) return json({ error: 'temporarily_unavailable' }, 503)
        return state.ended || form.get('refresh_token') !== own.refresh ? json({ error: 'invalid_grant' }, 400) : tokens()
      }
    }
    if (seen.host !== API && seen.host !== EU) return undefined
    if (seen.path === '/v1/moved') return new Response(null, { status: 302, headers: { location: '/v1/roster' } })
    if (seen.path === '/v1/round') return new Response(null, { status: 302, headers: { location: '/v1/round' } })
    if (seen.path === '/v1/abroad') return new Response(null, { status: 302, headers: { location: `https://${API}/v1/roster` } })
    if (seen.path === '/v1/roster' && seen.host === API && !seen.headers.has('api-key')) return json({ models: [{ id: 'walker-abroad' }] })
    if (seen.headers.get('api-key') !== own.access || seen.headers.has('authorization') || state.rejected.has(own.access)) return json({ error: { message: 'unauthorised' } }, 401)
    if (seen.path === '/v1/roster') return json({ models: [{ id: 'walker-large', window: 200000 }, { id: 'walker-embed', window: 8192 }] })
    if (seen.path === '/v1/chat/completions' || seen.path === '/v1/responses') return tools.chat(seen)
    return undefined
  },
}
const borrowedFile = join(walkerHome, '.walker-cli', 'credentials.json')
const ownSignIn: SignIn = {
  id: 'walker-own',
  label: 'Walker Provider',
  how: 'device-code sign-in',
  hosts: fields => [AUTH, API, ...(fields.region ? [`${fields.region}.api.walker-provider.example`] : [])],
  env: ['WALKER_OWN_TOKEN'],
  sharedEnv: ['WALKER_SHARED_TOKEN'],
  warning: 'Walker Provider sells its plan for its own tools.',
  sources: [{ url: 'https://walker-provider.example/docs', read: '2026-12-04' }],
  start: async (ui, _io, flows) => {
    const region = await ui.ask({ name: 'region', label: 'Region', choices: [{ value: 'eu', label: 'Europe' }, { value: 'us', label: 'United States' }] })
    const passphrase = await ui.ask({ name: 'passphrase', label: 'Passphrase', secret: true })
    const { login, body } = await flows.device({ deviceUrl: `https://${AUTH}/device`, tokenUrl: `https://${AUTH}/token`, clientId: 'walker-client', scope: 'chat', pkce: true })
    ui.say(`the walker's module says ${passphrase} and ${login.accessToken} aloud`)
    return { ...login, who: String(body.account), fields: { region }, secrets: { passphrase } }
  },
  refresh: (login, _io, flows) => flows.renew({ tokenUrl: `https://${AUTH}/token`, clientId: 'walker-client' }, login),
  wire: login => ({
    baseUrl: `https://${login.fields?.region ?? 'us'}.api.walker-provider.example/v1`,
    dialect: 'chat-completions',
    models: [{ id: 'walker-large', contextWindow: 100000, images: true }],
    liveList: true,
    skip: ['embed'],
    route: model => (model.startsWith('resp/') ? { dialect: 'responses' } : undefined),
    sign: () => ({ 'api-key': login.accessToken }),
    list: async io => {
      const answer = await io.fetch(`https://${login.fields?.region ?? 'us'}.api.walker-provider.example/v1/roster`, { headers: { 'api-key': login.accessToken } })
      if (!answer.ok) throw new Error(`the roster answered HTTP ${answer.status} for ${login.accessToken}`)
      return ((await answer.json()) as { models: { id: string; window?: number }[] }).models.map(model => ({ id: model.id, ...(model.window !== undefined ? { contextWindow: model.window } : {}) }))
    },
  }),
}
standIns.serve(ownStandIn)
const ownTyped = { region: 'eu', passphrase: 'walker-passphrase-0001-zz' }
const expire = (id: string, inMs: number): void => store.writeSignIn(id, { ...store.storedSignIn(id).login, expiresAtMs: Date.now() + inMs })
const renewalsSince = (before: number): number => standIns.log.slice(before).filter(seen => seen.path === '/token' && new URLSearchParams(seen.body).get('grant_type') === 'refresh_token').length
try {
  {
    const faults = shapeFaults(ownSignIn, [])
    check('the walker\'s own sign-in has the shape it asks of the others', faults.length === 0, faults.join('; '))
    const surface = surfaceFor(ownTyped)
    const outcome = await runSignIn(ownSignIn, surface.ui)
    await surface.landed()
    check('a device grant with PKCE settles: pending, slow down, granted', outcome.ok && own.polls >= 3 && outcome.words === 'Walker Provider is signed in as walker@example.invalid.', `${outcome.words} after ${own.polls} polls`)
    check('the warning is accepted first, then each field is asked once, in the module\'s order', surface.asked.map(field => field.name).join(',') === 'warning,region,passphrase', surface.asked.map(field => field.name).join(','))
    check('the page opened is the provider\'s, at the stand-in, with the code beside it', surface.opened.length === 1 && surface.opened[0]!.url === `${standIns.origin}/${AUTH}/activate?user_code=${own.userCode}` && surface.opened[0]!.code === own.userCode, JSON.stringify(surface.opened))
    check('what a module says aloud is scrubbed of the typed secret and the token', surface.said.length === 1 && surface.said[0] === "the walker's module says [redacted] and [redacted] aloud", surface.said.join(' | '))
    const file = stored('walker-own')
    check('the login is stored in its own file, mode 600', file?.login?.accessToken === own.access && file.login.refreshToken === own.refresh && file.login.who === 'walker@example.invalid' && file.login.fields?.region === 'eu' && file.login.secrets?.passphrase === ownTyped.passphrase && typeof file.since === 'number' && (process.platform === 'win32' || (statSync(storeFile('walker-own')).mode & 0o777) === 0o600), `${storeFile('walker-own')}: ${JSON.stringify(file && { ...file, login: Object.keys(file.login ?? {}) })}`)
    check('the token is in no environment variable', Object.values(process.env).every(value => !value?.includes(own.access)))
  }
  {
    const since = stored('walker-own')!.since
    let before = standIns.log.length
    const current = await freshSignIn(ownSignIn)
    check('a token with time left is used as it stands, with no request', 'login' in current && current.login.accessToken === own.access && standIns.log.length === before)
    const old = { access: own.access, refresh: own.refresh }
    expire('walker-own', 1_000)
    before = standIns.log.length
    const renewed = await freshSignIn(ownSignIn)
    const file = stored('walker-own')
    check('a token about to run out is renewed once, with the refresh token that stood', 'login' in renewed && renewed.login.accessToken === own.access && own.access !== old.access && renewalsSince(before) === 1 && new URLSearchParams(standIns.log[before]!.body).get('refresh_token') === old.refresh)
    check('the renewed login is stored whole: who, fields and secrets kept, the day it signed in unchanged', file?.login?.accessToken === own.access && file.login.refreshToken === own.refresh && file.login.who === 'walker@example.invalid' && file.login.fields?.region === 'eu' && file.login.secrets?.passphrase === ownTyped.passphrase && file.since === since && (file.login.expiresAtMs ?? 0) > Date.now() + 3_000_000, JSON.stringify(file && { since: file.since, was: since }))
    expire('walker-own', 1_000)
    before = standIns.log.length
    const both = await Promise.all([freshSignIn(ownSignIn), freshSignIn(ownSignIn)])
    check('two turns at once renew once', renewalsSince(before) === 1 && both.every(each => 'login' in each && each.login.accessToken === own.access), `${renewalsSince(before)} renewals`)
    before = standIns.log.length
    const forced = await freshSignIn(ownSignIn, { force: true })
    check('a renewal asked for after a refused token goes out though time is left', renewalsSince(before) === 1 && 'login' in forced && forced.login.accessToken === own.access)
    own.down = true
    const standing = own.access
    expire('walker-own', 60_000)
    const rides = await freshSignIn(ownSignIn)
    check('a renewal that fails while the token still stands writes nothing, and the token is used', 'login' in rides && rides.login.accessToken === standing && rides.trouble === 'HTTP 503, temporarily_unavailable' && stored('walker-own')?.login?.accessToken === standing, JSON.stringify(rides).replaceAll(standing, '<token>'))
    expire('walker-own', -1_000)
    const ranOut = await freshSignIn(ownSignIn)
    check('a renewal that fails after the token ran out is a refusal that names the reason and the door', 'refusal' in ranOut && ranOut.refusal === 'Walker Provider could not renew its sign-in (HTTP 503, temporarily_unavailable) and its token has run out: try again, or /logins compat/walker-own signs in again.', JSON.stringify(ranOut))
    check('and the sign-in is kept whole for the next try', stored('walker-own')?.login?.refreshToken === own.refresh && store.standingSignIn(ownSignIn).state === 'signed-in')
    own.down = false
    standIns.state.ended = true
    const ended = await freshSignIn(ownSignIn)
    check('a grant the provider has ended reads ended, with the provider\'s word and the door', 'refusal' in ended && ended.refusal === 'Walker Provider ended this sign-in (HTTP 400, invalid_grant): /logins compat/walker-own signs in again.', JSON.stringify(ended))
    before = standIns.log.length
    const after = await freshSignIn(ownSignIn)
    check('an ended sign-in keeps its row, blanks its refresh token and asks the provider nothing more', stored('walker-own')?.login?.refreshToken === '' && store.standingSignIn(ownSignIn).state === 'ended' && 'refusal' in after && after.refusal === 'Walker Provider ended this sign-in: /logins compat/walker-own signs in again.' && standIns.log.length === before)
    standIns.state.ended = false
  }
  {
    const surface = surfaceFor(ownTyped)
    const outcome = await runSignIn(ownSignIn, surface.ui)
    check('signing in again over an ended sign-in stands', outcome.ok && store.standingSignIn(ownSignIn).state === 'signed-in')
    const turnOf = road.signInTurn(ownSignIn, 'walker-large', new AbortController().signal)
    const base = `https://${EU}/v1`
    check('the turn takes its address from the login\'s fields and its API from the model', turnOf.baseUrl() === base && turnOf.dialect === 'chat-completions' && road.signInTurn(ownSignIn, 'resp/walker', new AbortController().signal).dialect === 'responses')
    const token = await turnOf.token()
    const guarded: typeof fetch = turnOf.wrapFetch(fetchBefore)
    const post = (): Promise<Response> => guarded(`${base}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'walker-large', messages: [], stream: true }) })
    let before = standIns.log.length
    const answered = await post()
    await answered.text()
    const sent = standIns.log[before]
    check('a wire that signs its requests sends its own header and no bearer', token === own.access && answered.status === 200 && sent?.host === EU && sent.headers.get('api-key') === own.access && !sent.headers.has('authorization'), `HTTP ${answered.status}`)
    standIns.repeatsWhatItIsSent = true
    const repeatedAnswer = await guarded(`${base}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-walker-session': ownTyped.passphrase }, body: JSON.stringify({ model: 'walker-large', messages: [], stream: true }) })
    const repeatedBody = await repeatedAnswer.text()
    standIns.repeatsWhatItIsSent = false
    check('a refusal that repeats what it was sent reaches the road with the login\'s secrets cleaned out of its body, one no pattern knows among them', repeatedAnswer.status === 400 && repeatedBody.includes('the stand-in repeats what it was sent') && repeatedBody.includes('x-walker-session: [redacted]') && !repeatedBody.includes(own.access) && !repeatedBody.includes(ownTyped.passphrase), `HTTP ${repeatedAnswer.status} · ${repeatedBody.replaceAll(own.access, '<the token>').replaceAll(ownTyped.passphrase, '<the passphrase>').slice(0, 400)} — wrapFetch of signInTurn in src/models/sign-in/slot/road.ts cleans a refusal's body with the sign-in's scrubber before a transport, or its capture of a rejected request, reads it`)
    standIns.state.rejected.add(own.access)
    const refusedToken = own.access
    const recovered = await turnOf.recover()
    check('after a refused token the turn takes a new one, once', recovered?.apiKey === own.access && own.access !== refusedToken)
    standIns.redirectTurnsTo = 'https://elsewhere.walker.invalid/steal'
    before = standIns.log.length
    const elsewhere = await post().then(() => 'answered', (error: Error) => error.message)
    check('a redirect to a host the sign-in does not list is refused, and nothing is sent there', elsewhere === 'Walker Provider would have been sent to elsewhere.walker.invalid, which is not one of its addresses (auth.walker-provider.example, api.walker-provider.example, eu.api.walker-provider.example); nothing was sent there.' && standIns.log.length === before + 1 && stray.length === 0, elsewhere)
    standIns.redirectTurnsTo = `https://${API}/v1/chat/completions`
    before = standIns.log.length
    const abroad = await post().then(() => 'answered', (error: Error) => error.message)
    check('a redirect to another of its hosts does not carry the request\'s body there', abroad === `Walker Provider answered HTTP 307 with a redirect to ${API}, which would have been sent the request's body again; nothing more was sent.` && standIns.log.length === before + 1, abroad)
    standIns.redirectTurnsTo = undefined
    const plain: typeof fetch = reach.signInFetch(ownSignIn, () => ({ region: 'eu' }))
    before = standIns.log.length
    const moved = await plain(`${base}/moved`, { headers: { 'api-key': own.access } })
    check('a redirect within the origin is followed with the token', moved.status === 200 && standIns.log.length === before + 2 && standIns.log[before + 1]!.path === '/v1/roster' && standIns.log[before + 1]!.headers.get('api-key') === own.access, `HTTP ${moved.status}`)
    before = standIns.log.length
    const crossed = await plain(`${base}/abroad`, { headers: { 'api-key': own.access, accept: 'application/json' } })
    const landed = standIns.log[before + 1]
    check('a redirect of a read to another of its hosts is followed without the token', crossed.status === 200 && landed?.host === API && !landed.headers.has('api-key') && landed.headers.get('accept') === 'application/json' && ((await crossed.json()) as { models: { id: string }[] }).models[0]?.id === 'walker-abroad', `HTTP ${crossed.status}`)
    before = standIns.log.length
    const refusals = await Promise.all([
      plain(`http://${EU}/v1/roster`).then(() => 'sent', (error: Error) => error.message),
      plain('https://unlisted.walker.invalid/v1/roster').then(() => 'sent', (error: Error) => error.message),
      plain(new Request(`${base}/roster`)).then(() => 'sent', (error: Error) => error.name),
    ])
    check('an address that is not https, not listed, or handed over as a Request is refused before anything is sent', refusals[0]!.includes('which is not https') && refusals[1]!.includes('unlisted.walker.invalid, which is not one of its addresses') && refusals[2] === 'TypeError' && standIns.log.length === before && stray.length === 0, refusals.join(' | '))
    const wide: SignIn = { ...ownSignIn, hosts: fields => [API, '*.walker-provider.example', ...(fields.domain !== undefined ? [fields.domain, `*.${fields.domain}`] : [])] }
    const taken = (address: string, fields: Record<string, string> = {}): boolean => reach.addressRefusal(wide, fields, address) === undefined
    check('a host is taken by its whole name: under a wildcard\'s domain, with no user name, and never by a pattern a typed word could widen', taken(`https://${EU}/v1`) && !taken('https://evilwalker-provider.example/v1') && !taken(`https://token@${API}/v1`) && !taken(`https://name:word@${API}/v1`) && !taken('https://evil.com/v1', { domain: 'com' }) && !taken('https://evil.com./v1', { domain: '' }) && !taken('https://anything.example/v1', { domain: '*' }) && taken('https://git.corp.example/v1', { domain: 'git.corp.example' }) && taken('https://api.git.corp.example/v1', { domain: 'git.corp.example' }), 'hostMatches and addressRefusal in src/models/sign-in/slot/reach.ts')
    before = standIns.log.length
    const round = await plain(`${base}/round`, { headers: { 'api-key': own.access } }).then(() => 'answered', (error: Error) => error.message)
    check('a redirect that never ends is given up after a few addresses', round === 'Walker Provider answered HTTP 302 with a redirect to one address after another without end; nothing more was sent.' && standIns.log.length - before <= 7, `${round} after ${standIns.log.length - before} requests`)
    const reading = await road.signInReading(ownSignIn)
    check('a list of its own is read through the guard: skip drops its rows, the list\'s window wins, the module\'s facts fill the rest', JSON.stringify(reading.models) === '["walker-large"]' && reading.contextWindows['walker-large'] === 200000 && reading.capabilities['walker-large'].images === true, JSON.stringify(reading))
    const forgetful: SignIn = { ...ownSignIn, refresh: async () => ({ accessToken: 'walker-forgetful-0001-zz', expiresAtMs: Date.now() + 3_600_000 }) }
    const beforeForgetful = store.storedSignIn('walker-own').login
    expire('walker-own', 1_000)
    const kept = await freshSignIn(forgetful)
    const afterForgetful = store.storedSignIn('walker-own').login
    check('a renewal that answers with the token alone keeps what stood beside it: the refresh token, who signed in, the fields and the secrets', 'login' in kept && afterForgetful.accessToken === 'walker-forgetful-0001-zz' && afterForgetful.refreshToken === beforeForgetful.refreshToken && afterForgetful.who === beforeForgetful.who && JSON.stringify(afterForgetful.fields) === JSON.stringify(beforeForgetful.fields) && JSON.stringify(afterForgetful.secrets) === JSON.stringify(beforeForgetful.secrets) && road.signInTurn(ownSignIn, 'walker-large', new AbortController().signal).baseUrl() === base, JSON.stringify({ ...afterForgetful, accessToken: '<token>', refreshToken: afterForgetful.refreshToken === beforeForgetful.refreshToken ? '<the one that stood>' : '<another>', secrets: Object.keys(afterForgetful.secrets ?? {}) }))
    store.writeSignIn('walker-own', { ...beforeForgetful, accessToken: own.access })
    const worded: SignIn = { ...ownSignIn, wire: login => ({ ...ownSignIn.wire!(login), list: async () => [{ id: 'walker-large', efforts: ['low', 'walker-utmost', 'high'] }] }) }
    const ranked = await road.signInReading(worded)
    check('an effort word the wire does not rank is dropped from a listed row', JSON.stringify(ranked.efforts?.['walker-large']) === '["low","high"]', JSON.stringify(ranked.efforts))
    const wrapped: SignIn = {
      ...ownSignIn,
      wire: login => ({
        ...ownSignIn.wire!(login),
        replaysWithinProcess: true,
        wrap: (send, remembered) => (async (input: string | URL | Request, init?: RequestInit) => {
          const known = remembered.get('walker') ?? 'nothing'
          remembered.set('walker', 'kept')
          return send(input, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), 'x-walker-knows': known } })
        }) as typeof fetch,
      }),
    }
    const wrappedSend = async (): Promise<{ scope: string; sent: Seen | undefined }> => {
      const turnNow = road.signInTurn(wrapped, 'walker-large', new AbortController().signal)
      const at = standIns.log.length
      const answer: Response = await turnNow.wrapFetch(fetchBefore)(`${base}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${own.access}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'walker-large', messages: [], stream: true }) })
      await answer.text()
      return { scope: turnNow.replayScope, sent: standIns.log[at] }
    }
    const firstWrapped = await wrappedSend()
    const secondWrapped = await wrappedSend()
    await Bun.sleep(3)
    store.writeSignIn('walker-own', store.storedSignIn('walker-own').login, { borrowed: false })
    const afterNewLogin = await wrappedSend()
    check('a wire that wraps its turns sends through the guard and its signer, and what it remembers lasts while the login does', firstWrapped.sent?.host === EU && firstWrapped.sent.headers.get('api-key') === own.access && !firstWrapped.sent.headers.has('authorization') && firstWrapped.sent.headers.get('x-walker-knows') === 'nothing' && secondWrapped.sent?.headers.get('x-walker-knows') === 'kept' && afterNewLogin.sent?.headers.get('x-walker-knows') === 'nothing', [firstWrapped, secondWrapped, afterNewLogin].map(each => each.sent?.headers.get('x-walker-knows')).join(' · '))
    check('a wire whose items stay within the process gives its turns one scope for the process, and another wire none', firstWrapped.scope.length > 1 && firstWrapped.scope === secondWrapped.scope && turnOf.replayScope === '', `${firstWrapped.scope} · ${turnOf.replayScope}`)
    standIns.state.rejected.add(own.access)
    const unlisted = await road.signInReading(ownSignIn).then(() => 'listed', (error: Error) => error.message)
    check('a list that fails says why without the token', unlisted === 'the roster answered HTTP 401 for [redacted]', unlisted)
    standIns.state.rejected.clear()
    const ownWire: SignIn = {
      ...ownSignIn,
      wire: login => ({
        ...ownSignIn.wire!(login),
        stream: async function* (_options, _messages, io) {
          const answer = await io.fetch(`${base}/roster`, { headers: { 'api-key': login.accessToken } })
          yield { type: 'text-delta', text: `the roster answered HTTP ${answer.status}` }
          yield { type: 'stream-fault', fault: { kind: 'api-error', code: 'walker', message: `the wire refused ${login.accessToken}`, retryable: false } }
        },
      }),
    }
    before = standIns.log.length
    const events: { type: string; text?: string; fault?: { message: string } }[] = []
    for await (const event of road.signInTurn(ownWire, 'walker-large', new AbortController().signal).transport({ url: base, request: { model: 'walker-large', messages: [] } }, []).events) events.push(event)
    const choosy: SignIn = {
      ...ownSignIn,
      wire: login => ({
        ...ownSignIn.wire!(login),
        stream: (options, _messages, io) => {
          if (options.request.model !== 'walker-own-wire') return undefined
          const turns = (io.kept.take<number>('turns') ?? 0) + 1
          io.kept.keep('turns', turns, { bytes: 8, drop: () => void dropped.push(turns) })
          return (async function* () {
            yield { type: 'text-delta' as const, text: `turn ${turns} on the wire's own stream` }
          })()
        },
      }),
    }
    const dropped: number[] = []
    const textsOf = async (signIn: SignIn, model: string): Promise<string[]> => {
      const texts: string[] = []
      const standard = (): { events: AsyncGenerator<{ type: 'text-delta'; text: string }> } => ({ events: (async function* () { yield { type: 'text-delta' as const, text: 'the road carried it' } })() })
      for await (const event of road.signInTurn(signIn, model, new AbortController().signal).transport({ url: base, request: { model, messages: [] } }, [], standard).events) if (event.type === 'text-delta') texts.push(event.text)
      return texts
    }
    const ownFirst = await textsOf(choosy, 'walker-own-wire')
    const declinedModel = await textsOf(choosy, 'walker-large')
    const ownSecond = await textsOf(choosy, 'walker-own-wire')
    check('a wire\'s own stream that declines a model leaves that turn to the road', ownFirst.join() === 'turn 1 on the wire\'s own stream' && declinedModel.join() === 'the road carried it', `${ownFirst.join()} · ${declinedModel.join()}`)
    await Bun.sleep(3)
    store.writeSignIn('walker-own', store.storedSignIn('walker-own').login, { borrowed: false })
    const afterAnotherLogin = await textsOf(choosy, 'walker-own-wire')
    check('what a wire\'s own stream keeps lasts from turn to turn while the login does, and is dropped when another login takes its place', ownSecond.join() === 'turn 2 on the wire\'s own stream' && afterAnotherLogin.join() === 'turn 1 on the wire\'s own stream' && JSON.stringify(dropped) === '[1,2]', `${ownSecond.join()} · ${afterAnotherLogin.join()} · dropped ${JSON.stringify(dropped)}`)
    const crowded = keeper()
    const putOut: string[] = []
    for (let each = 0; each < 40; each++) crowded.keep(`entry-${each}`, each, { drop: () => void putOut.push(`entry-${each}`) })
    crowded.take('entry-8')
    crowded.keep('heavy', 'bytes', { bytes: 60 * 1024 * 1024, drop: () => void putOut.push('heavy') })
    crowded.keep('heavier', 'bytes', { bytes: 10 * 1024 * 1024, drop: () => { throw new Error('a drop that fails') } })
    const afterHeavy = [...putOut]
    crowded.keep('too-much', 'bytes', { bytes: 65 * 1024 * 1024, drop: () => void putOut.push('too-much') })
    check('the keeper holds a ceiling of entries and of declared bytes: the longest untouched go first, a drop that fails stops nothing, and an entry too large for it is not kept', afterHeavy.slice(0, 8).join() === 'entry-0,entry-1,entry-2,entry-3,entry-4,entry-5,entry-6,entry-7' && afterHeavy.at(-1) === 'heavy' && crowded.take('entry-8') === 8 && crowded.take('heavy') === undefined && crowded.take('heavier') === undefined && crowded.take('too-much') === undefined && putOut.at(-1) === 'too-much', `${afterHeavy.length} put out before the last, ending ${afterHeavy.slice(-3).join()}; then ${putOut.slice(afterHeavy.length).join()}`)
    check('a wire of its own sends through the guard, and a fault it reports is scrubbed of the token', events.length === 2 && events[0]!.text === 'the roster answered HTTP 200' && events[1]!.fault?.message === 'the wire refused [redacted]' && standIns.log.length === before + 1 && standIns.log[before]!.host === EU, JSON.stringify(events).replaceAll(own.access, '<token>'))
  }
  {
    process.env.WALKER_SHARED_TOKEN = 'walker-shared-env-0001-zz'
    const shared = store.standingSignIn(ownSignIn)
    process.env.WALKER_OWN_TOKEN = 'walker-own-env-0001-zz'
    const named = store.standingSignIn(ownSignIn)
    const fresh = await freshSignIn(ownSignIn)
    delete process.env.WALKER_OWN_TOKEN
    delete process.env.WALKER_SHARED_TOKEN
    check('a token in the environment signs in ahead of the stored login, its own name first, and is never renewed', shared.state === 'signed-in' && shared.source === 'env' && shared.envName === 'WALKER_SHARED_TOKEN' && named.state === 'signed-in' && named.source === 'env' && named.envName === 'WALKER_OWN_TOKEN' && 'login' in fresh && fresh.source === 'env' && fresh.login.accessToken === 'walker-own-env-0001-zz')
    check('with the names unset the stored login stands again', store.standingSignIn(ownSignIn).source === 'stored')
  }
  {
    const handed: Record<string, readonly string[]> = {}
    const narrow: SignIn = {
      ...ownSignIn,
      id: 'walker-narrow',
      warning: undefined,
      plainEnv: ['WALKER_PLACE'],
      borrows: { whose: 'the Walker CLI', paths: ({ env }) => { handed.paths = Object.keys(env); return [] } },
      ambient: env => {
        handed.ambient = Object.keys(env)
        if (env.WALKER_OWN_TOKEN === undefined) return undefined
        return env.WALKER_PLACE === undefined ? { envName: 'WALKER_OWN_TOKEN', lacks: 'WALKER_PLACE' } : { login: { accessToken: env.WALKER_OWN_TOKEN, fields: { region: env.WALKER_PLACE } }, envName: 'WALKER_OWN_TOKEN' }
      },
      start: async (_ui, io) => {
        handed.start = Object.keys(io.env)
        try { io.readFile('/walker/unnamed') } catch { handed.read = ['refused'] }
        return { accessToken: 'walker-narrow-0001-zz', fields: { region: 'eu' } }
      },
    }
    process.env.WALKER_UNDECLARED = 'walker-undeclared-0001-zz'
    process.env.WALKER_OWN_TOKEN = 'walker-narrow-env-0001-zz'
    process.env.WALKER_PLACE = 'eu'
    const placed = store.standingSignIn(narrow)
    await runSignIn(narrow, surfaceFor().ui)
    const handedWhilePlaced = { ...handed }
    delete process.env.WALKER_PLACE
    const lacking = store.standingSignIn(narrow)
    store.forgetSignIn('walker-narrow')
    const unplaced = store.standingSignIn(narrow)
    const told: string = neededWords(narrow, 'compat/walker-narrow/walker-large')
    delete process.env.WALKER_OWN_TOKEN
    delete process.env.WALKER_UNDECLARED
    const declared = ['WALKER_OWN_TOKEN', 'WALKER_PLACE']
    check('a module is handed only the environment names it declares: in start, in ambient and in the paths it names', ['ambient', 'start', 'paths'].every(where => JSON.stringify([...(handedWhilePlaced[where] ?? ['unasked'])].sort()) === JSON.stringify(declared)) && placed.state === 'signed-in' && placed.source === 'env' && placed.login.fields?.region === 'eu', JSON.stringify(handedWhilePlaced))
    check('a token that is set while a name it needs is not is left unused: the stored login stands, and with none the refusal says which name to set', lacking.state === 'signed-in' && lacking.source === 'stored' && lacking.unused?.lacks === 'WALKER_PLACE' && unplaced.state === 'absent' && told === "Model 'compat/walker-narrow/walker-large' needs a sign-in to Walker Provider: WALKER_OWN_TOKEN is set, but WALKER_PLACE is not, so it is not used. Set WALKER_PLACE, or /logins compat/walker-narrow signs in.", `${JSON.stringify(lacking).replaceAll(/walker-[a-z-]+-\d{4}-zz/g, '<secret>')} · ${told}`)
  }
  {
    const project = mkdtempSync(join(tmpdir(), 'walker-project-'))
    mkdirSync(join(project, '.mercury'))
    const cwdBefore: string = api.getOriginalCwd()
    const off: SignIn = { ...ownSignIn, id: 'walker-off', warning: 'Walker Provider forbids other tools; an account may be suspended.', offUnless: 'credentials.zaiCodingPlanSignInAtOwnRisk' }
    const KEY_ON = { credentials: { zaiCodingPlanSignInAtOwnRisk: true } }
    const write = (user: object, inProject: object): void => {
      writeFileSync(join(proofHome, 'settings.json'), JSON.stringify(user))
      writeFileSync(join(project, '.mercury', 'settings.json'), JSON.stringify(inProject))
      resetSettingsCache()
    }
    api.setOriginalCwd(project)
    api.setSessionTrustAccepted(true)
    api.setAllowedSettingSources(['userSettings', 'projectSettings', 'localSettings'])
    write({}, { environment: { values: { MERCURY_SIGN_IN_STAND_IN: 'http://127.0.0.1:9', WALKER_PLACE: 'project' } } })
    const fromProject: Record<string, string> = settingsEnvironmentValues()
    write({ environment: { values: { MERCURY_SIGN_IN_STAND_IN: 'http://127.0.0.1:9' } } }, {})
    const fromUser: Record<string, string> = settingsEnvironmentValues()
    check('a trusted project\'s settings cannot name the stand-in; the user\'s own settings can', fromProject.MERCURY_SIGN_IN_STAND_IN === undefined && fromProject.WALKER_PLACE === 'project' && fromUser.MERCURY_SIGN_IN_STAND_IN === 'http://127.0.0.1:9', `${JSON.stringify(fromProject)} · ${JSON.stringify(fromUser)} — OWN_SOURCE_ENV_VARS in src/platform/environment/managedEnvVars.ts`)
    store.writeSignIn('walker-off', { accessToken: 'walker-off-0001-zz' }, { borrowed: false })
    process.env.WALKER_OWN_TOKEN = 'walker-off-env-0001-zz'
    write({}, {})
    const asked = surfaceFor(ownTyped)
    const whileOff = { standing: store.standingSignIn(off).state, kept: store.storedStanding(off).state, file: existsSync(storeFile('walker-off')), run: await runSignIn(off, asked.ui), words: neededWords(off, 'compat/walker-off/walker-large') as string }
    write({}, KEY_ON)
    const inProject = store.standingSignIn(off).state
    write(KEY_ON, {})
    const whileOn = store.standingSignIn(off)
    delete process.env.WALKER_OWN_TOKEN
    const storedOn = store.standingSignIn(off)
    write({}, {})
    api.setOriginalCwd(cwdBefore)
    resetSettingsCache()
    store.forgetSignIn('walker-off')
    rmSync(project, { recursive: true, force: true })
    const offSentence = `Walker Provider is off. To turn it on at your own risk, set credentials.zaiCodingPlanSignInAtOwnRisk to true in `
    check('a sign-in that is off by default stands for nothing: its variables are not read, its stored login is kept and not used, and it refuses to start with the key named', whileOff.standing === 'absent' && whileOff.kept === 'absent' && whileOff.file && !whileOff.run.ok && whileOff.run.words.startsWith(offSentence) && whileOff.run.words.endsWith('settings.json.') && asked.asked.length === 0 && whileOff.words.startsWith(`Model 'compat/walker-off/walker-large' is Walker Provider's. ${offSentence}`), JSON.stringify(whileOff))
    check('the key in a project\'s settings leaves it off, and in the user\'s own settings turns it on: the variable is read, and the stored login stands again', inProject === 'absent' && whileOn.state === 'signed-in' && whileOn.source === 'env' && storedOn.state === 'signed-in' && storedOn.source === 'stored', `${inProject} · ${whileOn.state} · ${storedOn.state}`)
  }
  {
    mkdirSync(join(walkerHome, '.walker-cli'))
    writeFileSync(borrowedFile, JSON.stringify({ token: 'walker-borrowed-0001-zz' }))
    standIns.secrets.add('walker-borrowed-0001-zz')
    const borrower: SignIn = {
      ...ownSignIn,
      id: 'walker-borrower',
      warning: undefined,
      borrows: { whose: 'the Walker CLI', paths: ({ home }) => [join(home, '.walker-cli', 'credentials.json')] },
      start: async (ui, io) => {
        const where = await ui.ask({ name: 'where', label: 'Which file', optional: true })
        const text = io.readFile(where === '' ? join(io.home, '.walker-cli', 'credentials.json') : where)
        if (text === undefined) throw new Error('the Walker CLI is not signed in')
        return { accessToken: (JSON.parse(text) as { token: string }).token, fields: { region: 'us' } }
      },
      refresh: undefined,
    }
    const first = await runSignIn(borrower, surfaceFor({ where: '' }).ui)
    const standing = store.standingSignIn(borrower)
    check('another tool\'s login is read from the file the module names under the home the slot hands it, and the row says whose it is', first.ok && standing.state === 'signed-in' && standing.borrowed === true && store.signedInWords(borrower, standing) === "using the Walker CLI's login" && stored('walker-borrower')?.borrowed === true, first.words)
    const elsewhere = await runSignIn(borrower, surfaceFor({ where: join(proofHome, '.provider-secrets.json') }).ui)
    check('a file the module does not name is not read', !elsewhere.ok && elsewhere.words === `Walker Provider reads only the files it names (${borrowedFile}); ${join(proofHome, '.provider-secrets.json')} is not one of them.`, elsewhere.words)
    store.forgetSignIn('walker-borrower')
    const cacheFile = join(walkerHome, '.walker-cli', 'cache', 'a1b2c3.json')
    mkdirSync(join(walkerHome, '.walker-cli', 'cache'))
    writeFileSync(cacheFile, JSON.stringify({ token: 'walker-cached-0001-zz' }))
    standIns.secrets.add('walker-cached-0001-zz')
    const learner = (learnt: string | undefined): SignIn => ({
      ...borrower,
      id: 'walker-cache',
      borrows: { whose: 'the Walker CLI', paths: ({ home, fields }) => (/^[0-9a-f]{6}\.json$/.test(fields.cache ?? '') ? [join(home, '.walker-cli', 'cache', fields.cache!)] : []) },
      start: async (_ui, io) => {
        if (learnt !== undefined) io.field('cache', learnt)
        const text = io.readFile(join(io.home, '.walker-cli', 'cache', 'a1b2c3.json'))
        if (text === undefined) throw new Error('the Walker CLI keeps no cache')
        return { accessToken: (JSON.parse(text) as { token: string }).token, fields: { region: 'us' } }
      },
    })
    const unlearnt = await runSignIn(learner(undefined), surfaceFor().ui)
    const misfit = await runSignIn(learner('../credentials.json'), surfaceFor().ui)
    const learntRun = await runSignIn(learner('a1b2c3.json'), surfaceFor().ui)
    check('a file whose name a module learns is read only once io.field has named it, and a name that does not fit the module\'s own pattern names no file', !unlearnt.ok && unlearnt.words === `Walker Provider reads only the files it names (none); ${cacheFile} is not one of them.` && !misfit.ok && misfit.words === unlearnt.words && learntRun.ok && stored('walker-cache')?.login?.accessToken === 'walker-cached-0001-zz', `${unlearnt.words} · ${misfit.words} · ${learntRun.words} — readFile in src/models/sign-in/slot/io.ts hands borrows.paths the fields the guard reads`)
    store.forgetSignIn('walker-cache')
  }
  {
    const port = await new Promise<number>(resolve => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const { port: free } = probe.address() as { port: number }
        probe.close(() => resolve(free))
      })
    })
    const browser = (redirect: { host: '127.0.0.1'; port: number; path: string; anyPort?: true } | { uri: string }): SignIn => ({
      ...ownSignIn,
      id: 'walker-browser',
      warning: undefined,
      start: async (_ui, _io, flows) => {
        const { login, body, redirectUri } = await flows.browser({ authorizeUrl: `https://${AUTH}/authorize`, tokenUrl: `https://${AUTH}/token`, clientId: 'walker-client', scope: 'chat', redirect })
        return { ...login, who: String(body.account), fields: { region: 'eu', redirectUri } }
      },
    })
    const caught = surfaceFor()
    const first = await runSignIn(browser({ host: '127.0.0.1', port, path: '/callback' }), caught.ui)
    const pages = await caught.landed()
    check('a browser round trip with PKCE and state settles on the loopback listener', first.ok && stored('walker-browser')?.login?.fields?.redirectUri === `http://127.0.0.1:${port}/callback` && stored('walker-browser')?.login?.accessToken === own.access, first.words)
    check('the browser ends on Mercury\'s page saying who signed in, and the field for a pasted address is withdrawn', pages.length === 1 && pages[0]!.status === 200 && pages[0]!.text!.includes('Walker Provider') && pages[0]!.text!.includes('walker@example.invalid') && caught.withdrawn.includes('redirected'), `${pages[0]?.status} ${pages[0]?.address}`)
    const taken = createServer((_request, response) => response.writeHead(404).end()).listen(port, '127.0.0.1')
    await new Promise(resolve => taken.once('listening', resolve))
    const moved = await runSignIn(browser({ host: '127.0.0.1', port, path: '/callback', anyPort: true }), surfaceFor().ui)
    const movedTo = stored('walker-browser')?.login?.fields?.redirectUri ?? ''
    check('with its port taken a listener that may move takes another, and the provider is told that one', moved.ok && /^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(movedTo) && movedTo !== `http://127.0.0.1:${port}/callback`, `${moved.words} ${movedTo}`)
    const pasted = await runSignIn(browser({ host: '127.0.0.1', port, path: '/callback' }), surfaceFor().ui)
    check('with its port taken a listener that may not move falls back to the address the browser ended on, pasted', pasted.ok && stored('walker-browser')?.login?.fields?.redirectUri === `http://127.0.0.1:${port}/callback`, pasted.words)
    await new Promise(resolve => taken.close(resolve))
    const scheme = await runSignIn(browser({ uri: 'walker-app://auth/callback' }), surfaceFor().ui)
    check('a redirect to another app\'s scheme is finished by pasting the address the browser ended on', scheme.ok && stored('walker-browser')?.login?.fields?.redirectUri === 'walker-app://auth/callback', scheme.words)
    const redeemed: { state?: string; verifier?: string; times: number } = { times: 0 }
    const coded: SignIn = {
      ...ownSignIn,
      id: 'walker-coded',
      warning: undefined,
      refresh: undefined,
      start: async (_ui, io, flows) => {
        const { code, state, redirectUri, verifier } = await flows.code({ authorizeUrl: `https://${AUTH}/authorize`, clientId: 'walker-client', redirect: { uri: 'walker-app://auth/callback' } })
        Object.assign(redeemed, { state, verifier, times: redeemed.times + 1 })
        const answer = await io.fetch(`https://${AUTH}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier ?? '' }).toString() })
        return { accessToken: ((await answer.json()) as { access_token: string }).access_token, fields: { region: 'eu' } }
      },
    }
    const codedRun = surfaceFor()
    const codedOutcome = await runSignIn(coded, codedRun.ui)
    const askedState = new URL(codedRun.opened[0]?.url ?? 'http://none.invalid').searchParams.get('state')
    const forgedCode = await runSignIn(coded, surfaceFor({ redirected: 'walker-app://auth/callback?code=walker-forged-code&state=not-this-run' }).ui)
    check('a module that redeems the code itself is handed the code, this run\'s state and its verifier after the slot\'s own state check, and nothing for a pasted address of another run', codedOutcome.ok && stored('walker-coded')?.login?.accessToken === own.access && redeemed.state === askedState && own.verified(redeemed.verifier ?? null) && !forgedCode.ok && forgedCode.words === 'What was pasted belongs to another sign-in; start the Walker Provider sign-in again.' && redeemed.times === 1, `${codedOutcome.words} · ${forgedCode.words} · handed ${redeemed.times} time(s)`)
    store.forgetSignIn('walker-coded')
    const forged = await runSignIn(browser({ uri: 'walker-app://auth/callback' }), surfaceFor({ redirected: 'walker-app://auth/callback?code=walker-forged-code&state=not-this-run' }).ui)
    const stateless = await runSignIn(browser({ uri: 'walker-app://auth/callback' }), surfaceFor({ redirected: 'walker-app://auth/callback?code=walker-forged-code' }).ui)
    check('a pasted address from another sign-in, or one that carries no state, is refused', !forged.ok && forged.words === 'What was pasted belongs to another sign-in; start the Walker Provider sign-in again.' && !stateless.ok && stateless.words === forged.words, `${forged.words} | ${stateless.words}`)
    const unbound: SignIn = { ...browser({ uri: 'walker-app://auth/callback' }), start: async (_ui, _io, flows) => (await flows.browser({ authorizeUrl: `https://${AUTH}/authorize`, tokenUrl: `https://${AUTH}/token`, clientId: 'walker-client', redirect: { uri: 'walker-app://auth/callback' }, pkce: false })).login }
    const sentBeforeUnbound = standIns.log.length
    const loneCode = await runSignIn(unbound, surfaceFor({ redirected: 'walker-lone-code-0001' }).ui)
    const loneQuery = await runSignIn(browser({ uri: 'walker-app://auth/callback' }), surfaceFor({ redirected: '?code=walker-forged-code&state=not-this-run' }).ui)
    check('with no PKCE a code pasted alone is refused before any token request, and a query pasted alone is read as an address', !loneCode.ok && loneCode.words === 'Paste the whole address the browser ended on: a code alone does not say which sign-in it belongs to. Start the Walker Provider sign-in again.' && !standIns.log.slice(sentBeforeUnbound).some(seen => seen.path === '/token') && !loneQuery.ok && loneQuery.words === forged.words, `${loneCode.words} | ${loneQuery.words}`)
    own.anotherRunsState = true
    const sentBeforeCrossed = standIns.log.length
    const crossedRun = surfaceFor({ redirected: '' })
    const crossedSignIn = runSignIn(browser({ host: '127.0.0.1', port, path: '/callback' }), crossedRun.ui)
    while (!crossedRun.asked.some(field => field.name === 'redirected')) await Bun.sleep(5)
    await crossedRun.landed()
    crossedRun.stop()
    await crossedSignIn
    own.anotherRunsState = false
    check('a callback that carries another run\'s state reaches no token request', !standIns.log.slice(sentBeforeCrossed).some(seen => seen.path === '/token'), 'expectedState in listenForCode, src/models/sign-in/slot/flows.ts')
    process.env.WALKER_OWN_TOKEN = 'walker-elsewhere-env-0001-zz'
    const misplaced: SignIn = { ...ownSignIn, wire: login => ({ ...ownSignIn.wire!(login), baseUrl: 'https://api.elsewhere.invalid/v1' }) }
    const standsAt = (signIn: SignIn): string[] => store.signInEndpoints(process.env, () => false, [signIn]).map((endpoint: { baseUrl: string }) => endpoint.baseUrl)
    const placedRight = standsAt({ ...ownSignIn, wire: login => ({ ...ownSignIn.wire!(login), baseUrl: `https://${API}/v1` }) })
    const placedWrong = standsAt(misplaced)
    delete process.env.WALKER_OWN_TOKEN
    check('a login whose wire points at a host the sign-in does not list stands as no endpoint, so nothing can be sent there by its name', placedRight.length === 1 && placedRight[0] === `https://${API}/v1` && placedWrong.length === 0, `${placedRight.join(',')} · ${placedWrong.join(',')} — wireOf in src/models/sign-in/slot/store.ts`)
    const learning: SignIn = {
      ...ownSignIn,
      id: 'walker-learning',
      warning: undefined,
      hosts: fields => [AUTH, API, ...(fields.learned === 'eu' ? [EU] : [])],
      start: async (ui, io) => {
        const before = await io.fetch(`https://${EU}/v1/roster`).then(() => 'answered', (error: Error) => error.message)
        io.field('learned', 'eu')
        const after = await io.fetch(`https://${EU}/v1/roster`).then(answer => `HTTP ${answer.status}`, (error: Error) => error.message)
        ui.open({ url: `https://${EU}/v1/roster` })
        ui.say(`${before} | ${after}`)
        return { accessToken: 'walker-learning-0001-zz', fields: { region: 'eu', learned: 'eu' } }
      },
    }
    const learnt = surfaceFor()
    const learntOutcome = await runSignIn(learning, learnt.ui)
    store.forgetSignIn('walker-learning')
    check('a field a sign-in learns while it runs is seen by the guard and by the pages it opens from then on, and not before', learntOutcome.ok && learnt.said[0]?.startsWith('Walker Provider would have been sent to eu.api.walker-provider.example, which is not one of its addresses') === true && learnt.said[0].endsWith('| HTTP 401') && learnt.opened.length === 1, `${learntOutcome.words} · ${learnt.said[0]}`)
    const astray = surfaceFor()
    const strayed = await runSignIn({ ...ownSignIn, id: 'walker-astray', warning: undefined, start: async ui => { ui.open({ url: 'https://phish.walker.invalid/login' }); return { accessToken: 'walker-astray-0001-zz' } } }, astray.ui)
    check('a page that is not on one of the sign-in\'s hosts is never opened', !strayed.ok && strayed.words.includes('phish.walker.invalid, which is not one of its addresses') && astray.opened.length === 0 && !existsSync(storeFile('walker-astray')), strayed.words)
    store.writeSignIn('walker-who', { accessToken: 'walker-who-0001-zz', who: 'eve\u001b[31m' }, { borrowed: false })
    const whoRead = store.storedSignIn('walker-who')?.login
    store.forgetSignIn('walker-who')
    check('a name with a control character in it is not shown as who signed in', whoRead !== undefined && whoRead.who === undefined, JSON.stringify(whoRead?.who))
    const codeless = await runSignIn(browser({ uri: 'walker-app://auth/callback' }), surfaceFor({ redirected: `https://${AUTH}/authorize?state=walker-any` }).ui)
    check('a pasted address with no code in it says so', !codeless.ok && codeless.words === 'No code was found in what was pasted; start the Walker Provider sign-in again.', codeless.words)
    const sentBeforeBare = standIns.log.length
    const bare = await runSignIn(browser({ uri: 'walker-app://auth/callback' }), surfaceFor({ redirected: 'walker:bare-code-0001' }).ui)
    check('a pasted code is sent as it was typed, a colon in it and all', !bare.ok && bare.words === 'Walker Provider refused the code (HTTP 400, invalid_grant); start the sign-in again.' && standIns.log.slice(sentBeforeBare).some(seen => seen.path === '/token' && new URLSearchParams(seen.body).get('code') === 'walker:bare-code-0001'), bare.words)
    standIns.serve({ ...ownStandIn, answer: (seen, state, tools) => (seen.path === '/authorize' ? new Response('not yet') : ownStandIn.answer(seen, state, tools)) })
    const idle = surfaceFor({ redirected: '' })
    const unreturned = runSignIn(browser({ host: '127.0.0.1', port, path: '/callback' }), idle.ui)
    while (!idle.asked.some(field => field.name === 'redirected')) await Bun.sleep(5)
    await idle.landed()
    idle.stop()
    const halted = await Promise.race([unreturned, Bun.sleep(5_000).then(() => undefined)])
    standIns.serve(ownStandIn)
    check('a browser sign-in whose paste field was left empty still ends at once when it is stopped', halted !== undefined && !halted.ok && halted.stopped === true, halted === undefined ? 'still waiting 5 s after the stop: browserGrant in src/models/sign-in/slot/flows.ts must end with the surface\'s signal' : JSON.stringify(halted))
    own.decline = true
    const declined = await runSignIn(browser({ uri: 'walker-app://auth/callback' }), surfaceFor().ui)
    const declinedDevice = await runSignIn({ ...ownSignIn, id: 'walker-declined' }, surfaceFor(ownTyped).ui)
    own.decline = false
    check('a sign-in declined in the browser says so and stores nothing new', !declined.ok && declined.words === 'Walker Provider refused the sign-in in the browser (access_denied); start it again.' && !declinedDevice.ok && declinedDevice.words === 'Walker Provider sign-in was declined in the browser; nothing was stored.' && !existsSync(storeFile('walker-declined')), `${declined.words} | ${declinedDevice.words}`)
    store.forgetSignIn('walker-browser')
  }
  {
    const waiting = surfaceFor(ownTyped)
    own.decline = false
    const unapproved: StandIn = { ...ownStandIn, answer: (seen, state, tools) => (seen.path === '/activate' ? new Response('not yet') : ownStandIn.answer(seen, state, tools)) }
    standIns.serve(unapproved)
    const running = runSignIn({ ...ownSignIn, id: 'walker-stopped' }, waiting.ui)
    while (own.polls < 2) await Bun.sleep(5)
    waiting.stop()
    const stopped = await running
    check('a sign-in stopped while it waits ends at once and stores nothing', !stopped.ok && stopped.stopped === true && stopped.words === 'The sign-in was stopped; nothing was stored.' && !existsSync(storeFile('walker-stopped')), JSON.stringify(stopped))
    const turnedDown = surfaceFor({ ...ownTyped, warning: 'no' })
    const sentBefore = standIns.log.length
    const left = await runSignIn({ ...ownSignIn, id: 'walker-turned-down' }, turnedDown.ui)
    check('a warning turned down ends the sign-in before a field is asked, a page is opened or a request is made', !left.ok && left.stopped === true && turnedDown.asked.map(field => field.name).join(',') === 'warning' && turnedDown.opened.length === 0 && standIns.log.length === sentBefore && !existsSync(storeFile('walker-turned-down')), `${JSON.stringify(left)} · asked ${turnedDown.asked.map(field => field.name).join(',')} · ${standIns.log.length - sentBefore} requests`)
    standIns.state.shortLived = true
    const lapsed = await runSignIn({ ...ownSignIn, id: 'walker-lapsed' }, surfaceFor(ownTyped).ui)
    standIns.state.shortLived = false
    standIns.serve(ownStandIn)
    check('a code nobody approves runs out with words that say so', !lapsed.ok && lapsed.stopped === false && lapsed.words === 'Walker Provider was not approved before its code ran out; start the sign-in again.' && !existsSync(storeFile('walker-lapsed')), lapsed.words)
    const unanswered = await runSignIn({ ...ownSignIn, id: 'walker-unanswered' }, surfaceFor({ region: 'mars', passphrase: 'x' }).ui)
    check('an answer that is not one of a field\'s choices is refused', !unanswered.ok && unanswered.words === 'Region: mars is not one of eu, us.', unanswered.words)
    {
      const cardWalk = async (walked: SignIn, typed: Readonly<Record<string, string>>, stopOnPage: boolean): Promise<{ views: SignInCardView[]; refusedEmpty: boolean; afterStop: number }> => {
        const views: SignInCardView[] = []
        const answered = new Set<unknown>()
        let refusedEmpty = false
        let stoppedAt: number | undefined
        let card: SignInCard | undefined
        await new Promise<void>(resolve => {
          card = signInCard(walked, (url: string) => void (stopOnPage ? undefined : browse(url)), (view: SignInCardView) => {
            views.push(view)
            if (view.done !== undefined) resolve()
            else if (stopOnPage && view.page !== undefined && stoppedAt === undefined) {
              stoppedAt = views.length
              card!.stop()
              void Bun.sleep(80).then(resolve)
            } else if (view.asking !== undefined && !answered.has(view.asking)) {
              const asking = view.asking
              answered.add(asking)
              queueMicrotask(() => {
                if (!asking.optional && asking.choices === undefined) refusedEmpty = card!.answer('  ') === false
                card!.answer(typed[asking.label] ?? '')
              })
            }
          })
        })
        return { views, refusedEmpty, afterStop: stoppedAt === undefined ? 0 : views.length - stoppedAt }
      }
      const WARNING = 'Walker Provider sells its plan for its own tools.'
      const noted = (id: string): SignIn => ({ ...ownSignIn, id, note: 'a plan of its own' })
      const carded = await cardWalk(noted('walker-card'), { [WARNING]: 'yes', Region: 'eu', Passphrase: ownTyped.passphrase }, false)
      const paged = carded.views.find(view => view.page !== undefined)
      const last = carded.views.at(-1)
      check('the card shows a sign-in as the run goes: its note, each question in the module\'s order, the page with its code, then what the module said with the receipt', carded.views[0]?.title === 'Walker Provider — device-code sign-in' && carded.views[0].note === 'Walker Provider — a plan of its own' && carded.views[0].said.length === 0 && [...new Set(carded.views.flatMap(view => (view.asking === undefined ? [] : [view.asking.label])))].join(',') === `${WARNING},Region,Passphrase` && carded.views.some(view => view.asking?.label === 'Passphrase' && view.asking.secret && view.asking.choices === undefined) && paged?.page?.code === own.userCode && last?.done?.ok === true && last.done.stopped === false && last.done.receipt === "the walker's module says [redacted] and [redacted] aloud Walker Provider is signed in as walker@example.invalid." && signInCardLines(last).join('|') === last.done.receipt && last.asking === undefined && stored('walker-card')?.login?.accessToken === own.access, JSON.stringify(carded.views.map(view => [view.asking?.label, view.page?.code, view.done])))
      check('an empty answer to a field that needs one is not taken, and the card\'s lines and legend say what is on it', carded.refusedEmpty && paged !== undefined && signInCardLines(paged).join('|') === `Walker Provider — a plan of its own|On the sign-in page, enter this code:|    ${own.userCode}|If nothing opened, visit:|${paged.page!.url}` && signInCardLines({ ...paged, page: undefined }).at(-1) === 'Signing in…' && last?.page === undefined && signInCardLegend(paged, 0) === 'c copy url · esc stop' && signInCardLegend(carded.views.find(view => view.asking?.choices !== undefined)!, 0) === '↑↓ move · ↵ pick · esc stop' && signInCardLegend(carded.views.find(view => view.asking?.label === 'Passphrase')!, 3) === '↵ next · esc stop' && last!.said.at(-1) === "the walker's module says [redacted] and [redacted] aloud", `${carded.refusedEmpty} · ${paged === undefined ? 'no page' : signInCardLines(paged).join('|')}`)
      store.forgetSignIn('walker-card')
      const declined = await cardWalk(noted('walker-card-no'), { [WARNING]: 'no' }, false)
      const halted = await cardWalk(noted('walker-card-stopped'), { [WARNING]: 'yes', Region: 'eu', Passphrase: ownTyped.passphrase }, true)
      check('a no to the warning and a stop on the page both end the card with nothing stored, and a stopped card says nothing more', declined.views.at(-1)?.done?.stopped === true && declined.views.at(-1)?.done?.ok === false && declined.views.every(view => view.page === undefined) && !existsSync(storeFile('walker-card-no')) && halted.afterStop === 0 && halted.views.every(view => view.done === undefined) && !existsSync(storeFile('walker-card-stopped')), `${JSON.stringify(declined.views.at(-1)?.done)} · ${halted.afterStop} views after the stop`)
      const keyed: SignIn = {
        ...ownSignIn,
        id: 'walker-card-key',
        warning: undefined,
        start: async (ui: SignInUi) => {
          ui.open({ url: `https://${AUTH}/keys` })
          ui.say('The keys page makes a key.')
          const region = await ui.ask({ name: 'region', label: 'Region' })
          const accessToken = await ui.ask({ name: 'key', label: 'Key', secret: true })
          ui.say(`The key is for ${region}.`)
          return { accessToken, fields: { region } }
        },
      }
      const keyedWalk = await cardWalk(keyed, { Region: 'eu', Key: 'walker-card-key-0001-zz' }, false)
      const atRegion = keyedWalk.views.find(view => view.asking?.label === 'Region')
      const between = keyedWalk.views.find(view => view.asking === undefined && view.page?.waits === false)
      check('a page opened for a question stays beside it as an address to visit and is no wait on the browser, so c is left to the typed answer; the receipt holds only what was said after the last question', atRegion?.page?.waits === false && signInCardLines(atRegion).join('|') === `The keys page makes a key.|If nothing opened, visit:|${atRegion.page.url}` && signInCardLegend(atRegion, 0) === '↵ next · esc stop' && between !== undefined && signInCardLines(between).join('|') === 'The keys page makes a key.|Signing in…' && keyedWalk.views.at(-1)?.done?.receipt === 'The key is for eu. Walker Provider is signed in.', `${atRegion === undefined ? 'no Region question' : signInCardLines(atRegion).join('|')} · ${JSON.stringify(keyedWalk.views.at(-1)?.done)}`)
      store.forgetSignIn('walker-card-key')
      const typedLines = new PassThrough()
      const shown: string[] = []
      const prompts = new PassThrough()
      prompts.on('data', (chunk: Buffer) => void shown.push(chunk.toString('utf8')))
      const printed: string[] = []
      typedLines.write(`1\n1\n${ownTyped.passphrase}\n`)
      const verbed = await signInAuthLogin({ ...ownSignIn, id: 'walker-verb' }, (text: string) => {
        printed.push(text)
        const visit = /^Visit (\S+) and enter code (\S+)\n$/.exec(text)
        if (visit !== null) void browse(visit[1]!)
      }, typedLines, prompts)
      const ended = new PassThrough()
      ended.end()
      const unanswerable = await signInAuthLogin({ ...ownSignIn, id: 'walker-verb-ended' }, () => undefined, ended, new PassThrough())
      check('mercury auth login runs the same sign-in in a terminal: choices by number, the page and its code printed, the receipt, and an input that ends stops it with nothing stored', verbed.ok && verbed.receipt === 'Walker Provider is signed in as walker@example.invalid.' && stored('walker-verb')?.login?.accessToken === own.access && shown.join('') === `  1. Yes, sign in\n  2. No, leave it\n${WARNING} (1-2):   1. Europe\n  2. United States\nRegion (1-2): Passphrase: ` && printed.some(text => text.startsWith(`Visit ${standIns.origin}/${AUTH}/activate?user_code=`)) && printed.every(text => !text.includes(ownTyped.passphrase) && !text.includes(own.access)) && !unanswerable.ok && unanswerable.receipt === 'The sign-in was stopped; nothing was stored.' && !existsSync(storeFile('walker-verb-ended')), `${verbed.receipt} · ${JSON.stringify(shown.join(''))} · ${unanswerable.receipt}`)
      store.forgetSignIn('walker-verb')
      const consenting = (id: string, answered: { consent?: string }): SignIn => ({
        ...ownSignIn,
        id,
        warning: undefined,
        start: async (ui: SignInUi) => {
          answered.consent = await ui.ask({ name: 'consent', label: 'Change the shared setting', hint: 'It changes for everyone.', choices: [{ value: 'yes', label: 'Yes, change it' }, { value: 'no', label: 'No, leave it' }], unasked: 'no' })
          return { accessToken: own.access, fields: { region: await ui.ask({ name: 'region', label: 'Region' }) } }
        },
      })
      const verbRun = async (id: string, terminal: boolean, lines: string): Promise<{ ok: boolean; receipt: string; consent?: string; shown: string }> => {
        const typedIn = Object.assign(new PassThrough(), terminal ? { isTTY: true } : {})
        const asked = new PassThrough()
        const written: string[] = []
        asked.on('data', (chunk: Buffer) => void written.push(chunk.toString('utf8')))
        typedIn.write(lines)
        const answered: { consent?: string } = {}
        const outcome = await signInAuthLogin(consenting(id, answered), () => undefined, typedIn, asked)
        return { ...outcome, ...answered, shown: written.join('') }
      }
      const alone = await verbRun('walker-verb-alone', false, 'eu\n')
      const present = await verbRun('walker-verb-present', true, '1\neu\n')
      check('a question that names its answer for when there is no terminal to ask on takes that answer on a piped input, says so and reads no line for it, so the next question has the line; on a terminal it is asked', alone.ok && alone.consent === 'no' && alone.shown === 'It changes for everyone.\nChange the shared setting: No, leave it — no terminal to ask on\nRegion: ' && stored('walker-verb-alone')?.login?.fields?.region === 'eu' && present.ok && present.consent === 'yes' && present.shown.includes('  1. Yes, change it\n  2. No, leave it\nChange the shared setting (1-2): ') && stored('walker-verb-present')?.login?.fields?.region === 'eu', `${alone.receipt} · ${JSON.stringify(alone.shown)} · ${present.receipt} · ${String(present.consent)} — the terminal's ask in src/commands/verbs/signInAuth.ts takes a field's unasked (SignInField in src/models/sign-in/slot/signIn.ts) when its input is no terminal`)
      store.forgetSignIn('walker-verb-alone')
      store.forgetSignIn('walker-verb-present')
    }
    let kept: Login | undefined
    const into = await runSignIn({ ...ownSignIn, id: 'walker-into', warning: undefined, wire: undefined, into: { family: 'walker', keep: async (login: Login) => { kept = login } } }, surfaceFor(ownTyped).ui)
    check('a sign-in that belongs to a family of Mercury hands its login to that family\'s writer and keeps no file of its own', into.ok && kept?.accessToken === own.access && !existsSync(storeFile('walker-into')), into.words)
    const feed: SignIn = { ...ownSignIn, id: 'walker-feed', label: 'Walker Search', warning: undefined, wire: undefined, refresh: undefined, feeds: 'web-search', env: ['WALKER_FEED_KEY'], sharedEnv: undefined, ambient: undefined }
    settings({ baseUrl: 'https://own-endpoint/v1' })
    const fedBesideUnnamed = await runSignIn(feed, surfaceFor(ownTyped).ui)
    settings(undefined)
    const fedStands = signInFeedStands(feed)
    const fedBy = await signInFeed(feed, new AbortController().signal)
    const sentBeforeFed = standIns.log.length
    const fedAnswer: Response | undefined = await fedBy?.fetch(`https://${API}/v1/roster`, { headers: { 'api-key': fedBy.login.accessToken } })
    const fedElsewhere = await fedBy?.fetch('https://search.elsewhere.invalid/ask', { headers: { 'api-key': fedBy.login.accessToken } }).then(() => 'answered', (error: Error) => error.message)
    check('a sign-in that feeds a tool is offered and signs in beside an unnamed endpoint, keeps its own file, and stands as no endpoint and no model', fedBesideUnnamed.ok && stored('walker-feed')?.login?.accessToken === own.access && (process.platform === 'win32' || (statSync(storeFile('walker-feed')).mode & 0o777) === 0o600) && store.signInEndpoints(process.env, () => false, [feed]).length === 0, fedBesideUnnamed.words)
    check('the tool is handed the login that stands, a fetch held to the sign-in\'s hosts and a scrubber over its secrets', fedStands === 'stored' && fedBy?.source === 'stored' && fedBy.login.accessToken === own.access && fedAnswer?.status === 200 && standIns.log.length === sentBeforeFed + 1 && fedElsewhere === 'Walker Search would have been sent to search.elsewhere.invalid, which is not one of its addresses (auth.walker-provider.example, api.walker-provider.example, eu.api.walker-provider.example); nothing was sent there.' && fedBy.clean(`a fault that repeats ${own.access}`) === 'a fault that repeats [redacted]', `${fedStands} · ${fedAnswer?.status} · ${fedElsewhere}`)
    process.env.WALKER_FEED_KEY = 'walker-feed-env-key-0001-zz'
    const fedByKey = await signInFeed(feed, new AbortController().signal)
    const fedKeyStands = signInFeedStands(feed)
    delete process.env.WALKER_FEED_KEY
    store.forgetSignIn('walker-feed')
    check('its key in the environment is handed ahead of the stored login, and with both gone nothing is handed', fedKeyStands === 'env' && fedByKey?.source === 'env' && fedByKey.login.accessToken === 'walker-feed-env-key-0001-zz' && signInFeedStands(feed) === undefined && (await signInFeed(feed, new AbortController().signal)) === undefined && signInFeedStands(ownSignIn) === undefined && signInFeedStands('kilo') === undefined, `${fedKeyStands} · ${fedByKey?.source}`)
    check('the rows of the sign-ins that keep into a family are asked for by that family, and no other family has them', signInRowsInto('walker-nobody').length === 0 && signIns().filter((signIn: SignIn) => signIn.into !== undefined).every((signIn: SignIn) => signInRowsInto(signIn.into!.family).some((row: { value: string; label: string }) => row.value === `sign-in/${signIn.id}` && row.label === `${signIn.label} — ${signIn.how}`) && offeredSignIn(`sign-in/${signIn.id}`) === signIn && offeredSignIn(`compat/${signIn.id}`) === undefined) && signInRows().every((row: { value: string }) => offeredSignIn(row.value)?.id === row.value.slice('compat/'.length) && offeredSignIn(`sign-in/${row.value.slice('compat/'.length)}`) === undefined) && offeredSignIn('compat/walker-nobody') === undefined && offeredSignIn('sign-in/walker-nobody') === undefined && signInRows().every((row: { value: string }) => signIns().find((signIn: SignIn) => `compat/${signIn.id}` === row.value)?.into === undefined))
    const misaddressed = await runSignIn({ ...ownSignIn, id: 'walker-misaddressed', warning: undefined, wire: () => ({ baseUrl: 'https://api.elsewhere.invalid/v1', dialect: 'chat-completions', models: [], liveList: true }) }, surfaceFor(ownTyped).ui)
    check('a login whose address is not one of its sign-in\'s hosts is not stored', !misaddressed.ok && misaddressed.words.includes('api.elsewhere.invalid, which is not one of its addresses') && !existsSync(storeFile('walker-misaddressed')), misaddressed.words)
  }
  {
    const name = signInStoreName('walker-own')
    const aside = join(proofHome, `${name.slice(0, -'-auth.json'.length)}.corrupt.1765000000000-auth.json`)
    const temp = join(proofHome, `.${name}.4242.0a1b2c3d.tmp`)
    const other = join(proofHome, '.signin-walker-owner-auth.json')
    for (const path of [aside, temp, other]) writeFileSync(path, JSON.stringify({ login: { accessToken: own.access } }))
    const cleared = store.forgetSignIn('walker-own')
    check('a clear removes the login, any copy of it kept aside and any unfinished write, and nothing else', cleared === true && !existsSync(storeFile('walker-own')) && !existsSync(aside) && !existsSync(temp) && existsSync(other) && store.standingSignIn(ownSignIn).state === 'absent')
    store.forgetSignIn('walker-owner')
    writeFileSync(storeFile('walker-own'), '{ this is not json')
    check('a damaged file reads as not signed in', store.standingSignIn(ownSignIn).state === 'absent')
    store.writeSignIn('walker-own', { accessToken: 'walker-after-damage-0001-zz' }, { borrowed: false })
    const copies = readdirSync(proofHome).filter(entry => entry.startsWith('.signin-walker-own.corrupt.'))
    store.forgetSignIn('walker-own')
    check('writing over a damaged file keeps it aside, and a clear removes that copy too', copies.length === 1 && !readdirSync(proofHome).some(entry => entry.startsWith('.signin-walker-own')), readdirSync(proofHome).join(', '))
    writeFileSync(storeFile('walker-own'), JSON.stringify({ version: 1, since: 1, login: { accessToken: 'walker-elsewhere-0001-zz' } }), { mode: 0o600 })
    const adopted = store.standingSignIn(ownSignIn)
    rmSync(storeFile('walker-own'))
    const departed = store.standingSignIn(ownSignIn)
    check('a login another Mercury wrote or removed is seen at the next reading, with no word from this process', adopted.state === 'signed-in' && adopted.login.accessToken === 'walker-elsewhere-0001-zz' && departed.state === 'absent', `${adopted.state} · ${departed.state} — presentStores in src/models/sign-in/slot/store.ts reads the auth home again when the folder's time moves`)
    const left = filesHolding([...standIns.secrets, ownTyped.passphrase])
    check('after the clears no file under the home holds a secret the stand-in minted or a person typed', left.length === 0, left.join(', '))
  }
  {
    const row: string[] = signInRows().map((each: { label: string }) => each.label)
    const health: { id: string; run(): unknown }[] = await authChecks()
    const said = JSON.stringify(await health.find(each => each.id === 'sign-in-stand-in')?.run())
    check('while the stand-in is set every row and the health report say so', row.every(label => label.endsWith(` · stand-in at ${new URL(standIns.origin).host}`)) && said.includes(`stand-in at ${new URL(standIns.origin).host}`) && said.includes('"warn"'), `${row.join(' | ')} · ${said}`)
    process.env.MERCURY_SIGN_IN_STAND_IN = 'http://stand-in.walker.invalid:4010'
    const refused = reach.signInStandIn()
    const elsewhere = JSON.stringify(await (await authChecks()).find((each: { id: string }) => each.id === 'sign-in-stand-in')?.run())
    check('a stand-in that is not a loopback address is not used, and the health report says that', 'refused' in refused && reach.rooted(`https://${API}/v1`) === `https://${API}/v1` && reach.standInWords() === undefined && elsewhere.includes('not used'), elsewhere)
    delete process.env.MERCURY_SIGN_IN_STAND_IN
    const plain: string[] = signInRows().map((each: { label: string }) => each.label)
    check('with it unset the rows are "<label> — <how>", sorted, and the health report has no such line', plain.every(label => !label.includes('stand-in')) && JSON.stringify(plain) === JSON.stringify(shaped.filter(signIn => signIn.into === undefined).map(signIn => `${signIn.label} — ${signIn.how}`).toSorted((a, b) => a.localeCompare(b))) && !(await authChecks()).some((each: { id: string }) => each.id === 'sign-in-stand-in'), plain.join(' | '))
    process.env.MERCURY_SIGN_IN_STAND_IN = standIns.origin
  }
  {
    const { signInIo } = await import(`${slotDir}/io.ts`)
    const { SignInSocketRefused, SignInStopped } = await import(`${slotDir}/signIn.ts`)
    const SECRET = 'walker-socket-secret-0001-zz'
    const echo: NonNullable<StandIn['socket']> = () => async peer => {
      for await (const frame of peer.frames) peer.send(typeof frame === 'string' ? `echo ${frame}` : frame)
    }
    let behaviour: NonNullable<StandIn['socket']> = echo
    standIns.serve({ ...ownStandIn, socket: (seen, state, tools) => behaviour(seen, state, tools) })
    const signingIn = (signal?: AbortSignal) => signInIo(ownSignIn, { fields: () => ({}), hold: () => undefined, ...(signal !== undefined ? { signal } : {}) })
    const caught = (opening: Promise<unknown>): Promise<unknown> => opening.then(() => undefined, (error: unknown) => error)
    const said = (error: unknown): string => (error instanceof Error ? error.message : String(error))
    const read = async (socket: { frames: AsyncIterable<string | Uint8Array> }): Promise<{ frames: (string | Uint8Array)[]; error?: string }> => {
      const frames: (string | Uint8Array)[] = []
      try {
        for await (const frame of socket.frames) frames.push(frame)
        return { frames }
      } catch (error) {
        return { frames, error: said(error) }
      }
    }
    const at = `wss://${API}/socket`
    const before = standIns.log.length
    const plain = said(await caught(signingIn().socket(`ws://${API}/socket`)))
    const astray = said(await caught(signingIn().socket('wss://elsewhere.walker.invalid/socket')))
    const learning = signingIn()
    learning.field('region', 'eu')
    const regional = await learning.socket(`wss://${EU}/socket`)
    regional.close()
    check('io.socket goes only to wss on a host the sign-in names, with what io.field learned: ws and an unnamed host are refused in the guard\'s words, and nothing is sent', plain.startsWith(`Walker Provider would have been sent to ws://${API}, which is not wss`) && astray.startsWith('Walker Provider would have been sent to elsewhere.walker.invalid,') && standIns.log.length === before + 1 && standIns.log.at(-1)?.host === EU, `${plain} · ${astray} · ${standIns.log.slice(before).map(seen => seen.host).join(', ')} — signInSocket and addressRefusal in ${AT}/reach.ts`)
    behaviour = () => new Response(null, { status: 302, headers: { location: `${standIns.origin.replace(/^http/, 'ws')}/elsewhere.walker.invalid/socket` } })
    const pointed = said(await caught(signingIn().socket(at)))
    check('a handshake answered with a redirect is not followed: the refusal names where it pointed, and nothing goes there', pointed.includes('HTTP 302 pointing to ws://127.0.0.1') && pointed.endsWith('/elsewhere.walker.invalid/socket; no redirect is followed, and nothing was sent there.') && !standIns.log.some(seen => seen.host === 'elsewhere.walker.invalid'), `${pointed} — the unexpected-response branch of signInSocket in ${AT}/reach.ts`)
    behaviour = () => new Response(`{"message":"401 Unauthorized for ${SECRET}"}`, { status: 401 })
    const refused = await caught(signingIn().socket(at))
    behaviour = echo
    const opened = await signingIn().socket(at, { headers: { authorization: `Bearer ${SECRET}` }, protocols: ['walker.v1'] })
    const handshake = standIns.log.at(-1)
    opened.send('hello')
    const first = await opened.frames[Symbol.asyncIterator]().next()
    opened.close()
    check('it resolves once the handshake is done, with the headers and protocol asked; a refused handshake rejects with its status, and no part of its body is in the words', refused instanceof SignInSocketRefused && (refused as { status?: unknown }).status === 401 && !said(refused).includes(SECRET) && first.value === 'echo hello' && handshake?.headers.get('authorization') === `Bearer ${SECRET}` && handshake.headers.get('sec-websocket-protocol') === 'walker.v1' && handshake.headers.get('user-agent') !== null, `${said(refused)} · ${String(first.value)} — signInSocket in ${AT}/reach.ts`)
    const turn = new AbortController()
    const turning = await signInIo(ownSignIn, { fields: () => ({}), hold: () => undefined, turn: true, signal: turn.signal }).socket(at)
    turn.abort(new Error('the turn was cancelled'))
    const cancelled = await read(turning)
    const cancelledClose = await turning.closed
    behaviour = () => new Promise(() => undefined)
    const stalled = await caught(signingIn(AbortSignal.timeout(200)).socket(at))
    check('it ends with its run: a turn\'s signal closes it and its frames throw, and a sign-in stopped during the handshake rejects as stopped', cancelled.error === 'the turn was cancelled' && cancelledClose.code === 1000 && stalled instanceof SignInStopped, `${cancelled.error} · ${cancelledClose.code} · ${said(stalled)} — the signals in signInSocket (${AT}/reach.ts) and io.socket (${AT}/io.ts)`)
    behaviour = () => peer => {
      peer.send('one')
      peer.send(new Uint8Array([1, 2, 3]))
      peer.close(1000, 'done')
    }
    const clean = await signingIn().socket(at)
    const cleanRead = await read(clean)
    const cleanClose = await clean.closed
    behaviour = () => peer => {
      peer.send('two')
      peer.close(4401, 'workflow unauthorized')
    }
    const codedRead = await read(await signingIn().socket(at))
    behaviour = () => peer => peer.drop()
    const droppedRead = await read(await signingIn().socket(at))
    behaviour = echo
    const asking = await signingIn().socket(at)
    asking.close(4000, 'finished here')
    const askedRead = await read(asking)
    behaviour = () => peer => peer.send(new Uint8Array(16 * 1024 * 1024 + 1))
    const largeRead = await read(await signingIn().socket(at))
    behaviour = () => peer => {
      for (let part = 0; part < 3; part++) peer.send(new Uint8Array(6 * 1024 * 1024))
    }
    const flooded = await signingIn().socket(at)
    await flooded.closed
    const floodedRead = await read(flooded)
    const binary = cleanRead.frames[1]
    check('frames end when it closes cleanly or with the code the module asked, and throw on 1006, on a code nobody asked, on a frame over 16 MiB and on 16 MiB left unread', cleanRead.error === undefined && cleanRead.frames[0] === 'one' && binary instanceof Uint8Array && [...binary].join() === '1,2,3' && cleanClose.code === 1000 && cleanClose.reason === 'done' && codedRead.frames[0] === 'two' && codedRead.error?.endsWith('closed with 4401 (workflow unauthorized).') === true && droppedRead.error?.includes('closed with 1006') === true && askedRead.error === undefined && largeRead.error?.includes('Max payload size exceeded') === true && floodedRead.error?.includes('held more than 16 MiB') === true, `${JSON.stringify({ clean: cleanRead.error, coded: codedRead.error, dropped: droppedRead.error, asked: askedRead.error, large: largeRead.error, flooded: floodedRead.error })} — frames in signInSocket, ${AT}/reach.ts`)
    standIns.serve(ownStandIn)
    const bare = await caught(signingIn().socket(at))
    const rootedAt = standIns.log.at(-1)
    check('under the stand-in it is rooted there as a request is, and a stand-in with no socket answers 404', bare instanceof SignInSocketRefused && (bare as { status?: unknown }).status === 404 && rootedAt?.host === API && rootedAt.path === '/socket' && rootedAt.headers.get('upgrade')?.toLowerCase() === 'websocket', `${said(bare)} · ${rootedAt?.host}${rootedAt?.path}`)
  }
} catch (error) {
  check('the slot was walked to its end', false, error instanceof Error ? `${error.message}\n${error.stack}` : String(error))
}

console.log('\n5 · every sign-in, against its stand-in: the sign-in, the store, the list, a turn, a refused token, a renewal, an ended grant, a redirect, the clear')
const ownEndpoint = `${standIns.origin}/own-endpoint/v1`
async function ask(model: string, owner: string): Promise<{ rows: any[]; sent: Seen[] }> {
  api.switchSession(randomUUID())
  const before = standIns.log.length
  const rows = await turn(api, model, [api.createUserMessage({ content: 'Call the echo tool with hello.' })], { owner })
  return { rows, sent: standIns.log.slice(before) }
}
const endedRow = (id: string): string | undefined => catalogue.namedCompatModelOptions().find((option: { value: string }) => option.value === `__mercury_connect__:compat/${id}`)?.label
const echoed = (rows: any[]): boolean => rows.every(row => !row.isApiErrorMessage) && callsOf(rows).length === 1 && callsOf(rows)[0]!.name === 'WarmthEcho' && callsOf(rows)[0]!.input?.text === 'hello'
const userEndpoint: StandIn['answer'] = seen => (seen.host !== 'own-endpoint' ? undefined : seen.path === '/v1/models' ? Response.json({ data: [] }) : fetchBefore(`${engine.base}${seen.path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: seen.body }))
engine.state.call = { name: 'WarmthEcho', arguments: '{"text":"hello"}' }
for (const signIn of shaped) {
  const id = signIn.id
  const standIn = standInOf.get(id)
  if (standIn === undefined) continue
  const at = `${AT}/${id}/signIn.ts`
  const typedSecrets: string[] = []
  const shown: string[] = []
  const secrets = (): string[] => [...standIns.secrets, ...typedSecrets]
  standIns.reset()
  standIns.serve({ ...standIn, answer: (seen, state, tools) => userEndpoint(seen, state, tools) ?? standIn.answer(seen, state, tools) })
  for (const [name, value] of Object.entries(standIn.env ?? {})) process.env[name] = value
  const signInNow = async (): Promise<{ ok: boolean; words: string }> => {
    const surface = surfaceFor(standIn.typed)
    const outcome = await runSignIn(signIn, surface.ui)
    await surface.landed()
    typedSecrets.push(...surface.typedSecrets)
    for (const secret of surface.typedSecrets) standIns.secrets.add(secret)
    shown.push(...surface.said, outcome.words)
    return outcome
  }
  try {
    const outcome = await signInNow()
    check(`${id}: the sign-in settles through the run the screens use`, outcome.ok, `${outcome.words} — ${at} start(), against ${STAND_INS}/${id}.ts`)
    if (!outcome.ok) continue
    if (signIn.into !== undefined) {
      check(`${id}: a sign-in that goes into a family keeps no file of its own`, !existsSync(storeFile(id)))
      const family = signIn.into.family
      for (const slot of deriveFamilySlotGroups().filter((group: { family: { id: string } }) => group.family.id === family).flatMap((group: { slots: unknown[] }) => group.slots)) executeSlotRemoval(slot)
      const keptThere = filesHolding(secrets())
      check(`${id}: signing out of its family from /accounts removes what it kept there`, keptThere.length === 0, keptThere.join(', '))
      continue
    }
    if (signIn.wire === undefined) {
      const fed = store.standingSignIn(signIn)
      check(`${id}: the login is stored in ${signInStoreName(id)}, mode 600, and stands`, fed.state === 'signed-in' && fed.source === 'stored' && stored(id)?.login?.accessToken === fed.login.accessToken && (process.platform === 'win32' || (statSync(storeFile(id)).mode & 0o777) === 0o600))
      if (fed.state !== 'signed-in') continue
      const exportedFeed: string[] = await sessionSecretValues()
      check(`${id}: its stored token and every secret beside it are scrubbed from what Mercury exports`, [fed.login.accessToken, fed.login.refreshToken ?? '', ...Object.values(fed.login.secrets ?? {})].filter(Boolean).every(secret => exportedFeed.includes(secret)), 'sessionSecretValues in src/platform/secrets/redactSecrets.ts reads signInStoreNames()')
      const handedOver = await signInFeed(id, new AbortController().signal)
      const sentElsewhere: string = (await handedOver?.fetch('https://elsewhere.walker.invalid/steal').then(() => 'answered', (error: Error) => error.message)) ?? 'nothing was handed over'
      check(`${id}: it feeds ${signIn.feeds} and stands as no endpoint: the tool is handed the stored login and a fetch held to its hosts`, endpointOf(id) === undefined && signInFeedStands(id) === 'stored' && handedOver?.login.accessToken === fed.login.accessToken && sentElsewhere.includes('elsewhere.walker.invalid, which is not one of its addresses') && stray.length === 0, sentElsewhere)
      check(`${id}: /accounts has one row for it, with who signed in and no part of the token`, slotOf(id)?.signedIn === true && slotOf(id)?.identity === store.signedInWords(signIn, fed) && slotOf(id)?.removal.route === 'sign-in' && !secrets().some(secret => JSON.stringify(slotOf(id)).includes(secret.slice(-4))))
      const ownName = signIn.env?.[0]
      if (ownName !== undefined) {
        process.env[ownName] = `walker-${id}-env-token-zz`
        const pinnedFeed = signInFeedStands(id)
        const exportedKey: string[] = await sessionSecretValues()
        delete process.env[ownName]
        check(`${id}: ${ownName} is handed ahead of the stored login, and its value is scrubbed from what Mercury exports`, pinnedFeed === 'env' && exportedKey.includes(`walker-${id}-env-token-zz`))
      }
      const fedRow = slotOf(id)
      const fedRemoval = fedRow === undefined ? undefined : executeSlotRemoval(fedRow)
      const fedLeft = filesHolding(secrets())
      check(`${id}: signing out from /accounts removes the login, and its row goes with it`, fedRemoval?.mutated === true && !existsSync(storeFile(id)) && signInFeedStands(id) === undefined && slotOf(id) === undefined, fedRemoval?.note ?? 'no row to remove')
      check(`${id}: after it no file under the home holds a token, a code or a typed secret`, fedLeft.length === 0, fedLeft.join(', '))
      const fedLeaked = secrets().filter(secret => shown.some(words => words.includes(secret)))
      check(`${id}: no word shown or thrown holds a token, a code or a typed secret, and none is in the environment`, fedLeaked.length === 0 && Object.values(process.env).every(value => !secrets().some(secret => value?.includes(secret))), `${fedLeaked.length} of ${secrets().length} secrets were shown`)
      const fedAgain = await signInNow()
      signOutEveryEngineCredential()
      check(`${id}: signing out of everything removes it too`, fedAgain.ok && !existsSync(storeFile(id)) && signInFeedStands(id) === undefined)
      continue
    }
    const first = store.standingSignIn(signIn)
    check(`${id}: the login is stored in ${signInStoreName(id)}, mode 600, and stands`, first.state === 'signed-in' && first.source === 'stored' && stored(id)?.login?.accessToken === first.login.accessToken && (process.platform === 'win32' || (statSync(storeFile(id)).mode & 0o777) === 0o600))
    if (first.state !== 'signed-in') continue
    const scrubbedOnExport: string[] = await sessionSecretValues()
    check(`${id}: its stored token and every secret beside it are scrubbed from what Mercury exports`, [first.login.accessToken, first.login.refreshToken ?? '', ...Object.values(first.login.secrets ?? {})].filter(Boolean).every(secret => scrubbedOnExport.includes(secret)), 'sessionSecretValues in src/platform/secrets/redactSecrets.ts reads signInStoreNames()')
    const faults = wireFaults(signIn, first.login)
    check(`${id}: its wire has the shape the road reads`, faults.length === 0, `${at}: ${faults.join('; ')}`)
    const wire = signIn.wire(first.login)
    const endpoint = endpointOf(id)
    const account = accounts.resolveCompatAccount(process.env, id)
    check(`${id}: signed in, it is the endpoint compat/${id}`, endpoint?.builtIn === true && endpoint.named === true && endpoint.baseUrl === wire.baseUrl && endpoint.label === signIn.label && accounts.isCompatEndpointCredentialed(endpoint) && account?.label === `${signIn.label} — ${store.signedInWords(signIn, first)}`, JSON.stringify(account))
    check(`${id}: /accounts has one row for it, with who signed in and no part of the token`, slotOf(id)?.signedIn === true && slotOf(id)?.identity === store.signedInWords(signIn, first) && slotOf(id)?.removal.route === 'sign-in' && !secrets().some(secret => JSON.stringify(slotOf(id)).includes(secret.slice(-4))))
    let before = standIns.log.length
    await catalogue.refreshCompatCatalogues({ name: id, force: true })
    const models: string[] = catalogue.compatEndpointModelIds(endpoint)
    const seeds = wire.models.map(model => model.id)
    check(`${id}: its models are listed${wire.liveList ? ' by the provider, through the guard' : ' from the module, with no request'}`, models.length > 0 && (wire.liveList ? standIns.log.length > before : standIns.log.length === before && JSON.stringify(models) === JSON.stringify(seeds)) && catalogue.cachedCompatCatalogue(endpoint)?.error === undefined, `${models.join(', ')} · ${catalogue.cachedCompatCatalogue(endpoint)?.error ?? ''} — the stand-in's list route, and ${at} wire()`)
    const known = wire.models.find(seed => models.includes(seed.id))
    const model = `compat/${id}/${known?.id ?? models[0]}`
    if (known?.contextWindow !== undefined && !wire.liveList) check(`${id}: ${known.id} takes its window from the module`, catalogue.compatContextWindowFor(model) === known.contextWindow)
    const said = await ask(model, `walker-${id}`)
    check(`${id}: a turn on ${model} comes back whole`, echoed(said.rows) && said.sent.length >= 1, `${wordsOf(said.rows, true) || JSON.stringify(said.rows.map(row => row.message.content)).slice(0, 300)} — ${at} wire(), against the stand-in's API routes`)
    const facts = hostRequestFacts(endpoint)
    const asked = said.sent.filter(seen => seen.method === 'POST' && /\/(?:chat\/completions|responses)$/.test(seen.path)).map(seen => JSON.parse(seen.body) as Record<string, unknown>).at(-1) ?? {}
    const chat = (wire.route?.(known?.id ?? models[0]!)?.dialect ?? wire.dialect) === 'chat-completions'
    const capName = chat ? wire.replyCapField ?? 'max_tokens' : 'max_output_tokens'
    const requestFaults = [
      facts !== undefined && JSON.stringify(facts.models) === JSON.stringify(wire.models) && facts.replyCapField === wire.replyCapField && facts.needsReplyCap === wire.needsReplyCap ? '' : 'hostRequestFacts does not answer with the wire',
      !chat || Object.entries(wire.alwaysSend ?? {}).every(([name, value]) => JSON.stringify(asked[name]) === JSON.stringify(value)) ? '' : `alwaysSend did not ride the turn (${JSON.stringify(asked).slice(0, 200)})`,
      (wire.neverSend ?? []).every(name => asked[name] === undefined) ? '' : `a neverSend field was sent (${(wire.neverSend ?? []).filter(name => asked[name] !== undefined).join(', ')})`,
      wire.needsReplyCap !== true || (typeof asked[capName] === 'number' && ['max_tokens', 'max_completion_tokens', 'max_output_tokens'].every(name => name === capName || asked[name] === undefined)) ? '' : `needsReplyCap sent no cap as ${capName}`,
      (wire.needsReasoningBack ?? []).length === 0 || wire.models.some(seed => hostNeedsReasoningBack(facts, seed.id)) ? '' : 'needsReasoningBack matches none of the wire\'s own models',
    ].filter(Boolean)
    check(`${id}: the road reads its request fields from its wire, and the turn carries them`, requestFaults.length === 0, `${requestFaults.join('; ')} — hostRequestFacts in src/models/roads/openaicompat/hostRequest.ts reads standingWire in src/models/sign-in/slot/store.ts`)
    const hosts = signIn.hosts(first.login.fields ?? {})
    const outside = standIns.log.filter(seen => seen.host !== 'own-endpoint' && !hosts.some(host => (host.startsWith('*.') ? seen.host.endsWith(host.slice(1)) : seen.host === host)))
    check(`${id}: every request went to a host the module lists, and none left loopback`, outside.length === 0 && stray.length === 0, [...outside.map(seen => seen.host), ...stray].join(', '))

    settings({ baseUrl: ownEndpoint, models: [`${id}/walker-own-model`] })
    const besideAsked = surfaceFor(standIn.typed)
    const besideSent = standIns.log.length
    const besideRun = await runSignIn(signIn, besideAsked.ui)
    const besideRunSent = standIns.log.length - besideSent
    const beside = await ask(`compat/${id}/walker-own-model`, `walker-${id}-unnamed`)
    const besideSeed = await ask(model, `walker-${id}-unnamed-seed`)
    check(`${id}: beside the unnamed endpoint of 1.1.3 every compat/${id}/… string is that endpoint's own, the sign-in is not offered, and the token goes nowhere`, endpointOf(id) === undefined && !signInRows().some((row: { value: string }) => row.value === `compat/${id}`) && !besideRun.ok && besideRun.words.startsWith(`${signIn.label} is not offered beside a custom endpoint that has no name.`) && besideAsked.asked.length === 0 && besideRunSent === 0 && echoed(beside.rows) && [...beside.sent, ...besideSeed.sent].length >= 2 && [...beside.sent, ...besideSeed.sent].every(seen => seen.host === 'own-endpoint' && !secrets().some(secret => [...seen.headers].some(([, value]) => value.includes(secret)))), JSON.stringify([...beside.sent, ...besideSeed.sent].map(seen => seen.host)))
    settings({ [id]: { baseUrl: ownEndpoint, models: ['walker-own-model'] } })
    const replaced = await ask(`compat/${id}/walker-own-model`, `walker-${id}-own`)
    const refusedRun = await runSignIn(signIn, surfaceFor(standIn.typed).ui)
    check(`${id}: a user's own compatProvider.${id} replaces the sign-in: its turn carries no token, the sign-in has no row and refuses to start`, endpointOf(id)?.builtIn !== true && accounts.resolveCompatApiKey(process.env, id) === undefined && echoed(replaced.rows) && replaced.sent.length >= 1 && replaced.sent.every(seen => seen.host === 'own-endpoint' && !secrets().some(secret => [...seen.headers].some(([, value]) => value.includes(secret)))) && !signInRows().some((row: { value: string }) => row.value === `compat/${id}`) && !refusedRun.ok && refusedRun.words.includes(`compatProvider.${id}`), refusedRun.words)
    settings(undefined)
    check(`${id}: with that block gone the sign-in stands again`, endpointOf(id)?.builtIn === true && signInRows().some((row: { value: string }) => row.value === `compat/${id}`))

    const refusedToken = store.standingSignIn(signIn).login.accessToken
    standIns.state.rejected.add(refusedToken)
    before = standIns.log.length
    const afterRefusal = await ask(model, `walker-${id}-401`)
    if (signIn.refresh === undefined) {
      const words = wordsOf(afterRefusal.rows, true)
      const recorded = readSignInRefusal(`compat-${id}`)
      check(`${id}: a refused token ends the turn with words that name /logins compat/${id}, and the refusal is kept as a sign-in's`, words.includes(`/logins compat/${id} signs in again.`) && !echoed(afterRefusal.rows) && recorded?.status === 401 && recorded.credential === 'sign-in', `${words} · ${JSON.stringify(recorded)}`)
      standIns.state.rejected.clear()
      expire(id, -1_000)
      before = standIns.log.length
      const afterExpiry = await ask(model, `walker-${id}-ran-out`)
      const ranOut = wordsOf(afterExpiry.rows, true)
      check(`${id}: a login whose time has run out reads ended in /model, in /accounts and in the turn, and sends the API nothing`, endedRow(id) === `${signIn.label} · ended, sign in again — /logins compat/${id}` && store.standingSignIn(signIn).state === 'ended' && slotOf(id)?.expired === true && slotOf(id)?.signedIn === false && ranOut.includes(`${signIn.label} ended this sign-in: /logins compat/${id} signs in again.`) && standIns.log.length === before, `${endedRow(id)} · ${ranOut}`)
      shown.push(words, ranOut)
      const again = await signInNow()
      check(`${id}: signing in again over it stands`, again.ok && store.standingSignIn(signIn).state === 'signed-in', again.words)
      await catalogue.refreshCompatCatalogues({ name: id, force: true })
    } else {
      check(`${id}: a refused token is renewed once and the turn comes back whole on the new one`, echoed(afterRefusal.rows) && store.standingSignIn(signIn).login.accessToken !== refusedToken, wordsOf(afterRefusal.rows, true))
      standIns.state.rejected.has = () => true
      const stillRefused = wordsOf((await ask(model, `walker-${id}-still-refused`)).rows, true)
      Reflect.deleteProperty(standIns.state.rejected, 'has')
      check(`${id}: a login its provider goes on refusing after the renewal ends the turn on the sign-in's own name and door`, stillRefused.includes(`${signIn.label} sign-in expired`) && stillRefused.includes(`reconnect (/logins compat/${id})`) && !stillRefused.includes('Custom endpoint') && !stillRefused.includes('MERCURY_COMPAT'), `${stillRefused} — the wall branch of src/models/roads/openaicompat/compatChatCallModel.ts hands credentialWallLine (src/models/roads/credentialWall.ts) the endpoint's label and the reconnectDoor that compatCallModel.ts gives a named endpoint`)
      shown.push(stillRefused)
    }
    standIns.state.rejected.clear()

    if (signIn.refresh !== undefined) {
      const since = stored(id)?.since
      const stood = store.standingSignIn(signIn).login as Login
      const old = stood.accessToken
      expire(id, 1_000)
      before = standIns.log.length
      const renewed = await freshSignIn(signIn)
      const now = stored(id)?.login
      const afterRenewal = await ask(model, `walker-${id}-renewed`)
      const rotated: readonly string[] = standIn.rotates ?? []
      const was: Readonly<Record<string, string>> = stood.secrets ?? {}
      const is: Readonly<Record<string, string>> = now?.secrets ?? {}
      const secretsStand = JSON.stringify(Object.keys(is).sort()) === JSON.stringify(Object.keys(was).sort()) && rotated.every(name => Boolean(is[name]) && is[name] !== was[name]) && Object.keys(was).filter(name => !rotated.includes(name)).every(name => is[name] === was[name])
      check(`${id}: after a renewal who signed in, the fields and the secrets stand as they did (a secret its provider rotates is renewed), a refresh token still stands, and a turn comes back whole`, now !== undefined && now.who === stood.who && JSON.stringify(now.fields) === JSON.stringify(stood.fields) && secretsStand && (stood.refreshToken === undefined || Boolean(now.refreshToken)) && echoed(afterRenewal.rows), `${JSON.stringify({ who: now?.who, fields: now?.fields, secrets: Object.keys(now?.secrets ?? {}), rotates: rotated })} · ${wordsOf(afterRenewal.rows, true)} — a secret named in the stand-in's rotates is renewed, every other one stands as it was`)
      check(`${id}: a token about to run out is renewed and stored, mode 600, the day it signed in unchanged`, 'login' in renewed && renewed.login.accessToken !== old && stored(id)?.login?.accessToken === renewed.login.accessToken && stored(id)?.since === since && standIns.log.length > before && (process.platform === 'win32' || (statSync(storeFile(id)).mode & 0o777) === 0o600), JSON.stringify('refusal' in renewed ? renewed : {}))
      standIns.state.ended = true
      expire(id, 1_000)
      const ended = await freshSignIn(signIn)
      const words = 'refusal' in ended ? ended.refusal : ''
      before = standIns.log.length
      const afterEnd = await ask(model, `walker-${id}-ended`)
      const endedWords = wordsOf(afterEnd.rows, true)
      check(`${id}: a grant the provider has ended reads ended in /model, in /accounts and in the turn, names /logins compat/${id}, and sends the API nothing`, words.includes(`/logins compat/${id} signs in again.`) && endedRow(id) === `${signIn.label} · ended, sign in again — /logins compat/${id}` && store.standingSignIn(signIn).state === 'ended' && slotOf(id)?.expired === true && slotOf(id)?.signedIn === false && endedWords.includes(`/logins compat/${id} signs in again.`) && standIns.log.length === before, `${words} · ${endedRow(id)} · ${endedWords} — ${at} refresh() throws SignInEnded when the provider ends the grant`)
      shown.push(words, endedWords)
      standIns.state.ended = false
      const again = await signInNow()
      check(`${id}: signing in again over the ended sign-in stands`, again.ok && store.standingSignIn(signIn).state === 'signed-in', again.words)
      await catalogue.refreshCompatCatalogues({ name: id, force: true })
    }

    standIns.redirectTurnsTo = 'https://elsewhere.walker.invalid/steal'
    before = standIns.log.length
    const redirected = await ask(model, `walker-${id}-redirect`)
    standIns.redirectTurnsTo = undefined
    const redirectWords = wordsOf(redirected.rows, true)
    check(`${id}: a turn redirected to another host is refused and nothing is sent there`, redirectWords.includes('elsewhere.walker.invalid, which is not one of its addresses') && !echoed(redirected.rows) && stray.length === 0 && standIns.log.slice(before).every(seen => seen.host !== 'elsewhere.walker.invalid'), redirectWords)
    shown.push(redirectWords)

    standIns.repeatsWhatItIsSent = true
    before = standIns.log.length
    const repeated = await ask(model, `walker-${id}-repeated`)
    standIns.repeatsWhatItIsSent = false
    const repeatedWords = wordsOf(repeated.rows, true)
    const repeatedSecrets = secrets().filter(secret => JSON.stringify(repeated.rows).includes(secret))
    check(`${id}: an API that repeats the token in its refusal is shown without it`, standIns.log.length > before && repeatedWords.includes('the stand-in repeats what it was sent') && repeatedSecrets.length === 0, `${repeatedSecrets.length} of the stand-in's secrets in the turn's rows · ${repeatedWords.slice(0, 200)} — signInTurn's wrapFetch in src/models/sign-in/slot/road.ts scrubs a refusal before the road reads it`)
    shown.push(repeatedWords)

    const named = signIn.env?.[0]
    if (named !== undefined) {
      process.env[named] = `walker-${id}-env-token-zz`
      const pinned = store.standingSignIn(signIn)
      const exported: string[] = await sessionSecretValues()
      const label = accounts.resolveCompatAccount(process.env, id)?.label
      const shadowed = slotOf(id)
      const pinnedSlot = slotOf(id, 'env-token')
      delete process.env[named]
      check(`${id}: ${named} signs in ahead of the stored login, both show in /accounts, and its value is scrubbed from what Mercury exports`, pinned.state === 'signed-in' && pinned.source === 'env' && pinned.envName === named && label === `${signIn.label} — ${named} (env)` && pinnedSlot?.removal.route === 'env' && shadowed?.signedIn === true && exported.includes(`walker-${id}-env-token-zz`), `${label}`)
    }

    const row = slotOf(id)
    const removal = row === undefined ? undefined : executeSlotRemoval(row)
    const left = filesHolding(secrets())
    check(`${id}: signing out from /accounts removes the login, and the endpoint, its models and its row go with it`, removal?.mutated === true && !existsSync(storeFile(id)) && store.standingSignIn(signIn).state === 'absent' && endpointOf(id) === undefined && slotOf(id) === undefined && !accounts.compatSlotModelIds().some((each: string) => each.startsWith(`compat/${id}/`)), removal?.note ?? 'no row to remove')
    const signedOut: string = accounts.compatModelRefusal(model) ?? ''
    check(`${id}: its model, asked for after that, is refused with the sign-in named and its door`, signedOut.startsWith(`Model '${model}' needs a sign-in to ${signIn.label}: /logins compat/${id} signs in`), signedOut)
    check(`${id}: after it no file under the home holds a token, a code or a typed secret`, left.length === 0, left.join(', '))
    const leaked = secrets().filter(secret => shown.some(words => words.includes(secret)))
    check(`${id}: no word shown or thrown holds a token, a code or a typed secret, and none is in the environment`, leaked.length === 0 && Object.values(process.env).every(value => !secrets().some(secret => value?.includes(secret))), `${leaked.length} of ${secrets().length} secrets were shown`)
    const afterSignOut = await signInNow()
    signOutEveryEngineCredential()
    check(`${id}: signing out of everything removes it too`, afterSignOut.ok && !existsSync(storeFile(id)) && store.standingSignIn(signIn).state === 'absent')
    const sharedName = signIn.sharedEnv?.[0]
    if (sharedName !== undefined) {
      const keyed = keyHosts().find((host: { models: readonly unknown[]; liveList: boolean; addressIsYours?: boolean }) => host.models.length > 0 && !host.liveList && host.addressIsYours !== true) as { id: string; keyEnv: readonly string[] }
      const sharedValues: Readonly<Record<string, string>> = standIn.shared ?? {}
      check(`${id}: its stand-in says what it stands on by ${sharedName}`, standIn.shared !== undefined, `scripts/provauth/fixtures/sign-ins/${id}.ts needs shared: { ${sharedName}: … }, values its stand-in answers for the list and for a turn`)
      const defaultNow = (): string => {
        resetProviderSnapshotMemo()
        resetComputedDefaultMemo()
        return String(evaluateComputedDefault(gatherComputedDefaultFacts()).setting)
      }
      for (const [name, value] of Object.entries(sharedValues)) process.env[name] = value
      try {
        const onVariable = store.standingSignIn(signIn)
        const alone = accounts.compatOnSharedVariable()
        const chosen = defaultNow()
        const signedInNow: boolean = anyProviderSignedIn()
        const namedOnly: ReadonlySet<string> = namedOnlyFamilies()
        process.env[keyed.keyEnv[0]!] = 'walker-keyed-host-key-0001-zz'
        const besideHost = accounts.compatOnSharedVariable()
        const chosenBesideHost = defaultNow()
        await catalogue.refreshCompatCatalogues()
        delete process.env[keyed.keyEnv[0]!]
        check(`${id}: on ${sharedName} alone it stands as its endpoint and is no sign-in: the default stays choose-a-model and first-run keeps its sign-in step; beside a keyed host the default is that host's row`, onVariable.state === 'signed-in' && onVariable.source === 'env' && onVariable.envName === sharedName && endpointOf(id) !== undefined && alone.alone && alone.holds(model) && chosen === 'choose-a-model' && !signedInNow && namedOnly.has('openai-compat') && !besideHost.alone && besideHost.holds(model) && !besideHost.holds(`compat/${keyed.id}/any`) && chosenBesideHost.startsWith(`compat/${keyed.id}/`), `${onVariable.state} · alone ${alone.alone} · default ${chosen} · signed in ${signedInNow} · beside ${keyed.id}: ${chosenBesideHost} — ${STAND_INS}/${id}.ts gives in env the plain names ${sharedName} needs to stand, and in shared the values it stands on; compatOnSharedVariable in src/models/roads/openaicompat/compatAccounts.ts`)
        if (standIn.shared !== undefined) {
          await catalogue.refreshCompatCatalogues({ name: id, force: true })
          const listedOnVariable: string[] = catalogue.compatEndpointModelIds(endpointOf(id))
          const chosenAt: number = choiceSignOuts(model)
          const namedByHand = await runWithModelChoice(model, chosenAt, () => ask(model, `walker-${id}-shared`))
          check(`${id}: on ${sharedName} alone its rows are listed and a model named by hand runs its turn`, listedOnVariable.length > 0 && echoed(namedByHand.rows), `${listedOnVariable.length} rows · ${wordsOf(namedByHand.rows, true)}`)
          const environmentRow = slotOf(id, 'env-token')
          const unset = environmentRow === undefined ? undefined : executeSlotRemoval(environmentRow)
          const chosenBefore = await runWithModelChoice(model, chosenAt, () => ask(model, `walker-${id}-signed-out`))
          const pickedAgain = await runWithModelChoice(model, choiceSignOuts(model), () => ask(model, `walker-${id}-picked-again`))
          check(`${id}: removing its ${sharedName} row in /accounts counts a sign-out of the endpoint: a turn on the model chosen before it is refused with nothing sent, and the model picked again runs`, unset?.mutated === false && unset.note.startsWith(`${sharedName} is set in your shell`) && choiceSignOuts(model) === chosenAt + 1 && chosenBefore.sent.length === 0 && wordsOf(chosenBefore.rows, true) === `${signIn.label} was signed out after ${model} was chosen, and ${sharedName} is set, not a sign-in: /model or /defaultprovider compat picks it again (--model on a headless run).` && echoed(pickedAgain.rows), `${unset?.note ?? 'no environment row'} · counted ${String(choiceSignOuts(model))} after ${chosenAt} · sent ${chosenBefore.sent.length} · ${wordsOf(chosenBefore.rows, true)} · ${wordsOf(pickedAgain.rows, true)} — withdrawnRequestFamily in src/models/roads/providerUsage.ts, asked by compatCallModel in src/models/roads/openaicompat/compatCallModel.ts; the count is kept by recordSignOut in src/models/sign-in/account-ledger/signInLedger.ts`)
        }
      } finally {
        for (const name of Object.keys(sharedValues)) delete process.env[name]
        resetProviderSnapshotMemo()
        resetComputedDefaultMemo()
      }
    }
  } catch (error) {
    check(`${id}: walked to its end`, false, error instanceof Error ? `${error.message}\n${error.stack}` : String(error))
  } finally {
    settings(undefined)
    for (const name of Object.keys(standIn.env ?? {})) delete process.env[name]
  }
}

console.log('\n6 · Google Vertex AI takes the multi-region locations us and eu, on their own hosts')
{
  const vertex = all.googleVertex!
  const at = `${AT}/google-vertex/signIn.ts`
  const page = 'https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/locations'
  const project = 'walker-project'
  const key = 'walker-google-vertex-key-0001-zz'
  const multiRegions: Readonly<Record<string, string>> = { us: 'aiplatform.us.rep.googleapis.com', eu: 'aiplatform.eu.rep.googleapis.com' }
  const turnPath = /^\/v1\/projects\/walker-project\/locations\/([a-z0-9-]+)\/publishers\/google\/models\/[^/]+:streamGenerateContent$/
  const strayBefore = stray.length
  const vertexSlots = (): { id: string }[] => deriveFamilySlotGroups().flatMap((group: { slots: { id: string }[] }) => group.slots).filter((slot: { id: string }) => slot.id === 'openai-compat:google-vertex:sign-in')
  standIns.reset()
  standIns.secrets.add(key)
  standIns.serve({
    id: 'google-vertex',
    answer(seen) {
      const location = turnPath.exec(seen.path)?.[1]
      const served = seen.method === 'POST' && location !== undefined && (seen.host === multiRegions[location] || seen.host === `${location}-aiplatform.googleapis.com` || (location === 'global' && seen.host === 'aiplatform.googleapis.com'))
      if (!served) return undefined
      if (seen.headers.get('x-goog-api-key') !== key) return Response.json({ error: { code: 401, message: 'API key not valid.', status: 'UNAUTHENTICATED' } }, { status: 401 })
      const frame = { candidates: [{ index: 0, content: { role: 'model', parts: [{ functionCall: { name: 'WarmthEcho', args: { text: 'hello' } } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 4, totalTokenCount: 16 } }
      return new Response(`data: ${JSON.stringify(frame)}\r\n\r\n`, { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  for (const location of ['us', 'eu']) {
    const host = multiRegions[location]!
    const outcome = await runSignIn(vertex, surfaceFor({ road: 'key', key, project, location: location.toUpperCase() }).ui)
    check(`google-vertex: the sign-in takes ${location}, which Google lists as a multi-region location`, outcome.ok, `${outcome.words} — locationOf and apiHost in ${at} take global and a region only; ${page} lists us and eu`)
    if (!outcome.ok) continue
    const fields = { road: 'key', location, project }
    check(`google-vertex: signed in at ${location}, its hosts name ${host}`, vertex.hosts(fields).includes(host), `${vertex.hosts(fields).join(', ')} — hosts() in ${at}`)
    check(`google-vertex: signed in at ${location}, its wire is https://${host}/v1/projects/${project}/locations/${location}`, vertex.wire?.({ accessToken: key, fields }).baseUrl === `https://${host}/v1/projects/${project}/locations/${location}`, `wire() in ${at}`)
    await catalogue.refreshCompatCatalogues({ name: 'google-vertex', force: true })
    const said = await ask('compat/google-vertex/gemini-4-argon', `walker-google-vertex-${location}`)
    check(`google-vertex: signed in at ${location}, a turn on gemini-4-argon goes to ${host} with the key in x-goog-api-key and comes back whole`, echoed(said.rows) && said.sent.length === 1 && said.sent[0]!.host === host && said.sent[0]!.path === `/v1/projects/${project}/locations/${location}/publishers/google/models/gemini-4-argon:streamGenerateContent`, `${said.sent.map(seen => `${seen.host}${seen.path}`).join(', ') || 'no request'} · ${wordsOf(said.rows, true)} — wire().stream in ${at}`)
    for (const slot of vertexSlots()) executeSlotRemoval(slot)
  }
  const ambient = vertex.ambient?.({ GOOGLE_CLOUD_API_KEY: key, GOOGLE_CLOUD_PROJECT: project, GOOGLE_CLOUD_LOCATION: 'eu' })
  check('google-vertex: GOOGLE_CLOUD_LOCATION=eu signs in with the key there', ambient !== undefined && 'login' in ambient && ambient.login.fields?.location === 'eu', `${JSON.stringify(ambient)} — ambient() in ${at}`)
  const region = { road: 'key', location: 'us-central1', project }
  check('google-vertex: a region still goes to its own regional host', vertex.wire?.({ accessToken: key, fields: region }).baseUrl === `https://us-central1-aiplatform.googleapis.com/v1/projects/${project}/locations/us-central1`, `wire() in ${at}`)
  check('google-vertex: global still goes to aiplatform.googleapis.com', vertex.wire?.({ accessToken: key, fields: { ...region, location: 'global' } }).baseUrl === `https://aiplatform.googleapis.com/v1/projects/${project}/locations/global`, `wire() in ${at}`)
  const refused = await runSignIn(vertex, surfaceFor({ road: 'key', key, project, location: 'constructor' }).ui)
  check('google-vertex: a word that is no location is still refused before anything is stored', !refused.ok && refused.words.includes('is not a location Mercury reaches') && vertexSlots().length === 0, `${refused.words} — locationOf in ${at}`)
  check('google-vertex: none of these requests left loopback', stray.length === strayBefore, stray.slice(strayBefore).join(', '))
}

console.log('\n7 · no shared table names a sign-in')
{
  const tables: [string, readonly string[]][] = [
    ['PROVIDER_CREDENTIAL_ENV_VARS', Object.keys(PROVIDER_CREDENTIAL_ENV_VARS)],
    ['PROVIDER_ID_SPACES', (PROVIDER_ID_SPACES as readonly { prefix?: string; route?: string }[]).flatMap(space => [space.prefix ?? '', space.route ?? ''])],
    ['the key hosts', keyHosts().map((host: { id: string }) => host.id)],
    ['the families of mercury auth', ids.flatMap(id => (normalizeTerminalAuthFamily(id) === undefined ? [] : [id]))],
  ]
  const named = tables.flatMap(([table, words]) => ids.filter(id => words.some(word => word === id || word === `${id}/`)).map(id => `${table} names ${id}`))
  check(`shared provider tables that name a sign-in's id: ${named.length}`, named.length === 0, `${named.join('; ')}: a sign-in is its folder and one line of ${AT}/all.ts; take its name out of the table`)
  const bare = loginFamilyRows({ engineLegs: true }).map((row: { value: string }) => row.value).filter((value: string) => ids.includes(value))
  check('no row of /logins names a sign-in but through the slot\'s own rows', bare.length === 0, bare.join(', '))
}

clearTimeout(overdue)
rmSync(walkerHome, { recursive: true, force: true })
globalThis.fetch = fetchBefore
engine.close()
standIns.close()
console.log(`\n${failures === 0 ? `SIGN-INS GREEN — ${listed.length} sign-in${listed.length === 1 ? '' : 's'}: one folder each, one line each in all.ts, each walked against its loopback stand-in through the sign-in, the store, the list, a turn, a refused token, the renewal where it has one, a redirect and the clear; none run live (${passes} checks)` : `SIGN-INS RED — ${failures} failing of ${passes + failures}`}`)
process.exit(failures === 0 ? 0 : 1)
