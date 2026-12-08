import * as path from 'node:path'
import { unityBridgeTokenOverride } from '../unity-protocol/bridgeGates.js'
import { ensureHexTokenFile, presentHexToken, readHexTokenFileOutcome, type HexTokenOutcome } from '../../platform/files/hexTokenFile.js'

export function unityBridgeTokenPath(projectRoot: string): string {
  return path.join(projectRoot, 'Library', 'mercury-unity-bridge-token')
}

export function ensureUnityBridgeToken(projectRoot: string): string {
  return ensureHexTokenFile(unityBridgeTokenPath(projectRoot), unityBridgeTokenOverride())
}

export function readUnityBridgeTokenOutcome(projectRoot: string): HexTokenOutcome {
  return readHexTokenFileOutcome(unityBridgeTokenPath(projectRoot), unityBridgeTokenOverride())
}

export function readUnityBridgeToken(projectRoot: string): string | undefined {
  return presentHexToken(readUnityBridgeTokenOutcome(projectRoot))
}
