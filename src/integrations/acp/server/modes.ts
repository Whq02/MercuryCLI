import { methods, RequestError } from '@agentclientprotocol/sdk'
import type {
  AgentContext,
} from '@agentclientprotocol/sdk'
import { getProjectDir } from '../../../sessions/transcripts/paths.js'
import { defineStore } from '../../../platform/substrate/fileStore.js'
import { join } from 'node:path'
import { isSovereignDisabled } from '../../../permissions/rules/permissionSetup.js'
import { PERMISSION_MODES as MODE_WORDS, type PermissionMode } from '../../../permissions/rules/permissions.js'
import { permissionModeTitle } from '../../../permissions/rules/permissionMode.js'
import { MODE_GLOSS } from '../../../platform/settings/validationTips.js'
import { getModelOptions, isProviderActionRow } from '../../../models/catalogue/modelOptions.js'
import { renderModelName } from '../../../models/catalogue/engineModel.js'
import { permissionAskWire, permissionAllowedOf } from './asks.js'
import type { AcpSessionState } from './state.js'
import { passedOver } from '../../../platform/errors/passedOver.js'

export function refuse(sentence: string): never {
  throw new RequestError(-32602, sentence)
}

export function permissionModesOffered(): ReadonlyArray<{ id: PermissionMode; name: string; description: string }> {
  return MODE_WORDS.filter(mode => mode !== 'sovereign' || !isSovereignDisabled()).map(mode => ({ id: mode, name: permissionModeTitle(mode), description: MODE_GLOSS[mode] }))
}

export function savedModePath(cwd: string, sessionId: string): string {
  return join(getProjectDir(cwd), `${encodeURIComponent(sessionId)}.acp.json`)
}

const savedModeStore = defineStore<{ permissionMode?: string }, [path: string]>({
  name: 'acp-session-mode',
  path: path => path,
  schemaVersion: 1,
  empty: () => ({}),
  onReadFailure: 'throw',
  decode: raw => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
    const mode = (raw as { permissionMode?: unknown }).permissionMode
    return mode === undefined ? {} : typeof mode === 'string' ? { permissionMode: mode } : null
  },
})

export async function readSavedMode(cwd: string, sessionId: string): Promise<string | undefined> {
  try {
    return (await savedModeStore(savedModePath(cwd, sessionId)).read()).permissionMode
  } catch (error) {
    process.stderr.write(`[acp] saved permission mode unreadable: ${error instanceof Error ? error.message : String(error)}\n`)
    return undefined
  }
}

export const modesFor = (modeId: string) => ({
  currentModeId: modeId,
  availableModes: permissionModesOffered().map(m => ({
    id: m.id,
    name: m.name,
    description: m.description,
  })),
})

export function modelsOffered(current: string): Array<{ value: string; name: string }> {
  const rows = getModelOptions()
    .filter(option => !option.unavailable && !isProviderActionRow(option.value))
    .map(option => ({ value: option.value, name: option.label }))
  return rows.some(row => row.value === current) ? rows : [{ value: current, name: renderModelName(current) }, ...rows]
}

export const configOptionsFor = (modeId: string, modelId: string) => [
  {
    id: 'permission-mode',
    name: 'Permission mode',
    description: 'The Mercury permission ladder for this session',
    category: 'mode' as const,
    type: 'select' as const,
    currentValue: modeId,
    options: permissionModesOffered().map(m => ({
      value: m.id,
      name: m.name,
      description: m.description,
    })),
  },
  {
    id: 'model',
    name: 'Model',
    description: 'The model this session runs',
    category: 'model' as const,
    type: 'select' as const,
    currentValue: modelId,
    options: modelsOffered(modelId),
  },
]

const notifyConfigOptions = (ctx: AgentContext, sessionId: string, state: AcpSessionState): void => {
  void ctx.notify(methods.client.session.update, {
    sessionId,
    update: { sessionUpdate: 'config_option_update', configOptions: configOptionsFor(state.modeId, state.modelId) },
  })
}

export const noteSessionModel = (ctx: AgentContext, sessionId: string, state: AcpSessionState, modelId: string): void => {
  if (modelId === state.modelId) return
  state.modelId = modelId
  notifyConfigOptions(ctx, sessionId, state)
}

export const setSessionModel = async (ctx: AgentContext, sessionId: string, state: AcpSessionState, modelId: string): Promise<void> => {
  noteSessionModel(ctx, sessionId, state, await state.child.setModel(modelId).catch((error: unknown) => refuse(error instanceof Error ? error.message : String(error))))
}

export const setSessionMode = (ctx: AgentContext, sessionId: string, state: AcpSessionState, modeId: string): Promise<void> => {
  const change = state.modeChanges.catch(passedOver).then(async () => {
    if (modeId === 'sovereign') {
      const consent = await ctx.request(
        methods.client.session.requestPermission,
        permissionAskWire({ toolName: 'Sovereign Mode', input: { mode: 'sovereign', effect: 'every tool call auto-approved for this session' } }, 'sovereign-consent', sessionId),
      )
      if (!permissionAllowedOf(consent)) refuse('Sovereign Mode needs your consent — the request was declined')
    }
    await state.child.setPermissionMode(modeId).catch((error: unknown) => refuse(error instanceof Error ? error.message : String(error)))
    state.modeId = modeId
    void ctx.notify(methods.client.session.update, {
      sessionId,
      update: { sessionUpdate: 'current_mode_update', currentModeId: modeId },
    })
    notifyConfigOptions(ctx, sessionId, state)
    await savedModeStore(state.modePath).write({ permissionMode: modeId === 'sovereign' ? 'default' : modeId })
  })
  state.modeChanges = change
  return change
}
