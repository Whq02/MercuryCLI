import * as path from 'node:path'
import { ensureHexTokenFile, presentHexToken, readHexTokenFileOutcome, type HexTokenOutcome } from '../../platform/files/hexTokenFile.js'

export function unityBridgeTokenPath(projectRoot: string): string {
  return path.join(projectRoot, 'Library', 'mercury-unity-bridge-token')
}

export function ensureUnityBridgeToken(projectRoot: string): string {
  return ensureHexTokenFile(unityBridgeTokenPath(projectRoot))
}

export function readUnityBridgeTokenOutcome(projectRoot: string): HexTokenOutcome {
  return readHexTokenFileOutcome(unityBridgeTokenPath(projectRoot))
}

export function readUnityBridgeToken(projectRoot: string): string | undefined {
  return presentHexToken(readUnityBridgeTokenOutcome(projectRoot))
}
