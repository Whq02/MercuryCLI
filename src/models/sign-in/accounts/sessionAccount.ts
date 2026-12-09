import { declaredRouteOf } from '../../roads/routeLaw.js'
import {
  type ProviderFamilyPresence,
} from '../../roads/providerUsage.js'
import { computedDefault, type ComputedDefault } from '../../catalogue/computedDefault.js'
import { getUserSpecifiedModelSetting } from '../../catalogue/engineModel.js'

type PresenceWords = Pick<ProviderFamilyPresence, 'credentialed' | 'credentialLabel' | 'identity'>

export interface SessionAccountReads {
  modelSetting?: () => string | null
  decision?: () => Pick<ComputedDefault, 'source' | 'provider' | 'considered'>
  presences?: () => readonly (PresenceWords & { id: string })[]
  anthropic?: () => PresenceWords
}

export function sessionAccountFamily(mainModel: string, reads: SessionAccountReads = {}): string | null {
  const route = declaredRouteOf(mainModel)
  const setting = (reads.modelSetting ?? getUserSpecifiedModelSetting)()
  if (setting !== null) return route
  const decision = (reads.decision ?? computedDefault)()
  if (decision.provider !== null) return decision.provider
  return decision.considered[0]?.family ?? null
}
