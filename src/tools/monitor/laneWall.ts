import type { WatchWall } from './watchMailbox.js'
import { activeLaneWindow, isLaneWindowFamily } from '../../models/roads/laneWindowFact.js'

export function sessionLaneWall(nowMs: number = Date.now()): WatchWall {
  try {
    const { getEngineModel } = require('../../models/catalogue/engineModel.js') as typeof import('../../models/catalogue/engineModel.js')
    const { declaredRouteOf } = require('../../models/roads/routeLaw.js') as typeof import('../../models/roads/routeLaw.js')
    const route = declaredRouteOf(getEngineModel())
    if (route === null) return { closed: false }
    const { resolveProviderUsability } =
      require('../../models/roads/providerUsability.js') as typeof import('../../models/roads/providerUsability.js')
    const lane = resolveProviderUsability()[route]
    if (lane === undefined || lane.limit !== 'rejected') return { closed: false }
    if (route === 'anthropic') {
      const { anthropicLimitVerdict } = require('../../models/roads/anthropic/anthropicLimits.js') as typeof import('../../models/roads/anthropic/anthropicLimits.js')
      const verdict = anthropicLimitVerdict(nowMs)
      return verdict.lapsesAtMs === undefined ? { closed: true } : { closed: true, reopensAtMs: verdict.lapsesAtMs }
    }
    if (route === 'openai') {
      const { activeOpenaiWindow } =
        require('../../models/roads/openai/openaiWindowFact.js') as typeof import('../../models/roads/openai/openaiWindowFact.js')
      const window = activeOpenaiWindow()
      return window.state === 'limited' ? { closed: true, reopensAtMs: window.resetsAtMs } : { closed: true }
    }
    if (isLaneWindowFamily(route)) {
      const window = activeLaneWindow(route)
      return window.state === 'limited' ? { closed: true, reopensAtMs: window.resetsAtMs } : { closed: true }
    }
    return { closed: true }
  } catch {
    return { closed: false }
  }
}
