import { declaredRouteOf } from '../../roads/routeLaw.js'
import { computedDefault } from '../../catalogue/computedDefault.js'
import { getUserSpecifiedModelSetting } from '../../catalogue/engineModel.js'

export function sessionAccountFamily(mainModel: string): string | null {
  const route = declaredRouteOf(mainModel)
  const setting = getUserSpecifiedModelSetting()
  if (setting !== null) return route
  const decision = computedDefault()
  if (decision.provider !== null) return decision.provider
  return decision.considered[0]?.family ?? null
}
