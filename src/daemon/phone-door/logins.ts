import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { recentSignIns } from '../../models/catalogue/computedDefault.js'
import { renderModelName } from '../../models/catalogue/engineModel.js'
import { isModelAllowed } from '../../models/catalogue/modelAllowlist.js'
import { providerFamilyOfSetting } from '../../models/catalogue/modelTransition.js'
import { PROVIDER_ID_SPACES } from '../../models/roads/idSpaces.js'
import { buildProviderSnapshot } from '../../models/roads/modelRegistry.js'
import { providerIdentityLine } from '../../models/roads/providerIdentityLine.js'
import { resolveOpenrouterAccount } from '../../models/roads/openrouter/openrouterAccounts.js'
import { getCachedOpenrouterCatalogue } from '../../models/roads/openrouter/openrouterCatalogue.js'
import { providerDisplayName } from '../../models/roads/routeLaw.js'
import { readModelListFacts } from '../../models/roads/typedModelIds.js'
import { isClaudeAISubscriber } from '../../models/sign-in/credentials/auth.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { publishInDaemonHome } from '../control/daemonHome.js'
import { refreshSignInReads } from '../session-seat/signInView.js'
import { accountsOfThisHome, keepAccountsOfThisHome, type KeptAccounts, sendingAccountOf } from './accounts.ts'
import type { ServedProfile } from './seam.ts'
import { billingOf, factsOfThisHome, readingsOfThisHome, sourceOf } from './usage.ts'
import { type Chat, directory, type Login, type LoginId, type Offered } from './wire/directory.ts'

type Known = { readonly id: string; readonly name?: string }

export const LOGINS_KEPT = 'phone-logins.json'

function settingOf(family: string, id: string): string | null {
  if (providerFamilyOfSetting(id) === family) return id
  const prefix = PROVIDER_ID_SPACES.find(space => space.route === family)?.qualifiedPrefix
  return prefix !== undefined && providerFamilyOfSetting(prefix + id) === family ? prefix + id : null
}

function listsRead(): Map<string, readonly Known[]> {
  const read = new Map<string, readonly Known[]>(readModelListFacts().map(fact => [fact.family, (fact.list.kind === 'list' ? fact.list.ids : fact.typed).map(id => ({ id }))]))
  const openrouter = resolveOpenrouterAccount()
  const listed = openrouter ? getCachedOpenrouterCatalogue(openrouter.keySource) : null
  if (listed !== null) read.set('openrouter', listed.models.map(model => ({ id: model.id })))
  return read
}

const LOCAL_ENGINES = 'local'
const ofLocalEngines = (family: string): boolean => family === LOCAL_ENGINES

export function withLocalModelsInUse(logins: readonly Login[], chats: readonly Pick<Chat, 'model' | 'login' | 'next'>[], allowed: (model: string) => boolean = isModelAllowed): readonly Login[] {
  const known = logins.find(login => ofLocalEngines(login.id))
  if (known !== undefined && known.models.length > 0) return logins
  const inUse = chats.flatMap(chat => [chat, ...(chat.next === null ? [] : [chat.next])]).filter(on => ofLocalEngines(on.login) && allowed(on.model))
  const models = [...new Set(inUse.map(on => on.model))].map((model): Offered => ({ id: model, name: renderModelName(model) }))
  if (models.length === 0) return logins
  const local: Login = { id: LOCAL_ENGINES as LoginId, provider: providerDisplayName(LOCAL_ENGINES), by: 'api_key', local: true, windows: [], ...known, models }
  return known === undefined ? [...logins, local] : logins.map(login => (login === known ? local : login))
}

export function loginsOf(profile: Pick<ServedProfile, 'own' | 'daemonDir'>): readonly Login[] {
  return profile.own ? offeredByThisHome(profile.daemonDir).logins : loginsKeptIn(profile.daemonDir)
}

function keptText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (!isENOENT(error)) passedOver(error)
    return null
  }
}

export function keepLoginsOfThisHome(daemonDir: string): void {
  const path = join(daemonDir, LOGINS_KEPT)
  const offered = offeredByThisHome(daemonDir)
  const text = `${JSON.stringify(offered.logins)}\n`
  keepAccountsOfThisHome(daemonDir, offered.accounts)
  if (keptText(path) !== text) publishInDaemonHome('the logins kept for the phone', path, text, { dir: daemonDir })
}

function loginsKeptIn(daemonDir: string): readonly Login[] {
  const path = join(daemonDir, LOGINS_KEPT)
  const text = keptText(path)
  if (text === null) return []
  try {
    const read = directory({ rev: 0, profiles: [{ id: 'kept', name: 'kept', logins: JSON.parse(text), folders: [] }] }, path)
    return read.ok ? (read.value.profiles[0]?.logins ?? []) : []
  } catch (error) {
    passedOver(error)
    return []
  }
}

function offeredByThisHome(daemonDir: string): { readonly logins: Login[]; readonly accounts: KeptAccounts } {
  refreshSignInReads()
  const read = listsRead()
  const described = new Map(buildProviderSnapshot().providers.map(provider => [provider.id as string, provider.description] as const))
  const knownOf = (family: string): readonly Known[] => read.get(family) ?? (described.get(family)?.catalogue ?? []).map(entry => ({ id: entry.id, name: entry.displayLabel }))
  const bySignIn = (family: string): boolean => (family === 'anthropic' ? isClaudeAISubscriber() : ['chatgpt-login', 'provider-oauth'].includes(described.get(family)?.account.kind ?? ''))
  const signIns = recentSignIns()
  const accounts = accountsOfThisHome(daemonDir, signIns.map(signIn => signIn.family))
  const facts = factsOfThisHome(daemonDir)
  const now = Date.now()
  const logins = signIns.map((signIn): Login => {
    const family = signIn.family
    const by = bySignIn(family) ? 'oauth' : 'api_key'
    const identity = providerIdentityLine(family)
    const account = sendingAccountOf(accounts, family)
    const source = sourceOf(family)
    const read = readingsOfThisHome({ family, by, source, accounts, account, since: by === 'oauth' ? accounts[family]?.['sign-in']?.since : undefined }, facts, now)
    const billing = source === null ? undefined : billingOf(source, read.meters.some(meter => meter.value.kind === 'percent'))
    return {
      id: family as LoginId,
      provider: providerDisplayName(family),
      by,
      ...(identity.kind === 'account' ? { account: identity.text } : {}),
      ...(account === undefined ? {} : { account_id: account }),
      ...(billing === undefined ? {} : { billing }),
      ...(ofLocalEngines(family) ? { local: true } : {}),
      ...(read.limited_until === undefined ? {} : { limited_until: read.limited_until }),
      ...(read.meters.length > 0 ? { meters: read.meters } : {}),
      windows: [],
      models: knownOf(family).flatMap(({ id, name }): Offered[] => {
        const setting = settingOf(family, id)
        return setting !== null && isModelAllowed(setting) ? [{ id: setting, name: name ?? renderModelName(setting) }] : []
      }),
    }
  })
  return { logins, accounts }
}
