export const INTERRUPT_MESSAGE = '[Request interrupted by user]'
export const INTERRUPT_MESSAGE_FOR_TOOL_USE =
  '[Request interrupted by user for tool use]'

export function interruptedToolsLine(toolNames: readonly string[]): string {
  const names = [...new Set(toolNames)]
  const list = names.length === 0 ? 'the running tool' : names.join(', ')
  return `the interrupt ended ${list} — the turn is over`
}


export type TurnCutKind = 'operator' | 'idle-timeout' | 'parent-stop' | 'cut'
export type TurnCut = { kind: TurnCutKind; detail?: string }

const OPERATOR_CUT_REASONS = new Set(['interrupt', 'crew-stop', 'operator-interrupt', 'user-skip', 'user-retry', 'user-kill'])
const IDLE_TIMEOUT_WORDS = 'a no-progress timeout (the provider went quiet)'
const PARENT_STOP_WORDS = 'the workflow that ran this crewmate stopped'

export type HolderThatLeft = { readonly words: string; readonly stopped: string }

export const WINDOW_CLOSED: HolderThatLeft = { words: 'the window closed', stopped: 'stopped: window closed' }
export const PHONE_DOOR_CLOSED: HolderThatLeft = { words: 'the phone’s door closed', stopped: 'stopped: phone’s door closed' }
export const PHONE_UNPAIRED: HolderThatLeft = { words: 'the phone was unpaired', stopped: 'stopped: phone unpaired' }
export const HOLDERS_THAT_LEFT: readonly HolderThatLeft[] = [WINDOW_CLOSED, PHONE_DOOR_CLOSED, PHONE_UNPAIRED]

export function holderLeftOf(cut: TurnCut): HolderThatLeft | null {
  return cut.kind === 'cut' ? (HOLDERS_THAT_LEFT.find(left => left.words === cut.detail) ?? null) : null
}

export function holderStoppedAs(label: string | null | undefined): HolderThatLeft | null {
  return HOLDERS_THAT_LEFT.find(left => left.stopped === label) ?? null
}

export function holderLeftUnanswered(left: HolderThatLeft): string {
  return `Cut off: ${left.words} before this was answered. It did not run; ask again if you still want it.`
}

export function turnCutOf(reason: unknown): TurnCut {
  if (reason === undefined || reason === null) return { kind: 'operator' }
  if (typeof reason === 'string') {
    if (OPERATOR_CUT_REASONS.has(reason)) return { kind: 'operator' }
    return { kind: 'cut', detail: reason }
  }
  if (typeof reason === 'object') {
    const named = reason as { name?: unknown; message?: unknown; code?: unknown }
    if (named.name === 'AbortError') return { kind: 'operator' }
    const message = typeof named.message === 'string' && named.message !== '' ? named.message : undefined
    if (named.name === 'DeadlineExceededError' || named.code === 'DEADLINE_EXCEEDED') {
      return { kind: 'idle-timeout', ...(message !== undefined ? { detail: message } : {}) }
    }
    return { kind: 'cut', ...(message !== undefined ? { detail: message } : {}) }
  }
  return { kind: 'cut', detail: String(reason) }
}

export function turnCutWhy(cut: TurnCut): string | null {
  if (cut.kind === 'operator') return null
  if (cut.kind === 'idle-timeout') return `${IDLE_TIMEOUT_WORDS}${cut.detail ? `: ${cut.detail}` : ''}`
  if (cut.kind === 'parent-stop') return PARENT_STOP_WORDS
  return cut.detail ?? 'the run was aborted'
}

export function turnCutLine(cut: TurnCut, toolUse: boolean): string {
  const why = turnCutWhy(cut)
  if (why === null) return toolUse ? INTERRUPT_MESSAGE_FOR_TOOL_USE : INTERRUPT_MESSAGE
  const during = toolUse ? ' during tool use' : ''
  return cut.kind === 'idle-timeout' ? `[Request cut off${during} by ${why}]` : `[Request cut off${during}: ${why}]`
}

const INTERRUPTED_RESULT_LEAD = 'Interrupted by user'
const INTERRUPTED_RESULT_FACTS =
  'An aborted command may have partially executed (check before re-running it), and any background task or process it launched keeps running unless it was stopped.'

function interruptedResultText(toolName?: string): string {
  const call = toolName === undefined || toolName === '' ? 'this tool call' : `this ${toolName} call`
  return `${INTERRUPTED_RESULT_LEAD}: the operator stopped ${call} on purpose.\n${INTERRUPTED_RESULT_FACTS}`
}

export function isInterruptedResultText(text: string): boolean {
  return text === INTERRUPTED_RESULT_LEAD || text.startsWith(`${INTERRUPTED_RESULT_LEAD}: `)
}

export function turnCutResultText(cut: TurnCut, toolName?: string): string {
  const why = turnCutWhy(cut)
  if (why === null) return interruptedResultText(toolName)
  const left = holderLeftOf(cut)
  if (left !== null) return `Cut off: ${left.words} before this command finished. Check before running it again.`
  return cut.kind === 'idle-timeout' ? `Cut off by ${why}` : `Cut off: ${why}`
}

export function isCutResultText(text: string): boolean {
  return text.startsWith('Cut off: ') || text.startsWith('Cut off by ')
}

export function turnCutOfText(text: string): TurnCut | null {
  if (text === INTERRUPT_MESSAGE || text === INTERRUPT_MESSAGE_FOR_TOOL_USE) return { kind: 'operator' }
  const lead = '[Request cut off'
  const during = ' during tool use'
  if (!text.startsWith(lead) || !text.endsWith(']')) return null
  const body = text.slice(lead.length, -1)
  const form = body.startsWith(during) ? body.slice(during.length) : body
  if (form.startsWith(' by ') && form.length > ' by '.length) {
    const why = form.slice(' by '.length)
    const detailed = `${IDLE_TIMEOUT_WORDS}: `
    return why.startsWith(detailed) ? { kind: 'idle-timeout', detail: why.slice(detailed.length) } : { kind: 'idle-timeout' }
  }
  if (form.startsWith(': ') && form.length > ': '.length) {
    const why = form.slice(': '.length)
    return why === PARENT_STOP_WORDS ? { kind: 'parent-stop' } : { kind: 'cut', detail: why }
  }
  return null
}

export function isTurnCutText(text: string): boolean {
  return turnCutOfText(text) !== null
}
