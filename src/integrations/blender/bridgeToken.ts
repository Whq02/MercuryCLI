import * as path from 'node:path'
import { BLENDER_ADDON_MODULE } from './addonHome.js'
import { ensureHexTokenFile, presentHexToken, readHexTokenFileOutcome, type HexTokenOutcome } from '../../platform/files/hexTokenFile.js'

function blenderBridgeTokenPath(addonHome: string): string {
  return path.join(addonHome, BLENDER_ADDON_MODULE, 'token')
}

export function ensureBlenderBridgeToken(addonHome: string): string {
  return ensureHexTokenFile(blenderBridgeTokenPath(addonHome))
}

export function readBlenderBridgeTokenOutcome(addonHome: string): HexTokenOutcome {
  return readHexTokenFileOutcome(blenderBridgeTokenPath(addonHome))
}

export function readBlenderBridgeToken(addonHome: string): string | undefined {
  return presentHexToken(readBlenderBridgeTokenOutcome(addonHome))
}
