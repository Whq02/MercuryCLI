import * as React from 'react'
import { useCallback, useRef, useState } from 'react'
import { useLayoutClaim, useLayoutPublish, useLoad } from '../../screen/effects/effects.js'
import { Box, Text, useInput, wrapText } from '../../screen/themedRenderer.js'
import { truncateToWidth } from '../../platform/text/truncate.js'
import { useMercuryTokens } from '../../screen/widgets/useMercuryTokens.js'
import { useOpenEventGate } from '../../screen/widgets/useOpenEventGate.js'
import TextInput from '../../screen/composer/text-input/TextInput.js'
import { SETUP_LINE_WORDS, SETUP_LINES, type ChecklistEvent, type SetupAnswer, type SetupAsk, type SetupLine, type SetupLineState } from '../../models/local-setup/ggufRoad.js'
import { SETUP_STOP } from '../../models/local-setup/setupTypes.js'

const CHECKLIST_KEYS = '↑↓ choose · ↵ continue · esc back to the list'
const CHECKLIST_RUNNING_KEYS = 'esc stops and goes back to the list'
const CHECKLIST_DONE_KEYS = '↵ or esc closes'
const MARKS: Readonly<Record<SetupLineState, string>> = { waiting: '·', running: '…', done: '✓', failed: '✗' }
const TITLE_COLUMN = 12

type ChecklistState = { lines: Record<SetupLine, { state: SetupLineState; words: string }>; ask?: SetupAsk; cursor: number; note?: string; done?: Extract<ChecklistEvent, { type: 'done' }> }
const CHECKLIST_INITIAL: ChecklistState = { lines: Object.fromEntries(SETUP_LINES.map(line => [line, { state: 'waiting', words: '' }])) as ChecklistState['lines'], cursor: 0 }
type ChecklistAction = ChecklistEvent | { type: 'ask'; ask: SetupAsk } | { type: 'answered' } | { type: 'cursor'; delta: number }

function reduceChecklist(state: ChecklistState, action: ChecklistAction): ChecklistState {
  switch (action.type) {
    case 'line':
      return { ...state, lines: { ...state.lines, [action.line]: { state: action.state, words: action.words } } }
    case 'note':
      return { ...state, note: action.words }
    case 'done':
      return { ...state, done: action }
    case 'ask':
      return { ...state, ask: action.ask, cursor: 0 }
    case 'answered':
      return { ...state, ask: undefined, cursor: 0 }
    case 'cursor':
      return state.ask === undefined ? state : { ...state, cursor: Math.max(0, Math.min(state.ask.choices.length - 1, state.cursor + action.delta)) }
  }
}

type ChecklistRow = { text: string; tone: 'primary' | 'secondary' | 'muted' | 'success' | 'warning' | 'info'; bold?: boolean }

function checklistRows(state: ChecklistState, width: number): ChecklistRow[] {
  const rows: ChecklistRow[] = []
  const pad = ' '.repeat(4 + TITLE_COLUMN)
  for (const line of SETUP_LINES) {
    const shown = state.lines[line]
    const asking = state.ask?.line === line
    const title = SETUP_LINE_WORDS[line].padEnd(TITLE_COLUMN)
    const tone: ChecklistRow['tone'] = asking ? 'primary' : shown.state === 'done' ? 'success' : shown.state === 'failed' ? 'warning' : shown.state === 'running' ? 'info' : 'secondary'
    const choices = asking ? state.ask!.choices : []
    const compact = choices.length > 1 && choices.every(choice => choice.short !== undefined)
    const head = asking && compact ? `${choices[state.cursor]!.words} · ↵ keeps it` : asking ? state.ask!.words : shown.words
    rows.push({ text: truncateToWidth(`${asking ? '❯' : ' '} ${MARKS[shown.state]} ${title}${head}`, width), tone, bold: asking })
    if (compact) {
      const others = choices.filter((_, index) => index !== state.cursor).map(choice => choice.short!).join(' · ')
      rows.push({ text: truncateToWidth(`${pad}${others}`, width), tone: 'muted' })
    } else for (const [index, choice] of choices.entries()) rows.push({ text: truncateToWidth(`${pad}${index === state.cursor ? '❯ ' : '  '}${choice.words}`, width), tone: index === state.cursor ? 'primary' : 'secondary', bold: index === state.cursor })
  }
  const note = state.ask?.choices[state.cursor]?.note ?? state.note
  if (note !== undefined) rows.push({ text: '', tone: 'muted' }, ...wrapText(note, Math.max(1, width), 'wrap').split('\n').map((text): ChecklistRow => ({ text, tone: 'muted' })))
  if (state.done !== undefined && state.done.words !== '') rows.push({ text: '', tone: 'muted' }, { text: truncateToWidth(state.done.words, width), tone: state.done.reason === 'finished' ? 'success' : 'warning', bold: true })
  return rows
}

function checklistHint(state: ChecklistState): string {
  if (state.done !== undefined) return CHECKLIST_DONE_KEYS
  if (state.ask !== undefined) return CHECKLIST_KEYS
  return CHECKLIST_RUNNING_KEYS
}

export type ChecklistRoad = (ask: (ask: SetupAsk) => Promise<SetupAnswer>, signal: AbortSignal) => AsyncIterable<ChecklistEvent>

export function SetupChecklist({ road, title, width, rowBudget, onLine, onHint, onBack, onClose }: { road: ChecklistRoad; title: string; width: number; rowBudget: number; onLine?: (line: string) => void; onHint?: (hint: string | null) => void; onBack: () => void; onClose: (summary?: string) => void }): React.ReactNode {
  const tokens = useMercuryTokens()
  const pastOpenEvent = useOpenEventGate()
  const [openedRoad] = useState(() => road)
  const [state, setState] = useState<ChecklistState>(CHECKLIST_INITIAL)
  const [input, setInput] = useState<string | undefined>(undefined)
  const [inputCursor, setInputCursor] = useState(0)
  const stateRef = useRef<ChecklistState>(CHECKLIST_INITIAL)
  const answerRef = useRef<((answer: SetupAnswer) => void) | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const dispatch = useCallback((action: ChecklistAction): void => {
    stateRef.current = reduceChecklist(stateRef.current, action)
    setState(stateRef.current)
  }, [])
  useLoad(signal => {
    const controller = new AbortController()
    controllerRef.current = controller
    void (async () => {
      try {
        for await (const event of openedRoad(ask => new Promise(resolve => { if (!signal.aborted) dispatch({ type: 'ask', ask }); answerRef.current = resolve }), controller.signal)) {
          if (signal.aborted) break
          dispatch(event)
        }
      } catch (error) {
        if (!signal.aborted) dispatch({ type: 'done', reason: 'ended', words: error instanceof Error ? error.message : String(error) })
      }
    })()
    return () => {
      controller.abort()
      answerRef.current?.(SETUP_STOP)
      answerRef.current = null
    }
  }, [openedRoad, dispatch])
  const answer = (value: SetupAnswer): void => {
    const resolve = answerRef.current
    if (resolve === null) return
    answerRef.current = null
    setInput(undefined)
    dispatch({ type: 'answered' })
    resolve(value)
  }
  const line = state.done !== undefined ? state.done.words || title : title
  useLayoutPublish(() => { onLine?.(line) }, [line, onLine])
  const hint = checklistHint(state)
  useLayoutClaim(() => {
    onHint?.(hint)
    return () => onHint?.(null)
  }, [hint, onHint])
  useInput((_typed, key, event) => {
    if (key.escape) {
      event.stopImmediatePropagation()
      if (input !== undefined) { setInput(undefined); return }
      if (stateRef.current.done !== undefined) { onClose(stateRef.current.done.words || undefined); return }
      controllerRef.current?.abort()
      answer(SETUP_STOP)
      onBack()
      return
    }
    if (input !== undefined) return
    const ask = stateRef.current.ask
    if (key.upArrow || key.downArrow) {
      event.stopImmediatePropagation()
      dispatch({ type: 'cursor', delta: key.upArrow ? -1 : 1 })
      return
    }
    if (key.return) {
      event.stopImmediatePropagation()
      if (!pastOpenEvent()) return
      if (stateRef.current.done !== undefined) { onClose(stateRef.current.done.words || undefined); return }
      const choice = ask?.choices[stateRef.current.cursor]
      if (choice === undefined) return
      if (choice.input !== undefined) { setInput(''); setInputCursor(0); return }
      answer({ value: choice.value })
    }
  })
  const colour = (tone: ChecklistRow['tone']): string => (tone === 'primary' ? tokens.textPrimary : tone === 'secondary' ? tokens.textSecondary : tone === 'muted' ? tokens.textMuted : tone === 'success' ? tokens.success : tone === 'warning' ? tokens.warning : tokens.info)
  const rows = checklistRows(state, width)
  const focused = state.ask?.choices[state.cursor]
  return (
    <Box flexDirection="column" width={width} flexShrink={0} maxHeight={Math.max(1, rowBudget)} overflow="hidden">
      {rows.slice(0, Math.max(1, rowBudget - (input !== undefined ? 1 : 0))).map((row, index) => (
        <Box key={index} height={1} flexShrink={0}>
          <Text color={colour(row.tone)} bold={row.bold === true} wrap="truncate-end">{row.text}</Text>
        </Box>
      ))}
      {input !== undefined && focused?.input !== undefined && <TextInput value={input} onChange={value => setInput(value.replace(/[\r\n\t]+/g, '').slice(0, 400))} onSubmit={() => { if (pastOpenEvent() && input.trim()) answer({ value: focused.value, text: input.trim() }) }} focus showCursor multiline={false} disableCursorMovementForUpDownKeys disableEscapeDoublePress disablePageKeyCursorMovement columns={width} cursorOffset={inputCursor} onChangeCursorOffset={setInputCursor} placeholder={focused.input} />}
    </Box>
  )
}
