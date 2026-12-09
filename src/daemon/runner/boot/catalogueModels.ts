import { getModelOptions, isProviderActionRow } from '../../../models/catalogue/modelOptions.js'
import { parseUserSpecifiedModel } from '../../../models/catalogue/engineModel.js'
import { modelSupportsEffort, modelSupportsAdaptiveThinking } from '../../../models/facts/capabilities.js'
import { resolveEffortTruth } from '../../../models/effort/effort.js'
import type { BootMade, BootStep } from '../runnerPorts.js'

export type ModelCatalogueEntry = {
  value: string
  display_name?: string
  description?: string
  unavailable?: string
  supports_effort?: boolean
  supported_effort_levels?: string[]
  supports_adaptive_thinking?: boolean
}

function buildModelCatalogue(): ModelCatalogueEntry[] {
  const options = getModelOptions()
  return options.map(option => {
    const resolved = parseUserSpecifiedModel(option.value) ?? option.value
    const entry: ModelCatalogueEntry = {
      value: option.value,
      display_name: option.label,
      description: option.description,
      ...(option.unavailable !== undefined ? { unavailable: option.unavailable } : {}),
    }
    if (modelSupportsEffort(resolved)) {
      entry.supports_effort = true
      entry.supported_effort_levels = [...resolveEffortTruth(resolved, undefined).selectable]
    }
    if (modelSupportsAdaptiveThinking(resolved)) entry.supports_adaptive_thinking = true
    return entry
  })
}

export function runnableModels(catalogue: readonly ModelCatalogueEntry[]): Array<{ value: string; name: string }> {
  return catalogue
    .filter(entry => !entry.unavailable && !isProviderActionRow(entry.value))
    .map(entry => ({ value: entry.value, name: entry.display_name ?? entry.value }))
}

function run(): BootMade<'modelInfos'> {
  let cached: ModelCatalogueEntry[] | null = null
  return { modelInfos: () => (cached ??= buildModelCatalogue()) }
}

export const catalogueModels: BootStep<'modelInfos'> = { name: 'catalogueModels', makes: ['modelInfos'], run }
