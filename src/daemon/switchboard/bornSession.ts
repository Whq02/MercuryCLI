import { catalogFirstChat } from '../../screen/boot-face/bootCardFacts.js'
import { randomUUID } from '../../platform/primitives/crypto.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { resetSettingsCache } from '../../platform/settings/settingsCache.js'
import { emitFocusedSessionConnectorChanged, getFocusedSessionConnector, subscribeFocusedSessionConnector, withLanding } from '../../engine/connector/focusedConnector.js'
import { armLandingWords, birthFallbackModel, birthModelOf, bootBirthFacts, passedOverDefaultReceipt, carriedConsentOf, carriedKitOf, carriedTypedModeOf, screenBirthModel, settleLandingWords, takeBootTitle, takeWornPresetKit } from './bootBirthFacts.js'
import { hopIntoBoardSession, paintAdmissionNote } from './hopIntoSession.js'
import { isAgyModel } from '../../models/catalogue/agyModel.js'
import { mintImmediateReceipt } from '../../models/facts/seatReceipts.js'
import { getInitialEffortSetting } from '../../models/effort/effort.js'
import type { SessionKitV1 } from '../session-seat/sessionKit.js'
import type { BootBirthFacts } from './bootBirthFacts.js'
import type { PermissionMode } from '../../permissions/rules/permissions.js'

type BirthOutcome =
  | { ok: true; sessionId: string; title: string }
  | { ok: false; reason: string; modelRefused?: true }

interface BirthRequest {
  workspaceDir: string
  model?: string | null
  title?: string | null
  firstPaintMs?: number
  vacatingSessionId?: string
  permissionMode?: PermissionMode
}

export function bornSession(req: BirthRequest): Promise<BirthOutcome> {
  return withLanding(birth(req))
}

const SEAT_WAIT_MS = 20_000
const SEAT_LEVERS = 'stop or park a session in the Session Manager, or /seats N raises the ceiling'

function seatReasonParts(reply: Record<string, unknown>): { head: string; tail: string } {
  const reason = String(reply.error ?? 'every seat is taken')
  const cut = reason.indexOf(' — ')
  return cut < 0 ? { head: reason, tail: '' } : { head: reason.slice(0, cut), tail: reason.slice(cut + 3) }
}

function seatRefusalWords(reply: Record<string, unknown>): string {
  const { head, tail } = seatReasonParts(reply)
  return `${SEAT_LEVERS} — ${head}${tail === '' ? '' : ` — ${tail}`} · ↵ waits for a seat again`
}

function seatWaitWords(reply: Record<string, unknown>): string {
  const { head, tail } = seatReasonParts(reply)
  return `${head} — waiting up to ${Math.round(SEAT_WAIT_MS / 1000)} s for one to free — ${SEAT_LEVERS}${tail === '' ? '' : ` — ${tail}`}`
}

function operatorFacingBirthReason(reason: string): string {
  return reason
    .replace(/\bask the operator to /g, '')
    .replace(/leave the model out for its newest row \(([^)]+)\), or name '[a-z-]+' to pick that family/g, '/model $1 picks its newest row')
}

function savedDefaultRoad(resolved: string): boolean {
  const { getEngineModelOverride } = require('../../boot/process-state/processState.js') as typeof import('../../boot/process-state/processState.js')
  if (getEngineModelOverride() !== undefined) return false
  const { getInitialSettings } = require('../../platform/settings/settings.js') as typeof import('../../platform/settings/settings.js')
  const { parseUserSpecifiedModel } = require('../../models/catalogue/engineModel.js') as typeof import('../../models/catalogue/engineModel.js')
  const saved = getInitialSettings().engine?.model
  return typeof saved === 'string' && saved.trim() !== '' && parseUserSpecifiedModel(saved) === resolved
}

function settledCatalogueRefusal(family: string): string | null {
  if (family === 'gemini') {
    const { getGeminiAvailability } = require('../../models/roads/gemini/geminiCatalogue.js') as typeof import('../../models/roads/gemini/geminiCatalogue.js')
    const a = getGeminiAvailability()
    return a.state === 'disabled' && a.why === 'auth-invalid' ? a.reason : null
  }
  if (family === 'openai') {
    const { getGptSeatAvailability } = require('../../models/roads/openai/openaiCatalogue.js') as typeof import('../../models/roads/openai/openaiCatalogue.js')
    const a = getGptSeatAvailability()
    return a.state === 'disabled' && a.why === 'auth-expired' ? a.reason : null
  }
  if (family === 'openrouter') {
    const { getOpenrouterAvailability } = require('../../models/roads/openrouter/openrouterCatalogue.js') as typeof import('../../models/roads/openrouter/openrouterCatalogue.js')
    const a = getOpenrouterAvailability()
    return a.state === 'disabled' && a.why === 'auth-invalid' ? a.reason : null
  }
  if (family === 'huggingface') {
    const { getHuggingfaceAvailability } = require('../../models/roads/huggingface/huggingfaceCatalogue.js') as typeof import('../../models/roads/huggingface/huggingfaceCatalogue.js')
    const a = getHuggingfaceAvailability()
    return a.state === 'disabled' && a.why === 'auth-invalid' ? a.reason : null
  }
  return null
}

function passedOverDefaultNote(): string | null {
  const { getEngineModelOverride } = require('../../boot/process-state/processState.js') as typeof import('../../boot/process-state/processState.js')
  const { flagEnv } = require('../../platform/substrate/flagRegistry.js') as typeof import('../../platform/substrate/flagRegistry.js')
  if (getEngineModelOverride() !== undefined || (flagEnv('MERCURY_MODEL') ?? '') !== '') return null
  const { getInitialSettings } = require('../../platform/settings/settings.js') as typeof import('../../platform/settings/settings.js')
  const saved = getInitialSettings().engine?.model
  if (typeof saved !== 'string' || saved.trim() === '') return null
  const { savedDefaultWithdrawn, passedOverDefaultWords } = require('../../models/roads/providerUsage.js') as typeof import('../../models/roads/providerUsage.js')
  const { declaredRouteOf, providerDisplayName } = require('../../models/roads/routeLaw.js') as typeof import('../../models/roads/routeLaw.js')
  const family = declaredRouteOf(saved)
  if (family === null || !savedDefaultWithdrawn(saved)) return null
  const { computedDefault } = require('../../models/catalogue/computedDefault.js') as typeof import('../../models/catalogue/computedDefault.js')
  const { defaultProviderWord } = require('../../models/facts/defaultProviderRung.js') as typeof import('../../models/facts/defaultProviderRung.js')
  const decision = computedDefault()
  const fallback = decision.source === 'keyless' || decision.provider === null ? null : { row: decision.row, family: decision.provider }
  return passedOverDefaultReceipt(saved, defaultProviderWord(family), passedOverDefaultWords(saved), fallback, providerDisplayName)
}

function birthModelForSignedInFamily(resolved: string | undefined, screenRoad: boolean): { setting: string | undefined; receipt: string | null } {
  if (!screenRoad) return { setting: resolved, receipt: null }
  try {
    const passedOver = passedOverDefaultNote()
    if (passedOver !== null || resolved === undefined) return { setting: resolved, receipt: passedOver }
    if (!savedDefaultRoad(resolved)) return { setting: resolved, receipt: null }
    const { declaredRouteOf, providerDisplayName } = require('../../models/roads/routeLaw.js') as typeof import('../../models/roads/routeLaw.js')
    if (declaredRouteOf(resolved) === 'local' || isAgyModel(resolved)) return { setting: resolved, receipt: null }
    const { computedDefault } = require('../../models/catalogue/computedDefault.js') as typeof import('../../models/catalogue/computedDefault.js')
    const decision = computedDefault()
    const fallback =
      decision.source === 'keyless' || decision.provider === null
        ? null
        : { setting: decision.setting, family: decision.provider, row: decision.row }
    const family = declaredRouteOf(resolved)
    const considered = family !== null ? decision.considered.find(c => c.family === family) : undefined
    const refusal = considered === undefined || family === null ? null : settledCatalogueRefusal(family)
    const swap = birthFallbackModel(resolved, {
      family,
      familyWord: family ?? resolved,
      hasCredential: considered !== undefined,
      refusal,
      fallback,
      providerName: providerDisplayName,
    })
    return swap === undefined ? { setting: resolved, receipt: null } : { setting: swap.setting, receipt: swap.receipt }
  } catch {
    return { setting: resolved, receipt: null }
  }
}

async function birth(req: BirthRequest): Promise<BirthOutcome> {
  if (req.vacatingSessionId !== undefined) resetSettingsCache()
  const facts = bootBirthFacts()
  if (facts.model === null && (req.model ?? null) === null) {
    const { readComputedDefaultCatalogue } = await import('../../models/catalogue/computedDefault.js')
    await readComputedDefaultCatalogue()
  }
  const screen = screenBirthModel()
  const resolved = screen === undefined && !isAgyModel(req.model ?? '') ? undefined : birthModelOf(facts, req.model ?? null, screen)
  const born = birthModelForSignedInFamily(resolved, facts.model === null && (req.model ?? null) === null)
  const model = born.setting
  const effort = facts.effort ?? getInitialEffortSetting() ?? null
  armLandingWords({ model: model ?? null, effort, permissionMode: req.permissionMode ?? facts.permissionMode })
  emitFocusedSessionConnectorChanged()
  try {
    const { ensureOwnedDaemonWithOutcome } = await import('./ensureDaemon.js')
    const ensured = await ensureOwnedDaemonWithOutcome({ allowRetry: true })
    if (!ensured.ok) return { ok: false, reason: `${ensured.reason} — ↵ retries` }
    const title = req.title !== undefined ? (req.title === null || req.title.trim() === '' ? null : req.title.trim()) : takeBootTitle()
    const worn = takeWornPresetKit()
    return await admitAndEnter(req, { model, title, effort, worn, facts, fallbackNote: born.receipt })
  } finally {
    settleLandingWords()
  }
}

async function admitWithDaemonRecheck<T extends { ok?: unknown; code?: unknown }>(
  send: () => Promise<T>,
  recheckDaemon: () => Promise<boolean>,
): Promise<T> {
  const first = await send()
  if (first.ok === true || first.code !== 'ENOCONN') return first
  if (!(await recheckDaemon())) return first
  return send()
}

async function admitAndEnter(
  req: BirthRequest,
  birth: { model: string | undefined; title: string | null; effort: string | null; worn: { name: string; kit: SessionKitV1 } | null; facts: BootBirthFacts; fallbackNote: string | null },
): Promise<BirthOutcome> {
  const { model, title, effort, worn, facts, fallbackNote } = birth
  let reply: Record<string, unknown>
  try {
    const { daemonControlRpc } = await import('../control/controlSocket.js')
    const { ensureOwnedDaemon } = await import('./ensureDaemon.js')
    const birthKey = randomUUID()
    const admit = (waitForSeatMs = 0): Promise<Record<string, unknown>> => daemonControlRpc(
      {
        op: 'sessionAdmit',
        workspaceDir: req.workspaceDir,
        birthKey,
        by: 'operator',
        ...(waitForSeatMs > 0 ? { waitForSeatMs } : {}),
        isolation: 'shared',
        ...(model !== undefined ? { model } : {}),
        bornBlank: true,
        ...(title !== null ? { title } : {}),
        ...(effort !== null ? { effort } : {}),
        ...(req.permissionMode !== undefined ? { permissionMode: req.permissionMode, permissionModeTyped: true as const } : { ...(facts.permissionMode !== null ? { permissionMode: facts.permissionMode } : {}), ...carriedTypedModeOf(facts) }),
        ...carriedConsentOf(facts),
        ...(facts.runnerArgv.length > 0 ? { runnerArgv: [...facts.runnerArgv] } : {}),
        ...(worn !== null ? { kit: worn.kit } : carriedKitOf(facts)),
        ...(req.vacatingSessionId !== undefined ? { vacatingSessionId: req.vacatingSessionId } : {}),
      },
      { timeoutMs: 60_000 },
    )
    reply = await admitWithDaemonRecheck(() => admit(), ensureOwnedDaemon)
    if (reply.ok !== true && reply.refusal === 'runtime-ceiling') {
      mintImmediateReceipt(`▲ ${seatWaitWords(reply)}`, 'warning')
      reply = await admit(SEAT_WAIT_MS)
    }
  } catch (e) {
    return { ok: false, reason: `the daemon was unreachable — ${e instanceof Error ? e.message : String(e)}` }
  }
  const sessionId = typeof reply.sessionId === 'string' ? reply.sessionId : undefined
  if (reply.ok !== true || sessionId === undefined) {
    if (reply.refusal === 'runtime-ceiling') return { ok: false, reason: seatRefusalWords(reply) }
    return { ok: false, reason: operatorFacingBirthReason(String(reply.error ?? 'the session could not start')), ...(reply.refusal === 'model-refused' ? { modelRefused: true as const } : {}) }
  }
  catalogFirstChat(req.workspaceDir, sessionId)
  const hop = await hopIntoBoardSession(sessionId, req.firstPaintMs !== undefined ? { firstPaintMs: req.firstPaintMs } : undefined)
  if (!hop.ok) {
    logForDebugging(`[switchboard] born session ${sessionId} could not be entered: ${hop.reason}`)
    return { ok: false, reason: operatorFacingBirthReason(hop.reason) }
  }
  if (typeof reply.note === 'string' && reply.note !== '') void paintAdmissionNote(sessionId, reply.note)
  if (fallbackNote !== null && fallbackNote !== '') mintOnBornChat(sessionId, fallbackNote)
  return { ok: true, sessionId, title: hop.title }
}

function mintOnBornChat(sessionId: string, text: string): void {
  const paint = (): boolean => {
    const focused = getFocusedSessionConnector()
    if (focused.sessionId() !== sessionId) return false
    mintImmediateReceipt(text, text.startsWith('▲') ? 'warning' : 'info')
    return true
  }
  if (paint()) return
  const stop = subscribeFocusedSessionConnector(() => {
    if (paint()) stop()
  })
}
