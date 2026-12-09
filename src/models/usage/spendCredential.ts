import { declaredRouteOf } from '../roads/routeLaw.js'
import { servedModelOfAssistantRow } from '../catalogue/retainedModel.js'

export type SpendCredential = 'sign-in' | `key:${string}`

export function sentCredential(model: string): SpendCredential | undefined {
  const route = declaredRouteOf(model)
  if (route === null) return undefined
  const { familySpendCredential } = require('../roads/providerIdentityLine.js') as typeof import('../roads/providerIdentityLine.js')
  return familySpendCredential(route)
}

export function stampSentCredential<Row extends { type?: unknown; message?: { model?: unknown }; sentOn?: SpendCredential }>(row: Row): Row {
  const model = servedModelOfAssistantRow(row)
  const credential = model === undefined ? undefined : sentCredential(model)
  if (credential !== undefined) row.sentOn = credential
  return row
}

export function recordedCredential(row: { sentOn?: unknown }): SpendCredential | undefined {
  const credential = row.sentOn
  return credential === 'sign-in' || (typeof credential === 'string' && credential.startsWith('key:')) ? (credential as SpendCredential) : undefined
}
