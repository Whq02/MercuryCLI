import * as path from 'node:path'
import { blenderBridgeTokenOverride } from '../blender-protocol/bridgeGates.js'
import { BLENDER_ADDON_MODULE } from './addonHome.js'
import { ensureHexTokenFile, presentHexToken, readHexTokenFileOutcome, type HexTokenOutcome } from '../../platform/files/hexTokenFile.js'

export function blenderBridgeTokenPath(addonHome: string): string {
  return path.join(addonHome, BLENDER_ADDON_MODULE, 'token')
}

export function ensureBlenderBridgeToken(addonHome: string): string {
  return ensureHexTokenFile(blenderBridgeTokenPath(addonHome), blenderBridgeTokenOverride())
}

export function readBlenderBridgeTokenOutcome(addonHome: string): HexTokenOutcome {
  return readHexTokenFileOutcome(blenderBridgeTokenPath(addonHome), blenderBridgeTokenOverride())
}

export function readBlenderBridgeToken(addonHome: string): string | undefined {
  return presentHexToken(readBlenderBridgeTokenOutcome(addonHome))
}
