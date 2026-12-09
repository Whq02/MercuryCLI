import { saveKitPreset } from '../../integrations/mcp/presetStore.js'
import type { KitDeltasShape } from './menuStore.js'

export interface KitPresetSnapshot {
  workspaceDir: string
  deltas: KitDeltasShape
  members: { mcp: string[]; skills: string[]; extensions: string[] }
}

type KitPresetReceipt = { ok: true; receipt: string } | { ok: false; reason: string }

interface KitPresetHook {
  save(name: string, snapshot: KitPresetSnapshot): KitPresetReceipt
}

export { PRESET_NAME_MAX, presetNameProblem } from '../../integrations/mcp/presetStore.js'

const STORE_PRESET_HOOK: KitPresetHook = {
  save: (name, snapshot) => saveKitPreset(name, snapshot.deltas),
}

let bound: KitPresetHook = STORE_PRESET_HOOK

export function kitPresetHook(): KitPresetHook {
  return bound
}
