import { writeSync } from 'node:fs'
import { createInterface, type Interface } from 'node:readline'
import { ADD_ENDPOINT_ROW_VALUE, loginFamilyRows, loginFamilySectionOf, keyPageLine, type KeyFamilyValue } from '../../models/sign-in/flow-cards/loginFamilyRows.js'
import { deriveFamilySlotGroups, executeSlotRemoval, signOutAccountFileNoSlotReads, type AccountSlot } from '../../models/roads/accountSlots.js'
import { readCatalogueIfPending } from '../../models/roads/catalogueOnDemand.js'
import { recordSignOutAndAnnounce } from '../../models/sign-in/account-ledger/signInLedger.js'
import { endpointSignOutName } from '../../models/sign-in/credentials/credentialEnvSpellings.js'
import { configuredCompatEndpoints } from '../../models/roads/openaicompat/compatAccounts.js'
import { storeCompatApiKeyLogin } from '../../models/roads/openaicompat/compatLogin.js'
import { keyHostById, keyHosts } from '../../models/hosts/keyHost.js'
import { providerDisplayName, PROVIDER_ID_SPACES } from '../../models/roads/routeLaw.js'
import { storeCerebrasApiKeyLogin } from '../../models/roads/cerebras/cerebrasLogin.js'
import { storeDevinApiKeyLogin } from '../../models/roads/devin/devinLogin.js'
import { storeBedrockApiKeyLogin } from '../../models/roads/bedrock/bedrockLogin.js'
import { storeCohereApiKeyLogin } from '../../models/roads/cohere/cohereLogin.js'
import { storeFireworksApiKeyLogin } from '../../models/roads/fireworks/fireworksLogin.js'
import { storeGroqApiKeyLogin } from '../../models/roads/groq/groqLogin.js'
import { storeMeliousApiKeyLogin } from '../../models/roads/melious/meliousLogin.js'
import { storeOrcarouterApiKeyLogin, runOrcarouterDeviceLogin } from '../../models/roads/orcarouter/orcarouterLogin.js'
import { storeDeepseekApiKeyLogin } from '../../models/roads/deepseek/deepseekLogin.js'
import { storeGeminiApiKeyLogin } from '../../models/roads/gemini/geminiLogin.js'
import { runHuggingfaceDeviceLogin, storeHuggingfaceTokenLogin } from '../../models/roads/huggingface/huggingfaceLogin.js'
import { runMetaDeviceLogin, storeMetaApiKeyLogin } from '../../models/roads/meta/metaLogin.js'
import { storeMinimaxApiKeyLogin } from '../../models/roads/minimax/minimaxLogin.js'
import { storeMistralApiKeyLogin } from '../../models/roads/mistral/mistralLogin.js'
import { runKimiDeviceLogin, storeMoonshotApiKeyLogin } from '../../models/roads/moonshot/moonshotLogin.js'
import { runNousDeviceLogin, storeNousApiKeyLogin } from '../../models/roads/nous/nousLogin.js'
import { runOpenaiDeviceLogin, storeOpenaiApiKeyLogin } from '../../models/roads/openai/openaiLogin.js'
import { storeOpenrouterApiKeyLogin } from '../../models/roads/openrouter/openrouterLogin.js'
import { storeQwenApiKeyLogin } from '../../models/roads/qwen/qwenLogin.js'
import { storeTogetherApiKeyLogin } from '../../models/roads/together/togetherLogin.js'
import { runXaiDeviceLogin, storeXaiApiKeyLogin } from '../../models/roads/xai/xaiLogin.js'
import { storeZaiApiKeyLogin } from '../../models/roads/zai/zaiLogin.js'
import { storeZenApiKeyLogin } from '../../models/roads/zen/zenLogin.js'
import { readSignInRefusal, signInRefusalWords } from '../../models/roads/signInRefusal.js'
import { saveApiKey } from '../../models/sign-in/credentials/auth.js'
import { jsonStringify } from '../../platform/logs/slowOperations.js'
import { authLogin, authLogout, authStatus } from './auth.js'
import { signInAuthLogin } from './signInAuth.js'
import { offeredSignIn, signInRows, signInRowsInto } from '../../models/sign-in/slot/rows.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { isOneOf } from '../../platform/primitives/isOneOf.js'

export const TERMINAL_AUTH_FAMILIES = [
  'anthropic',
  ...PROVIDER_ID_SPACES.map(space => space.route).filter(route => route !== 'local' && route !== 'openai-compat'),
] as const

export function validTerminalAuthFamilies(): string[] {
  const namedCompat = configuredCompatEndpoints().filter(endpoint => endpoint.named).map(endpoint => `compat/${endpoint.name}`)
  return [...new Set([...TERMINAL_AUTH_FAMILIES, 'openai-compat', 'compat', ...namedCompat, ...keyHosts().map(host => `compat/${host.id}`), ...signInRows().map(row => row.value), ...signInRowsInto().map(row => row.value)])]
}

export function normalizeTerminalAuthFamily(raw: string): string | undefined {
  const lowered = raw.trim().toLowerCase()
  if (!lowered) return undefined
  if (lowered === 'claude' || lowered === 'claudeai' || lowered === 'console') return 'anthropic'
  if (lowered === 'kimi') return 'moonshot'
  if (lowered === 'glm') return 'zai'
  if (lowered === 'grok') return 'xai'
  if (lowered === 'muse') return 'meta'
  if (lowered === 'compat') return 'openai-compat'
  if (lowered.startsWith('compat/')) {
    const name = lowered.slice('compat/'.length)
    if (name === 'default') return 'openai-compat'
    return keyHostById(name) !== undefined || configuredCompatEndpoints().some(endpoint => endpoint.name === name) || offeredSignIn(lowered) !== undefined ? `compat/${name}` : undefined
  }
  if (isOneOf(TERMINAL_AUTH_FAMILIES, lowered) || lowered === 'openai-compat') return lowered
  return offeredSignIn(lowered)?.into?.family
}

export function unknownAuthFamilyMessage(raw: string): string {
  return `Unknown provider family '${raw.trim()}'. Known families: ${validTerminalAuthFamilies().join(', ')}.`
}

export async function promptSecretWithoutEcho(promptText: string, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stderr): Promise<string> {
  if (!(input as { isTTY?: boolean }).isTTY) {
    const chunks: Buffer[] = []
    for await (const chunk of input) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array))
    }
    return Buffer.concat(chunks).toString('utf8').split(/\r?\n/)[0]?.trim() ?? ''
  }
  output.write(promptText)
  return new Promise<string>(resolve => {
    const rl = createInterface({ input, output, terminal: true })
    ;(rl as Interface & { _writeToOutput?: (s: string) => void })._writeToOutput = (str: string) => {
      if (str.includes('\n') || str.includes('\r')) output.write('\n')
    }
    rl.question('', answer => {
      rl.close()
      resolve(answer.trim())
    })
  })
}

export interface ProviderAuthIo {
  key?: string
  mode?: 'key' | 'device' | 'oauth' | 'coding'
  region?: 'global' | 'mainland-cn'
  promptKey?: (promptText: string) => Promise<string>
  writeOut?: (text: string) => void
  writeErr?: (text: string) => void
  exit?: (code: number) => void
}

function defaultWriteOut(text: string): void {
  try { writeSync(1, text) } catch (error) { passedOver(error) }
}

function defaultWriteErr(text: string): void {
  try { writeSync(2, text) } catch (error) { passedOver(error) }
}

export async function providerAuthLogin(
  familyRaw?: string,
  opts: { email?: string; sso?: boolean; console?: boolean; key?: string; device?: boolean; coding?: boolean; region?: 'global' | 'mainland-cn' } = {},
  io: ProviderAuthIo = {},
): Promise<{ ok: boolean; code: number; receipt: string }> {
  const out = io.writeOut ?? defaultWriteOut
  const err = io.writeErr ?? defaultWriteErr
  const finish = (ok: boolean, receipt: string, code = ok ? 0 : 1): { ok: boolean; code: number; receipt: string } => {
    if (ok) out(`${receipt}\n`)
    else err(`${receipt}\n`)
    io.exit?.(code)
    return { ok, code, receipt }
  }

  if (!familyRaw || familyRaw.trim() === '') {
    await authLogin(opts)
    return { ok: true, code: 0, receipt: 'Signed in' }
  }

  const signIn = offeredSignIn(familyRaw.trim().toLowerCase())
  if (signIn !== undefined) {
    const outcome = await signInAuthLogin(signIn, out)
    if (outcome.ok && signIn.wire !== undefined) await readCatalogueIfPending('openai-compat', { force: true })
    return finish(outcome.ok, outcome.receipt)
  }

  const normalized = normalizeTerminalAuthFamily(familyRaw)
  if (!normalized) {
    return finish(false, unknownAuthFamilyMessage(familyRaw), 1)
  }

  if (normalized === 'anthropic') {
    const providedKey = io.key ?? opts.key
    if (providedKey !== undefined) {
      await saveApiKey(providedKey.trim())
      return finish(true, 'Anthropic API key stored.')
    }
    await authLogin(opts)
    return { ok: true, code: 0, receipt: 'Signed in' }
  }

  const mode = io.mode ?? (opts.device ? 'device' : opts.coding ? 'coding' : undefined)
  if (mode === 'device') {
    if (normalized === 'openai') {
      const outcome = await runOpenaiDeviceLogin(words => out(`${words}\n`))
      return finish(outcome.ok, outcome.receipt)
    }
    if (normalized === 'huggingface') {
      const outcome = await runHuggingfaceDeviceLogin({
        onEvent: ev => {
          if (ev.phase === 'waiting' && ev.polls === 0) out(`Visit ${ev.start.verificationUri} and enter code ${ev.start.userCode}\n`)
        },
      })
      if (outcome.ok) await readCatalogueIfPending('huggingface', { force: true })
      return finish(outcome.ok, outcome.receipt)
    }
    if (normalized === 'moonshot') {
      const outcome = await runKimiDeviceLogin({
        region: io.region ?? opts.region ?? 'global',
        onEvent: ev => {
          if (ev.phase === 'waiting' && ev.polls === 0) out(`Visit ${ev.start.verificationUri} and enter code ${ev.start.userCode}\n`)
        },
      })
      if (outcome.ok) await readCatalogueIfPending('moonshot', { force: true })
      return finish(outcome.ok, outcome.receipt)
    }
    if (normalized === 'xai') {
      const outcome = await runXaiDeviceLogin({
        onEvent: ev => {
          if (ev.phase === 'waiting' && ev.polls === 0) out(`Visit ${ev.start.verificationUri} and enter code ${ev.start.userCode}\n`)
        },
      })
      if (outcome.ok) await readCatalogueIfPending('xai', { force: true })
      return finish(outcome.ok, outcome.receipt)
    }
    if (normalized === 'meta') {
      const outcome = await runMetaDeviceLogin({
        onEvent: ev => {
          if (ev.phase === 'waiting' && ev.polls === 0) out(`Visit ${ev.start.verificationUri} and enter code ${ev.start.userCode}\n`)
        },
      })
      if (outcome.ok) await readCatalogueIfPending('meta', { force: true })
      return finish(outcome.ok, outcome.receipt)
    }
    if (normalized === 'nous') {
      const outcome = await runNousDeviceLogin({
        onEvent: ev => {
          if (ev.phase === 'waiting' && ev.polls === 0) out(`Visit ${ev.start.verificationUri} and enter code ${ev.start.userCode}\n`)
        },
      })
      if (outcome.ok) await readCatalogueIfPending('nous', { force: true })
      return finish(outcome.ok, outcome.receipt)
    }
    if (normalized === 'orcarouter') {
      const outcome = await runOrcarouterDeviceLogin({
        onEvent: ev => {
          if (ev.phase === 'waiting' && ev.polls === 0) out(`Visit ${ev.start.verificationUri} and enter code ${ev.start.userCode}\n`)
        },
      })
      if (outcome.ok) await readCatalogueIfPending('orcarouter', { force: true })
      return finish(outcome.ok, outcome.receipt)
    }
  }

  const promptFn = io.promptKey ?? (text => promptSecretWithoutEcho(text))
  const keyHost = normalized.startsWith('compat/') && !configuredCompatEndpoints().some(endpoint => !endpoint.builtIn && `compat/${endpoint.name}` === normalized) ? keyHostById(normalized.slice('compat/'.length)) : undefined
  const label = keyHost !== undefined
    ? keyHost.label
    : normalized.startsWith('compat/')
      ? normalized
      : providerDisplayName(normalized)
  const guide = keyHost !== undefined
    ? `API key: ${keyHost.keyPage} — create a key, paste it here.\n${keyHost.note ? `${keyHost.label} — ${keyHost.note}\n` : ''}`
    : normalized !== 'devin' && !normalized.startsWith('compat') && normalized !== 'openai-compat'
      ? `${keyPageLine(normalized as KeyFamilyValue)}\n`
      : ''
  const rawKey = io.key ?? opts.key ?? (await promptFn(`${guide}Enter ${label} API key: `))
  const key = rawKey.trim()
  if (!key) {
    return finish(false, `No ${label} API key entered — nothing stored.`, 1)
  }

  if (normalized === 'openai-compat' || normalized.startsWith('compat/')) {
    const endpointName = normalized === 'openai-compat' ? 'default' : normalized.slice('compat/'.length)
    const outcome = await storeCompatApiKeyLogin(endpointName, key)
    if (outcome.ok) await readCatalogueIfPending('openai-compat', { force: true })
    return finish(outcome.ok, outcome.receipt)
  }

  let outcome: { ok: boolean; receipt: string }
  switch (normalized) {
    case 'openai':
      outcome = await storeOpenaiApiKeyLogin(key)
      break
    case 'openrouter':
      outcome = await storeOpenrouterApiKeyLogin(key)
      break
    case 'gemini':
      outcome = await storeGeminiApiKeyLogin(key)
      break
    case 'huggingface':
      outcome = await storeHuggingfaceTokenLogin(key)
      break
    case 'moonshot':
      outcome = await storeMoonshotApiKeyLogin(key)
      break
    case 'zai':
      outcome = await storeZaiApiKeyLogin(key, mode === 'coding' ? 'coding' : 'general')
      break
    case 'deepseek':
      outcome = await storeDeepseekApiKeyLogin(key)
      break
    case 'xai':
      outcome = await storeXaiApiKeyLogin(key)
      break
    case 'meta':
      outcome = await storeMetaApiKeyLogin(key)
      break
    case 'mistral':
      outcome = await storeMistralApiKeyLogin(key)
      break
    case 'nous':
      outcome = await storeNousApiKeyLogin(key)
      break
    case 'zen':
      outcome = await storeZenApiKeyLogin(key)
      break
    case 'minimax':
      outcome = await storeMinimaxApiKeyLogin(key)
      break
    case 'together':
      outcome = await storeTogetherApiKeyLogin(key)
      break
    case 'cohere':
      outcome = await storeCohereApiKeyLogin(key)
      break
    case 'groq':
      outcome = await storeGroqApiKeyLogin(key)
      break
    case 'melious':
      outcome = await storeMeliousApiKeyLogin(key)
      break
    case 'orcarouter':
      outcome = await storeOrcarouterApiKeyLogin(key)
      break
    case 'cerebras':
      outcome = await storeCerebrasApiKeyLogin(key)
      break
    case 'fireworks':
      outcome = await storeFireworksApiKeyLogin(key)
      break
    case 'qwen':
      outcome = await storeQwenApiKeyLogin(key)
      break
    case 'devin':
      outcome = await storeDevinApiKeyLogin(key)
      break
    case 'bedrock':
      outcome = await storeBedrockApiKeyLogin(key)
      break
    default:
      return finish(false, unknownAuthFamilyMessage(familyRaw), 1)
  }
  if (outcome.ok) await readCatalogueIfPending(normalized, { force: true })
  return finish(outcome.ok, outcome.receipt)
}

function allAccountSlots(): AccountSlot[] {
  return deriveFamilySlotGroups().flatMap(group => group.slots)
}

function refusalFamilyOf(familyId: string, rowValue: string): string {
  return rowValue.startsWith('compat/') ? `compat-${rowValue.slice('compat/'.length)}` : familyId
}

function refusalWordsOf(family: string): string | undefined {
  const refusal = readSignInRefusal(family)
  return refusal === undefined ? undefined : signInRefusalWords(refusal, family)
}

export async function providerAuthList(opts: { json?: boolean } = {}, io: ProviderAuthIo = {}): Promise<{ code: number; rows: Array<{ id: string; name: string; label: string; signedIn: boolean; source: string; refused?: string }> }> {
  const out = io.writeOut ?? defaultWriteOut
  const slots = allAccountSlots()
  const menuRows = loginFamilyRows({ engineLegs: true }).filter(row => row.value !== ADD_ENDPOINT_ROW_VALUE)
  const listedOnceSignedIn = new Set<string>(menuRows.filter(row => loginFamilySectionOf(row) === 'host' || loginFamilySectionOf(row) === 'sign-in').map(row => row.value))
  const rows = menuRows.map(row => {
    const familyId = row.value.startsWith('compat/') ? 'openai-compat' : row.value
    const familySlots = slots.filter(slot => slot.family === familyId && (row.value.startsWith('compat/') ? slot.id.startsWith(`openai-compat:${row.value.slice('compat/'.length)}:`) : true))
    const signedIn = familySlots.some(slot => slot.signedIn)
    const active = familySlots.find(slot => slot.active && slot.signedIn) ?? familySlots.find(slot => slot.signedIn)
    const refused = signedIn ? refusalWordsOf(refusalFamilyOf(familyId, row.value)) : undefined
    return {
      id: row.value,
      name: row.label.split(' — ')[0] ?? row.value,
      label: row.label,
      signedIn,
      source: active ? `${active.kindLabel} (${active.identity})` : 'not signed in',
      ...(refused !== undefined ? { refused } : {}),
    }
  }).filter((row, index, all) => all.findIndex(other => other.id === row.id) === index && (row.signedIn || !listedOnceSignedIn.has(row.id)))

  if (opts.json) {
    out(`${jsonStringify({ families: rows }, undefined, 2)}\n`)
  } else {
    for (const row of rows) {
      out(`${row.id}: ${row.signedIn ? `signed in — ${row.refused ?? row.source}` : 'not signed in'}\n`)
    }
  }
  io.exit?.(0)
  return { code: 0, rows }
}

export async function providerAuthStatus(familyRaw?: string, opts: { json?: boolean } = {}, io: ProviderAuthIo = {}): Promise<{ code: number }> {
  const out = io.writeOut ?? defaultWriteOut
  const err = io.writeErr ?? defaultWriteErr
  if (!familyRaw || familyRaw.trim() === '') {
    await authStatus(opts)
    return { code: 0 }
  }
  const normalized = normalizeTerminalAuthFamily(familyRaw)
  if (!normalized) {
    const msg = unknownAuthFamilyMessage(familyRaw)
    err(`${msg}\n`)
    io.exit?.(1)
    return { code: 1 }
  }
  const targetFamily = normalized.startsWith('compat/') ? 'openai-compat' : normalized
  const endpointFilter = normalized.startsWith('compat/') ? normalized.slice('compat/'.length) : undefined
  const familySlots = allAccountSlots().filter(
    slot => slot.family === targetFamily && (endpointFilter === undefined || slot.id.includes(endpointFilter)),
  )
  const signedIn = familySlots.some(slot => slot.signedIn)
  const refused = signedIn ? refusalWordsOf(endpointFilter === undefined ? targetFamily : `compat-${endpointFilter}`) : undefined
  const noteOf = (slot: AccountSlot): string | undefined => slot.stateNote ?? (slot.active ? refused : undefined)
  if (opts.json) {
    out(
      `${jsonStringify(
        {
          family: normalized,
          signedIn,
          ...(refused !== undefined ? { refused } : {}),
          slots: familySlots.map(slot => ({
            id: slot.id,
            kind: slot.kind,
            kindLabel: slot.kindLabel,
            identity: slot.identity,
            active: slot.active,
            signedIn: slot.signedIn,
            ...(noteOf(slot) ? { stateNote: noteOf(slot) } : {}),
          })),
        },
        undefined,
        2,
      )}\n`,
    )
  } else if (familySlots.length === 0 || !signedIn) {
    out(`${normalized}: not signed in\n`)
  } else {
    for (const slot of familySlots.filter(s => s.signedIn)) {
      out(`${normalized}: ${slot.kindLabel} — ${slot.identity}${slot.active ? ' (active)' : ''}${noteOf(slot) ? ` · ${noteOf(slot)}` : ''}\n`)
    }
  }
  const code = signedIn && refused === undefined ? 0 : 1
  io.exit?.(code)
  return { code }
}

export async function providerAuthLogout(familyRaw?: string, io: ProviderAuthIo = {}): Promise<{ ok: boolean; code: number; receipt: string }> {
  const out = io.writeOut ?? defaultWriteOut
  const err = io.writeErr ?? defaultWriteErr
  if (!familyRaw || familyRaw.trim() === '') {
    await authLogout()
    return { ok: true, code: 0, receipt: 'Signed out' }
  }
  const normalized = normalizeTerminalAuthFamily(familyRaw)
  if (!normalized) {
    const msg = unknownAuthFamilyMessage(familyRaw)
    err(`${msg}\n`)
    io.exit?.(1)
    return { ok: false, code: 1, receipt: msg }
  }
  const targetFamily = normalized.startsWith('compat/') ? 'openai-compat' : normalized
  const endpointFilter = normalized.startsWith('compat/') ? normalized.slice('compat/'.length) : undefined
  const familySlots = allAccountSlots().filter(
    slot => slot.family === targetFamily && (endpointFilter === undefined || slot.id.includes(endpointFilter)),
  )
  const removable = familySlots.filter(slot => (slot.signedIn || slot.expired === true) && slot.removal.route !== 'env' && slot.removal.route !== 'settings' && slot.removal.route !== 'excluded')
  const fileOnly = signOutAccountFileNoSlotReads(targetFamily)
  const unread = fileOnly !== null && 'refused' in fileOnly ? fileOnly.refused : null
  if (removable.length === 0 && unread === null) {
    recordSignOutAndAnnounce(endpointFilter === undefined ? targetFamily : endpointSignOutName(endpointFilter))
    const envSlot = familySlots.find(slot => slot.removal.route === 'env')
    const note = envSlot && envSlot.removal.route === 'env'
      ? `${envSlot.removal.envVar} is set in the environment — unset it in your shell; no stored ${normalized} credential to remove.`
      : fileOnly !== null && 'keptAside' in fileOnly
        ? fileOnly.keptAside
        : `No stored ${normalized} credential to sign out.`
    out(`${note}\n`)
    io.exit?.(0)
    return { ok: true, code: 0, receipt: note }
  }
  const notes: string[] = []
  let refused = unread !== null
  for (const slot of removable) {
    const outcome = executeSlotRemoval(slot)
    if (outcome.refused !== true || !notes.includes(outcome.note)) notes.push(outcome.note)
    if (outcome.refused === true) refused = true
  }
  if (unread !== null && !notes.includes(unread)) notes.push(unread)
  const receipt = notes.join(' ')
  if (refused) {
    err(`${receipt}\n`)
    io.exit?.(1)
    return { ok: false, code: 1, receipt }
  }
  out(`${receipt}\n`)
  io.exit?.(0)
  return { ok: true, code: 0, receipt }
}
