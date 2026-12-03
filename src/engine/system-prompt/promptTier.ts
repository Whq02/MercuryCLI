import { flagEnabled } from '../../platform/substrate/flagRegistry.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { ALL_MODEL_CONFIGS, parseFirstPartyGeneration, type ModelConfig } from '../../models/facts/builtInModelTable.js'
import { resolveOverriddenModel } from '../../models/facts/pinnedModelIds.js'
import { gptDisplayPin, parseGptModelId } from '../../models/facts/pins/gptPins.js'
import { geminiRequestPin } from '../../models/facts/pins/geminiPins.js'
import { onLocalPromptRoute } from '../../models/roads/localPromptProfile.js'
import { MERCURY_CONSTITUTION, MERCURY_SHORT_MAIN } from './mercuryContract.js'

export type PromptTier = 'stock' | 'short'

const SHORT_FROM = '2026-09-02'

interface ClassRow {
  modelClass: string
  listed: boolean
  released?: string
}

function aliasTarget(model: string): string {
  try {
    const { parseUserSpecifiedModel } = require('../../models/catalogue/engineModel.js') as typeof import('../../models/catalogue/engineModel.js')
    return parseUserSpecifiedModel(model)
  } catch (error) {
    passedOver(error)
    return model
  }
}

function makerShapeOf(model: string): string {
  const bare = (id: string): string => id.trim().replace(/\[[^\]]*\]/g, '')
  const pinned = resolveOverriddenModel(bare(model))
  const resolved = (pinned !== bare(model) ? pinned : resolveOverriddenModel(bare(aliasTarget(model.trim())))).toLowerCase()
  return resolved.slice(resolved.lastIndexOf('/') + 1).replace(/:[^:]*$/, '')
}

function anthropicRow(shape: string): ClassRow | null {
  const generation = parseFirstPartyGeneration(shape)
  const modelClass = generation?.spelled.split('-')[1]
  if (generation === null || modelClass === undefined || !shape.includes(`claude-${modelClass}-`)) return null
  const row = (Object.values(ALL_MODEL_CONFIGS) as ModelConfig[]).find(config => parseFirstPartyGeneration(config.firstParty)?.spelled === generation.spelled)
  return { modelClass, listed: row !== undefined, released: row?.released }
}

function gptRow(shape: string): ClassRow | null {
  const identity = parseGptModelId(shape)
  const modelClass = identity?.variant.split('-')[0]
  if (identity === undefined || modelClass === undefined || modelClass === '') return null
  const pin = gptDisplayPin(shape) ?? gptDisplayPin(`gpt-${identity.major}${identity.minor > 0 ? `.${identity.minor}` : ''}-${modelClass}`)
  return { modelClass, listed: pin !== undefined, released: pin?.released }
}

function geminiRow(shape: string): ClassRow | null {
  const modelClass = /^gemini-\d+(?:\.\d+)?-([a-z]+)/.exec(shape)?.[1]
  if (modelClass === undefined) return null
  const pin = geminiRequestPin(shape)
  return { modelClass, listed: pin !== undefined, released: pin?.released }
}

export function promptTierOf(model: string | undefined): PromptTier {
  if (model === undefined || model.trim() === '' || onLocalPromptRoute(model)) return 'stock'
  if (flagEnabled('MERCURY_LIGHT_PROMPT')) return 'short'
  const shape = makerShapeOf(model)
  const row = anthropicRow(shape) ?? gptRow(shape) ?? geminiRow(shape)
  if (row === null || !['opus', 'fable', 'mythos', 'astra', 'carbon'].includes(row.modelClass)) return 'stock'
  if (!row.listed) return 'short'
  return row.released !== undefined && row.released >= SHORT_FROM ? 'short' : 'stock'
}

export function mainSeatLaw(model: string | undefined, stockLaw: string = MERCURY_CONSTITUTION): string {
  return promptTierOf(model) === 'short' ? MERCURY_SHORT_MAIN : stockLaw
}
