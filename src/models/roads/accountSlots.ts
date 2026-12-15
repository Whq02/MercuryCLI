import {
  buildProviderSnapshot,
  type ProviderSnapshot,
} from './modelRegistry.js'
import {
  providerFamilyPresences,
} from './providerUsage.js'
import type { FamilySlotGroup } from './account-slots/shapes.js'
export type { AccountSlot, FamilySlotGroup, AccountSlotReads } from './account-slots/shapes.js'
export { familyDisplayName, familySigninCeiling, type SlotIdentities, slotSigninState, scopeSlotTail, familyRouteWords, familyAbsentWords, familySigninSummary } from './account-slots/signin.js'
export { mainLoopIdentity } from './account-slots/mainLoopIdentity.js'
import { mistralSlots, nousSlots, zenSlots, minimaxSlots, togetherSlots, cohereSlots, groqSlots, meliousSlots, orcarouterSlots, cerebrasSlots, fireworksSlots, bedrockSlots, qwenSlots, deepseekSlots } from './account-slots/keyLane.js'
import { anthropicSlots } from './account-slots/anthropic.js'
import { openaiSlots } from './account-slots/openai.js'
import { zaiSlots } from './account-slots/zai.js'
import { openrouterSlots } from './account-slots/openrouter.js'
import { devinSlots } from './account-slots/devin.js'
export { openrouterSlots } from './account-slots/openrouter.js'
import { geminiSlots } from './account-slots/gemini.js'
import { moonshotSlots } from './account-slots/moonshot.js'
import { metaSlots } from './account-slots/meta.js'
import { xaiSlots } from './account-slots/xai.js'
import { compatSlots } from './account-slots/compat.js'
import { huggingfaceSlots } from './account-slots/huggingface.js'
import { localSlots } from './account-slots/local.js'
import { genericSlots } from './account-slots/generic.js'
export { credentialStoreLeftWords, executeSlotRemoval, familiesRefusedIn, signOutAccountFileNoSlotReads, signOutEveryEngineCredential } from './account-slots/removal.js'

export function deriveFamilySlotGroups(
  providers: ProviderSnapshot['providers'] = buildProviderSnapshot().providers,
): FamilySlotGroup[] {
  return providerFamilyPresences(providers).map(family => ({ family, slots: slotsOfFamily(family, providers) }))
}

export function deriveOneFamilySlotGroup(familyId: string): FamilySlotGroup | undefined {
  const providers = buildProviderSnapshot().providers
  const family = providerFamilyPresences(providers).find(candidate => candidate.id === familyId)
  return family === undefined ? undefined : { family, slots: slotsOfFamily(family, providers) }
}

function slotsOfFamily(family: FamilySlotGroup['family'], providers: ProviderSnapshot['providers']): FamilySlotGroup['slots'] {
  return (
        family.id === 'anthropic'
          ? anthropicSlots({})
          : family.id === 'openai'
            ? openaiSlots({})
            : family.id === 'zai'
              ? zaiSlots({})
              : family.id === 'openrouter'
                ? openrouterSlots({})
                : family.id === 'gemini'
                  ? geminiSlots({})
                  : family.id === 'moonshot'
                    ? moonshotSlots({})
                    : family.id === 'deepseek'
                      ? deepseekSlots({})
                      : family.id === 'xai'
                        ? xaiSlots({})
                        : family.id === 'meta'
                          ? metaSlots({})
                          : family.id === 'zen'
                            ? zenSlots({})
                          : family.id === 'minimax'
                            ? minimaxSlots({})
                          : family.id === 'together'
                            ? togetherSlots({})
                          : family.id === 'cohere'
                            ? cohereSlots({})
                          : family.id === 'groq'
                            ? groqSlots({})
                          : family.id === 'melious'
                            ? meliousSlots({})
                          : family.id === 'orcarouter'
                            ? orcarouterSlots({})
                          : family.id === 'cerebras'
                            ? cerebrasSlots({})
                          : family.id === 'fireworks'
                            ? fireworksSlots({})
                          : family.id === 'qwen'
                            ? qwenSlots({})
                          : family.id === 'devin'
                            ? devinSlots({})
                          : family.id === 'bedrock'
                            ? bedrockSlots({})
                          : family.id === 'openai-compat'
                            ? compatSlots({})
                            : family.id === 'huggingface'
                              ? huggingfaceSlots({})
                              : family.id === 'local'
                                ? localSlots({})
                                : family.id === 'mistral'
                                  ? mistralSlots({})
                                  : family.id === 'nous'
                                    ? nousSlots({})
                                    : genericSlots(
                                    family,
                                    providers.find(provider => provider.id === family.id),
                                  )
  )
}

