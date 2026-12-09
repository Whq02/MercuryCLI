import { getOwnerContext, withOwnerContext } from '../../engine/run-owner/ownerContext.js'
import { credentialFingerprint } from '../sign-in/account-ledger/credentialIdentity.js'
import { declaredRouteOf } from '../roads/routeLaw.js'
import { servedModelOfAssistantRow } from '../catalogue/retainedModel.js'

export type SpendCredential = 'sign-in' | `key:${string}`

type SentRow = { type?: unknown; message?: { model?: unknown }; sentOn?: SpendCredential }

const SECRET_HEADERS = ['x-api-key', 'authorization', 'x-goog-api-key', 'api-key'] as const

function identityLine(): typeof import('../roads/providerIdentityLine.js') {
  return require('../roads/providerIdentityLine.js') as typeof import('../roads/providerIdentityLine.js')
}

function credentialNow(model: string): SpendCredential | undefined {
  const route = declaredRouteOf(model)
  return route === null ? undefined : identityLine().familySpendCredential(route)
}

function sentSecrets(headers: Headers): string[] {
  const secrets = SECRET_HEADERS.map(name => headers.get(name)?.replace(/^Bearer\s+/i, '').trim()).filter((secret): secret is string => secret !== undefined && secret !== '')
  const { getApiKeyFromApiKeyHelperCached, getConfiguredApiKeyHelper } = require('../sign-in/credentials/auth.js') as typeof import('../sign-in/credentials/auth.js')
  const helperKey = getApiKeyFromApiKeyHelperCached()
  const helper = getConfiguredApiKeyHelper()
  return helperKey !== null && helper !== undefined && secrets.includes(helperKey) ? [...secrets, helper] : secrets
}

class SentCredential {
  private on: SpendCredential | undefined
  constructor(private readonly route: string | null) {
    this.on = route === null ? undefined : identityLine().familySpendCredential(route)
  }
  requestHeaders(headers: Headers): void {
    if (this.route === null) return
    const secrets = sentSecrets(headers)
    if (secrets.length === 0) return
    this.on = identityLine().credentialOfSentSecrets(this.route, secrets.map(credentialFingerprint)) ?? this.on
  }
  credentialFor(model: string): SpendCredential | undefined {
    return declaredRouteOf(model) === this.route ? this.on : credentialNow(model)
  }
}

export function costCredential(model: string): SpendCredential | undefined {
  const sent = getOwnerContext()?.sent
  return sent instanceof SentCredential ? sent.credentialFor(model) : credentialNow(model)
}

export async function* sentOnOneCredential<Row extends SentRow>(model: string, stamp: boolean, call: AsyncGenerator<Row, void>): AsyncGenerator<Row, void> {
  const sent = new SentCredential(declaredRouteOf(model))
  try {
    for (;;) {
      const step = await withOwnerContext({ sent }, () => call.next())
      if (step.done === true) return
      const served = stamp ? servedModelOfAssistantRow(step.value) : undefined
      const on = served === undefined ? undefined : sent.credentialFor(served)
      if (on !== undefined) step.value.sentOn = on
      yield step.value
    }
  } finally {
    await withOwnerContext({ sent }, () => call.return(undefined))
  }
}

export function recordedCredential(row: { sentOn?: unknown }): SpendCredential | undefined {
  const credential = row.sentOn
  return credential === 'sign-in' || (typeof credential === 'string' && credential.startsWith('key:')) ? (credential as SpendCredential) : undefined
}
