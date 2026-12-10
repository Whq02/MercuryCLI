import { findToolByName, type CanUseToolFn, type ToolUseContext } from '../../tools/kit/tool.js'
import type { AssistantMessage, Message } from '../message-shapes/message.js'
import type { ToolUseBlock } from '../message-shapes/wire.js'
import { all } from '../../platform/async/generators.js'
import { logError } from '../../platform/logs/errorLog.js'
import { errorResultUpdate, runToolUse, type MessageUpdateLazy } from './toolExecution.js'
import { closeRound, toolResultBlockOf } from './loopGuard.js'
import { batchClaimOf, claimsCompatible, type BatchClaim } from './toolBatching.js'
import type { EarlyStarts } from './earlyStarts.js'
import { ownerFromToolUseContext } from '../run-owner/resolveOwner.js'
import { parkBeforeTool } from '../loop/pauseGate.js'
import { randomUUID } from 'node:crypto'
import { getEffectiveContextWindowSize, getTurnReserveTokens, MANUAL_FOLD_BUFFER_TOKENS } from '../compaction-window/autoFoldWindow.js'
import { workingWindow } from '../compaction/windowHold.js'
import { getDefaultFileReadingLimits } from '../../tools/read/call/fileReadLimits.js'
import { readRequestGauge } from '../run/requestGauge.js'
import { tokenCountWithEstimation } from '../context-window/contextTokenCount.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { bindResultRoom, bindResultRoomRound, createResultRoom, resultRoomBudget, resultRoomFor, resultRoomForRound, type ResultRoom } from '../run/resultRoom.js'
import { COMPUTER_TOOL_NAME } from '../../tools/kit/names/computer.js'


type MessageUpdate = {
  message?: Message
  newContext: ToolUseContext
}

const CONCURRENT_CALLS_CEILING = 10

type ClaimedCall = { block: ToolUseBlock; ordinal: number; claim: BatchClaim }

type CallBatch = { exclusive: boolean; calls: ClaimedCall[] }

type FailedScreenCall = { id: string; action: string }

function parentOf(block: ToolUseBlock, assistantMessages: readonly AssistantMessage[]): AssistantMessage | undefined {
  return assistantMessages.find(row => row.message.content.some(part => part.type === 'tool_use' && part.id === block.id))
}

function batchesOf(calls: readonly ClaimedCall[]): CallBatch[] {
  const batches: CallBatch[] = []
  for (const call of calls) {
    const last = batches.at(-1)
    if (call.claim.kind !== 'exclusive' && last !== undefined && !last.exclusive && last.calls.every(held => claimsCompatible(held.claim, call.claim))) {
      last.calls.push(call)
      continue
    }
    batches.push({ exclusive: call.claim.kind === 'exclusive', calls: [call] })
  }
  return batches
}

function addInProgress(context: ToolUseContext, id: string): void {
  try {
    context.setInProgressToolUseIDs?.(prev => new Set([...prev, id]))
  } catch (error) {
    logError(error)
  }
}

function removeInProgress(context: ToolUseContext, id: string): void {
  try {
    context.setInProgressToolUseIDs?.(prev => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  } catch (error) {
    logError(error)
  }
}

function actionOf(block: ToolUseBlock): string {
  const action = (block.input as { action?: unknown } | null)?.action
  return typeof action === 'string' ? action : 'call'
}

function notRunUpdate(block: ToolUseBlock, failed: FailedScreenCall, parent: AssistantMessage): MessageUpdateLazy {
  const words = `${block.name} was not run: Computer call ${failed.id} (${failed.action}) failed earlier in this message, and nothing after a failed Computer call runs. Look at the screen again before acting.`
  return errorResultUpdate({ toolUseID: block.id, content: words, toolUseResult: `Error: ${words}`, sourceToolAssistantUUID: parent.uuid })
}

async function parkBeforeBlock(block: ToolUseBlock, context: ToolUseContext): Promise<void> {
  await parkBeforeTool(context, block.name)
}

function resultCapOf(context: ToolUseContext): number {
  return (context.fileReadingLimits as { maxTokens?: number } | undefined)?.maxTokens ?? getDefaultFileReadingLimits().maxTokens
}

export function windowHoldsNoWholeResult(context: ToolUseContext): boolean {
  const model = context.options.engineModel
  if (typeof model !== 'string' || model === '') return false
  return getEffectiveContextWindowSize(model) - MANUAL_FOLD_BUFFER_TOKENS - getTurnReserveTokens(model) < resultCapOf(context)
}

export function openResultRoomForRound(roundID: string, assistantMessages: readonly AssistantMessage[], context: ToolUseContext): ResultRoom | null {
  const model = context.options.engineModel
  if (typeof model !== 'string' || model === '' || assistantMessages.length === 0) return null
  const held = resultRoomForRound(roundID) ?? assistantMessages.map(resultRoomFor).find(room => room !== null) ?? null
  if (held !== null) {
    bindResultRoom(held, assistantMessages)
    bindResultRoomRound(roundID, held)
    return held
  }
  const rows = [...context.messages, ...assistantMessages]
  const gauge = tokenCountWithEstimation(rows, model)
  const small = windowHoldsNoWholeResult(context)
  const working = workingWindow(context, model, gauge)
  const budget = resultRoomBudget({
    window: working.window,
    blockingLimit: working.holds,
    foldLine: working.foldLine,
    gauge,
    ...(small ? { small, density: readRequestGauge(rows, model)?.density.ratio } : {}),
  })
  if (!budget.awake) return null
  const room = createResultRoom(budget)
  bindResultRoom(room, assistantMessages)
  bindResultRoomRound(roundID, room)
  logForDebugging(gauge >= budget.line
    ? `result room: the context reads ${gauge} tokens past the line at ${budget.line} — this round's results share a ceiling of ${budget.ceiling} tokens (room ${budget.room} to the blocking limit, floor ${budget.floor} per result)`
    : `result room: the window holds no whole result of ${resultCapOf(context)} tokens under its fold line — at ${gauge} tokens this round's results share a ceiling of ${budget.ceiling} tokens (room ${budget.room} under the line at ${budget.line}, floor ${budget.floor} per result)`)
  return room
}

export async function* runTools(
  toolUseBlocks: ToolUseBlock[],
  assistantMessages: AssistantMessage[],
  canUseTool: CanUseToolFn,
  toolUseContext: ToolUseContext,
  early?: EarlyStarts,
): AsyncGenerator<MessageUpdate> {
  await early?.ready()
  const roundID = early?.roundID ?? `round:${randomUUID()}`
  const gate = early?.gate ?? canUseTool
  const owner = ownerFromToolUseContext(toolUseContext)
  const { signal } = toolUseContext.abortController
  openResultRoomForRound(roundID, assistantMessages, toolUseContext)

  let failedScreenCall: FailedScreenCall | null = null

  async function* runAfterPark(call: ClaimedCall, context: ToolUseContext): AsyncGenerator<MessageUpdateLazy, void> {
    await parkBeforeBlock(call.block, context)
    yield* runToolUse(call.block, parentOf(call.block, assistantMessages)!, gate, context, { id: roundID, ordinal: call.ordinal })
  }

  async function* updatesOf(call: ClaimedCall, context: ToolUseContext): AsyncGenerator<MessageUpdateLazy, void> {
    const { block } = call
    const adopted = early?.take(block.id)
    if (adopted === undefined && failedScreenCall !== null && !signal.aborted) {
      yield notRunUpdate(block, failedScreenCall, parentOf(block, assistantMessages)!)
      return
    }
    const screen = findToolByName(context.options.tools, block.name)?.name === COMPUTER_TOOL_NAME
    addInProgress(context, block.id)
    try {
      for await (const update of adopted?.updates ?? runAfterPark(call, context)) {
        if (screen && failedScreenCall === null && !signal.aborted && toolResultBlockOf(update.message, block.id)?.is_error === true) failedScreenCall = { id: block.id, action: actionOf(block) }
        yield update
      }
    } finally {
      removeInProgress(context, block.id)
    }
  }

  const calls: ClaimedCall[] = []
  for (const [ordinal, block] of toolUseBlocks.entries()) {
    calls.push({ block, ordinal, claim: await batchClaimOf(block, toolUseContext) })
  }

  let current = toolUseContext
  for (const batch of batchesOf(calls)) {
    if (batch.exclusive) {
      for (const call of batch.calls) {
        for await (const update of updatesOf(call, current)) {
          if (update.contextModifier !== undefined) {
            try {
              current = update.contextModifier.modifier(current)
            } catch (error) {
              logError(error)
            }
          }
          yield { message: update.message, newContext: current }
        }
      }
      continue
    }
    const snapshot = current
    const modifiers = new Map<string, Array<(context: ToolUseContext) => ToolUseContext>>()
    let broke: { error: unknown } | null = null
    try {
      for await (const update of all(batch.calls.map(call => updatesOf(call, snapshot)), CONCURRENT_CALLS_CEILING)) {
        if (update.contextModifier !== undefined) {
          modifiers.set(update.contextModifier.toolUseID, [...(modifiers.get(update.contextModifier.toolUseID) ?? []), update.contextModifier.modifier])
        }
        yield { message: update.message, newContext: snapshot }
      }
    } catch (error) {
      broke = { error }
    } finally {
      for (const call of batch.calls) {
        for (const modifier of modifiers.get(call.block.id) ?? []) {
          try {
            current = modifier(current)
          } catch (error) {
            logError(error)
          }
        }
      }
    }
    yield { newContext: current }
    if (broke !== null) throw broke.error
  }

  for (const message of closeRound(owner, roundID, !signal.aborted).messages) yield { message, newContext: current }
}
