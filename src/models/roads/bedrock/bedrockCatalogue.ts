import { BEDROCK_DISPLAY_PINS, BEDROCK_OBSERVED_AT, bedrockQualifiedId } from '../../facts/pins/bedrockPins.js'

interface BedrockCatalogueRow {
  id: string
  displayName: string
  observedAt: string
  contextWindow: number
  listedLive: boolean
}

export const BEDROCK_LIST_WORDS = `pinned list — bedrock-runtime has no model list call; the rows are Amazon's model card as read on ${BEDROCK_OBSERVED_AT}`

export function bedrockCatalogueRows(): { rows: BedrockCatalogueRow[]; source: { kind: 'pins' } } {
  return { rows: BEDROCK_DISPLAY_PINS.map(pin => ({ id: bedrockQualifiedId(pin.id), displayName: pin.displayName, observedAt: BEDROCK_OBSERVED_AT, contextWindow: pin.contextWindow, listedLive: false })), source: { kind: 'pins' } }
}
