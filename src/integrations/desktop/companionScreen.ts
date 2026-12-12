import { nativeBuildCommandFor, nativeCheckoutRoot } from '../../platform/native/pack.js'
import type { CompanionScreen } from './companionHost.js'
import { resolveDesktopDriver } from './resolveDriver.js'

export type CompanionScreenAnswer = { ok: true; screen: CompanionScreen } | { ok: false; why: string }

function newerPack(): string {
  return nativeCheckoutRoot() !== null ? `Rebuild it with ${nativeBuildCommandFor('desktop')}, then bun run build.ts.` : 'mercury update to a release whose desktop pack draws it.'
}

export function companionScreen(): CompanionScreenAnswer {
  const resolution = resolveDesktopDriver()
  if (resolution.state !== 'ok') return { ok: false, why: `This install cannot show the bar: ${resolution.note}.` }
  const launch = resolution.driver.companion?.() ?? null
  if (launch === null) return { ok: false, why: `This install cannot show the bar yet: its desktop pack is older than the bar. ${newerPack()}` }
  return { ok: true, screen: { driver: resolution.driver, launch } }
}
