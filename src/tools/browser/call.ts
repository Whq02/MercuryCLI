import type { ToolCall, ToolEffectOutcome, ToolChecks, ToolUseContext } from '../kit/tool.js'
import {
  MAIN_TAB,
  activeSession,
  beginBrowserActivity,
  bringTabToFront,
  pageKitOf,
  sessionAttached,
} from '../../integrations/browser/browserSession.js'
import { scrubSecretFromText } from '../../integrations/browser/browserSecrets.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import type { OwnerKey } from '../../engine/run-owner/ownerKey.js'
import {
  ACT_OPS,
  ATTACHED_ASK_OPS,
  FRONT_OPS,
  type Input,
  type Output,
  TABLESS_OPS,
  TOUCH_OPS,
} from './ops/schema.js'
import {
  BROWSER_GONE_ERROR,
  type OpLife,
  PAGE_CRASHED_ERROR,
  browserGoneMidOpWords,
  crashedWords,
  driverFailureWords,
  errorChainText,
  openOpLife,
} from './ops/failures.js'
import { type LiveSession, pageWhere } from './ops/page.js'
import { downloadAct, downloadSought, namedTransfers, transferWords } from './ops/downloads.js'
import { firstRequestWords, popupWords } from './ops/settle.js'
import { sentByEmulation, checkBrowserPermissions } from './ops/permissions.js'
import { runOp } from './ops/ops.js'
import { actOriginGate } from './ops/targets.js'
import { validateBrowserInput } from './ops/validate.js'

export const browserCall: ToolCall<Input, Output> = async (asked, context) => {
  const input = downloadAct(asked)
  const startedAt = Date.now()
  const owner = ownerFromToolUseContext((context ?? {}) as { owner?: OwnerKey; agentId?: string })
  const tab = input.tab ?? MAIN_TAB
  const releaseActivity = beginBrowserActivity(owner)
  const sessionAtEntry = activeSession(owner, tab)
  const networkMark = sessionAtEntry?.networkRefusal?.count ?? 0
  const downloadsAtEntry = sessionAtEntry?.downloads.count ?? 0
  let result: string
  let outcome: ToolEffectOutcome = 'no-change'
  let imagePath = undefined as string | undefined
  let inlinePath = undefined as string | undefined
  let inlineMediaType = undefined as string | undefined
  let secretInPlay = null as { value: string; ref: string } | null
  let life = null as OpLife | null
  const signalFor = (s: LiveSession): AbortSignal => (life ??= openOpLife(s, context.abortController?.signal)).signal
  const acted = new Map<LiveSession, number>()
  const acting = (s: LiveSession): void => {
    if (acted.has(s)) return
    acted.set(s, s.popups.count)
    s.acting++
    s.actOp = input.op
    if (TOUCH_OPS.has(input.op)) s.touched = true
  }
  const crashedAtEntry = sessionAtEntry?.crashed === true
  try {
    if (sessionAtEntry !== null && ACT_OPS.has(input.op)) acting(sessionAtEntry)
    if (sessionAtEntry !== null && !crashedAtEntry && FRONT_OPS.has(input.op)) await bringTabToFront(sessionAtEntry)
    const moved = sessionAtEntry !== null && !crashedAtEntry && ATTACHED_ASK_OPS.has(input.op) && sentByEmulation(input) === null && sessionAttached(sessionAtEntry) ? await actOriginGate(owner, sessionAtEntry, input) : null
    const answer = moved !== null ? { result: moved, outcome: 'failed' as const } : runOp({
      input,
      owner,
      tab,
      context,
      sessionAtEntry,
      crashedAtEntry,
      signalFor,
      acting,
      holdSecret: secret => {
        secretInPlay = secret
      },
      holdImage: path => {
        imagePath = path
      },
      holdInline: path => {
        inlinePath = path
      },
      holdInlineType: type => {
        inlineMediaType = type
      },
    })
    const done = answer instanceof Promise ? await answer : answer
    result = done.result
    outcome = done.outcome
  } catch (err) {
    const e = err as Error
    const interrupted = context.abortController?.signal.aborted === true
    const goneMidOp = e.name === BROWSER_GONE_ERROR || (life !== null && !life.browser.connected)
    const chainText = errorChainText(e)
    const crashedMidOp = sessionAtEntry !== null && !crashedAtEntry && !goneMidOp && (e.name === PAGE_CRASHED_ERROR || sessionAtEntry.crashed)
    const blockedUrl = /net::ERR_BLOCKED_BY_CLIENT at (\S+)/.exec(chainText)?.[1] ?? input.url
    const blocked = blockedUrl === undefined ? undefined : activeSession(owner, tab)?.policyBlocks.get(blockedUrl.split('?')[0]!)
    result =
      interrupted || (e.name === 'AbortError' && !goneMidOp)
        ? `${input.op} interrupted by the operator — the wait was released, nothing further was done`
        : goneMidOp
          ? browserGoneMidOpWords(input.op)
          : crashedMidOp
            ? crashedWords(sessionAtEntry!, input.tab !== undefined, input.op)
            : (driverFailureWords(input.op, chainText, blocked !== undefined && blocked.at >= startedAt ? blocked.reason : undefined) ?? `${input.op} failed: ${e.message}`)
    outcome = 'failed'
  }
  try {
    const sought = input === asked || outcome === 'failed' ? null : activeSession(owner, tab)
    if (sought !== null) {
      result = `${result!}${await downloadSought(sought, sought === sessionAtEntry ? downloadsAtEntry : 0, asked.timeoutMs, context.abortController?.signal)}`
    }
    for (const [s, since] of acted) result = `${result!}${await popupWords(owner, s, since)}`
  } finally {
    for (const s of acted.keys()) s.acting--
    life?.release()
    releaseActivity()
  }
  if (secretInPlay !== null) {
    result = scrubSecretFromText(result!, secretInPlay.value, secretInPlay.ref)
  }
  const sessionAtExit = activeSession(owner, tab)
  if (input.op === 'open' && sessionAtExit !== null && pageKitOf(sessionAtExit.page)?.firstRequestUnarmed) result += `\n  note: ${firstRequestWords(sessionAtExit)}`
  const refusedNetwork = sessionAtExit?.networkRefusal
  const refusalMark = sessionAtExit === sessionAtEntry ? networkMark : 0
  if (refusedNetwork !== undefined && refusedNetwork.count > refusalMark) {
    result = `${input.op} refused: ${refusedNetwork.last}`
    outcome = 'failed'
  }
  if (sessionAtExit !== null && !TABLESS_OPS.has(input.op)) {
    for (const late of sessionAtExit.downloads.late.splice(0)) {
      if (typeof late === 'string') result += `\n  note: ${late}`
      else if (!namedTransfers.has(late)) result += `\n  note: ${late.startedAt >= startedAt ? 'the page started a download' : 'a download began after the last act'} — ${transferWords(late)}`
    }
  }
  if (input.tab !== undefined && !TABLESS_OPS.has(input.op)) {
    if (input.op === 'open' && outcome === 'failed') {
      result += sessionAtExit === null ? `\n  note: tab ${tab} is not open` : `\n  note: tab ${tab} stays open at ${pageWhere(sessionAtExit)}`
    }
    if (!(result!.split('\n')[0] ?? '').includes(`tab ${tab}`)) result = `[${tab}] ${result!}`
  }
  const output: Output = {
    op: asked.op,
    result: result!,
    outcome,
    ...(imagePath !== undefined && { imagePath }),
    ...(inlinePath !== undefined && { inlinePath }),
    ...(inlineMediaType !== undefined && { inlineMediaType }),
  }
  return {
    data: output,
    effect: {
      outcome,
      operation: `browser.${asked.op}`,
      changedPaths: imagePath ? [imagePath] : [],
      evidence: output.result.split('\n')[0]?.slice(0, 160) ?? '',
      startedAt,
      completedAt: Date.now(),
    },
  }
}

export const browserChecks = {
  checkPermissions(asked: Input, context: ToolUseContext) {
    return checkBrowserPermissions(asked, context)
  },
  validateInput(asked: Input) {
    return validateBrowserInput(asked)
  },
} satisfies ToolChecks<Input>
