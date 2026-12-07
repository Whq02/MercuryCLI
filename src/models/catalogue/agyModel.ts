import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { agyCandidates } from '../../integrations/antigravity/agyBinary.js'
import type { AgyChoice } from '../../integrations/antigravity/agyClient.js'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { isRecord } from '../../platform/primitives/isRecord.js'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'
import type { ModelOption } from './modelOptions.js'

export const AGY_MODEL = 'agy'
export const AGY_MODEL_GROUP = "Google's agy"

export interface AgyOffer {
  version: string
  models: AgyChoice[]
}

export function isAgyModel(model: string): boolean {
  return model === AGY_MODEL || model.startsWith(`${AGY_MODEL}/`)
}

export function agyModelValueOf(model: string): string | undefined {
  return model.startsWith(`${AGY_MODEL}/`) ? model.slice(AGY_MODEL.length + 1) : undefined
}

function offerPath(): string {
  return join(getMercuryHome(), 'antigravity', 'offer.json')
}

export function writeAgyOffer(offer: AgyOffer): void {
  publishAtomicSync(offerPath(), JSON.stringify(offer), { mode: 0o600 })
}

export function readAgyOffer(): AgyOffer | null {
  const path = offerPath()
  if (!existsSync(path)) return null
  try {
    const record: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!isRecord(record) || typeof record.version !== 'string' || !Array.isArray(record.models)) return null
    const models = record.models.filter((model): model is AgyChoice => isRecord(model) && typeof model.value === 'string' && typeof model.name === 'string')
    return { version: record.version, models }
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function getAgyModelOptions(): ModelOption[] {
  if (!agyCandidates().some(path => existsSync(path))) return []
  const offer = readAgyOffer()
  const offered = offer === null ? [] : offer.models.map(model => ({ value: `${AGY_MODEL}/${model.value}`, label: `Google's agy · ${model.name}`, description: `offered by agy ${offer.version}`, group: AGY_MODEL_GROUP }))
  return [{ value: AGY_MODEL, label: "Google's agy", description: 'agy runs the session with the model it picks, on your Google plan', group: AGY_MODEL_GROUP }, ...offered]
}
