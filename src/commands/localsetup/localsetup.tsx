import * as React from 'react'
import {
  LOCAL_SETUP_OPENING_LINE,
  LOCAL_SETUP_POPUP_HINT,
  LOCAL_SETUP_POPUP_ROWS,
  LOCAL_SETUP_POPUP_WIDTH,
  LocalSetupDialog,
  type LocalSetupAsk,
  type LocalSetupChoiceRow,
  type LocalSetupConsent,
  type LocalSetupEvent,
  type LocalSetupRoad,
  type LocalSetupSummary,
} from './LocalSetupDialog.js'
import { useSettingsPopupFrame } from '../../screen/settings/Settings.js'
import { useLayoutClaim } from '../../screen/effects/effects.js'
import type { SessionModelSetter } from '../../models/local-setup/index.js'
import { runGgufChecklist, type GgufPick, type GgufSetupIo } from '../../models/local-setup/ggufRoad.js'
import { runSetupRoad } from '../../models/local-setup/setupRoad.js'
import { bankMoveWords, connectSetupAddress, type SetupRow } from '../../models/local-setup/setupList.js'
import { forgetGgufServer } from '../../models/local-setup/ggufServers.js'
import { bankFolder, rememberBankFolder } from '../../models/hosting/bank.js'
import { closeSettingsPopup } from '../../screen/cockpit/settingsPopup.js'
import { requestCommandDispatch } from '../../screen/cockpit/helmFocus.js'
import { SetupChecklist, type ChecklistRoad } from './SetupChecklist.js'
import { SetupList, type SetupListPick } from './SetupList.js'
import { SetupInput, SETUP_ADDRESS_PLACEHOLDER, SETUP_ADDRESS_WORDS, SETUP_FOLDER_PLACEHOLDER } from './SetupInput.js'
import { useSetAppStateMaybe } from '../../screen/app-state/AppState.js'
import type { LocalCommandResult, LocalJSXCommandContext } from '../catalogue/command.js'
import { openSettingsPopup, type SettingsPopupGeometry, type SettingsPopupRequest } from '../../screen/cockpit/settingsPopup.js'

export type SetupRoadRow = { tag: string; words: string; on?: string; current?: boolean; tested?: boolean }
export type SetupRoadPlan = { label: string; title?: string; found: string; willRun: string; needsSudo?: boolean; keys?: string; rows?: readonly SetupRoadRow[]; input?: string }
export type SetupRoadResult = { label: string; outcome: 'ran' | 'skipped' | 'failed'; rc?: number; lastLine: string; detail?: object | undefined }
export type SetupRoadReady = { model: string; ok?: boolean; window?: number; timings: { totalMs: number }; words?: string }
export type SetupRoadSummary = {
  ran: readonly string[]
  skipped: readonly string[]
  failed: readonly string[]
  notDone: readonly string[]
  reason: string
  ready?: SetupRoadReady | undefined
  kept?: string | undefined
  words: string
}
export type SetupRoadEvent =
  | { type: 'step'; plan: SetupRoadPlan }
  | { type: 'progress'; label: string; line: string }
  | { type: 'result'; result: SetupRoadResult }
  | { type: 'done'; summary: SetupRoadSummary }
export type SetupRoadConsent = (plan: SetupRoadPlan) => Promise<LocalSetupConsent>
export type SetupRoadRunner = (consent: SetupRoadConsent, signal?: AbortSignal) => AsyncIterable<SetupRoadEvent>

const LABEL_ORDER: readonly string[] = ['1', '2', '2b', '3', '4', '4b', '5', '6']

export function setupRowOf(row: SetupRoadRow): LocalSetupChoiceRow {
  return { tag: row.tag, words: row.words, ...(row.on !== undefined ? { on: row.on } : {}), ...(row.current === true ? { current: true } : {}), ...(row.tested === true ? { tested: true } : {}) }
}

export function setupAskOf(plan: SetupRoadPlan): LocalSetupAsk {
  return {
    step: plan.label,
    found: plan.found,
    willRun: plan.willRun,
    needsSudo: plan.needsSudo === true,
    ...(plan.title !== undefined ? { title: plan.title } : {}),
    ...(plan.keys !== undefined ? { keys: plan.keys } : {}),
    ...(plan.rows !== undefined ? { rows: plan.rows.map(setupRowOf) } : {}),
    ...(plan.input !== undefined ? { input: plan.input } : {}),
  }
}

export const SETUP_SETTLED_WORDS: Readonly<Record<string, string>> = {
  applied: 'session model switched',
  queued: "model switch queued for the turn's end",
  'no-op': "already the session's model",
  'cancelled-pending': 'queued switch cancelled',
  unavailable: 'session model not switched · no session door',
  refused: 'model switch refused',
}

export function setupSettledOf(detail: object | undefined): string | undefined {
  if (detail === undefined || !('settled' in detail)) return undefined
  const settled = (detail as { settled: unknown }).settled
  return typeof settled === 'string' && settled !== '' ? settled : undefined
}

export function setupSettledWords(settled: string): string {
  return SETUP_SETTLED_WORDS[settled] ?? `session switch: ${settled}`
}

export function setupResultWords(result: SetupRoadResult): string {
  const line = result.lastLine.trim()
  const settled = setupSettledOf(result.detail)
  const tail = settled === undefined ? '' : ` · ${setupSettledWords(settled)}`
  if (result.rc === undefined) return `${line}${tail}`
  return `${line === '' ? `rc ${result.rc}` : `rc ${result.rc} · ${line}`}${tail}`
}

export function setupWindowWords(window: number | undefined): string {
  if (window === undefined) return 'auto'
  return window >= 1024 ? `${Math.round(window / 1024)}k` : String(window)
}

function inLabelOrder(labels: readonly string[]): string[] {
  const unique = [...new Set(labels)]
  return unique.sort((a, b) => LABEL_ORDER.indexOf(a) - LABEL_ORDER.indexOf(b))
}

export function setupSummaryOf(summary: SetupRoadSummary): LocalSetupSummary {
  const ready = summary.ready !== undefined && summary.ready.ok !== false ? summary.ready : undefined
  const readyWords = ready?.words?.trim() ?? ''
  const words = summary.reason === 'stopped' ? '' : summary.words.trim()
  const kept = summary.kept?.trim() ?? ''
  return {
    stopped: summary.reason === 'stopped',
    done: inLabelOrder(summary.ran),
    skipped: inLabelOrder(summary.skipped),
    notDone: inLabelOrder([...summary.failed, ...summary.notDone]),
    ...(ready !== undefined
      ? { ready: { model: ready.model, window: setupWindowWords(ready.window), replySeconds: Math.max(0, Math.round(ready.timings.totalMs / 1000)), ...(readyWords !== '' ? { words: readyWords } : {}) } }
      : {}),
    ...(kept !== '' ? { kept } : {}),
    ...(words !== '' ? { words } : {}),
  }
}

export function setupDialogEventOf(event: SetupRoadEvent): LocalSetupEvent {
  switch (event.type) {
    case 'step':
      return { kind: 'ask', ask: setupAskOf(event.plan) }
    case 'progress':
      return { kind: 'progress', step: event.label, words: event.line }
    case 'result':
      return { kind: 'result', step: event.result.label, outcome: event.result.outcome, words: setupResultWords(event.result) }
    case 'done':
      return { kind: 'done', summary: setupSummaryOf(event.summary) }
  }
}

export function dialogRoadFrom(run: SetupRoadRunner): LocalSetupRoad {
  return (consent, signal) =>
    (async function* (): AsyncGenerator<LocalSetupEvent> {
      for await (const event of run(plan => consent(setupAskOf(plan)), signal)) yield setupDialogEventOf(event)
    })()
}

export type LocalSetupRoadIo = { setAppState?: SessionModelSetter | undefined; repo?: string; seam?: GgufSetupIo }

export function localSetupRoadOf(io: LocalSetupRoadIo): LocalSetupRoad {
  const setAppState = io.setAppState
  return dialogRoadFrom((consent, signal) => runSetupRoad(consent, { ...io.seam, ...(setAppState === undefined ? {} : { setAppState }), ...(signal !== undefined ? { signal } : {}) }))
}

type Phase = { kind: 'list' } | { kind: 'checklist'; pick: GgufPick; title: string } | { kind: 'ollama' } | { kind: 'input'; act: 'folder' | 'address'; said: string }

export function setupPickTitle(row: SetupRow | undefined, pick: GgufPick): string {
  const from = pick.kind === 'bank' || pick.kind === 'found' ? 'from the Bank' : pick.kind === 'hub' ? 'from Hugging Face' : `on ${pick.label}`
  return `${row?.name ?? (pick.kind === 'server' ? pick.wireId : '')} · ${from}`
}

export function LocalSetupPopupBody({ geometry, road, io }: { geometry: SettingsPopupGeometry; road?: LocalSetupRoad; io?: LocalSetupRoadIo }): React.ReactNode {
  const frame = useSettingsPopupFrame()
  const screenSetter = useSetAppStateMaybe()
  const setAppState = io?.setAppState ?? screenSetter ?? undefined
  const seam = React.useMemo<GgufSetupIo>(() => ({ ...io?.seam, ...(setAppState !== undefined ? { setAppState } : {}) }), [io?.seam, setAppState])
  const [phase, setPhase] = React.useState<Phase>(road !== undefined ? { kind: 'ollama' } : { kind: 'list' })
  const [listKey, setListKey] = React.useState(0)
  const ollamaRoad = React.useMemo(() => road ?? localSetupRoadOf({ ...io, ...(setAppState !== undefined ? { setAppState } : {}) }), [road, io, setAppState])
  useLayoutClaim(() => {
    frame.setOwnsEscape(phase.kind !== 'list')
    return () => frame.setOwnsEscape(false)
  }, [phase.kind, frame])
  const back = (): void => { setListKey(key => key + 1); setPhase({ kind: 'list' }) }
  const pick = ({ act, row }: SetupListPick): void => {
    if (act.kind === 'gguf') setPhase({ kind: 'checklist', pick: act.pick, title: setupPickTitle(row, act.pick) })
    else if (act.kind === 'ollama') setPhase({ kind: 'ollama' })
    else if (act.kind === 'tensorfold') {
      closeSettingsPopup()
      requestCommandDispatch('/tensorfold' + (act.repo !== undefined ? ' ' + act.repo : ''))
    } else if (act.kind === 'folder' || act.kind === 'address') setPhase({ kind: 'input', act: act.kind, said: act.kind === 'folder' ? bankMoveWords(bankFolder()) : SETUP_ADDRESS_WORDS })
    else if (act.kind === 'forget') { forgetGgufServer(act.root); back() }
    else if (act.kind === 'none') frame.setLine(act.words)
  }
  if (phase.kind === 'checklist') {
    const checklistRoad: ChecklistRoad = (ask, signal) => runGgufChecklist(phase.pick, ask, { ...seam, signal })
    return <SetupChecklist key={phase.title} road={checklistRoad} title={phase.title} width={geometry.inner} rowBudget={geometry.rowBudget} onLine={frame.setLine} onHint={frame.setHint} onBack={back} onClose={frame.close} />
  }
  if (phase.kind === 'ollama') return <LocalSetupDialog road={ollamaRoad} width={geometry.inner} rowBudget={geometry.rowBudget} onLine={frame.setLine} onHint={frame.setHint} onOwnsEscape={frame.setOwnsEscape} onClose={frame.close} />
  if (phase.kind === 'input') {
    const submit = async (text: string): Promise<string | undefined> => {
      try {
        if (phase.act === 'folder') rememberBankFolder(text)
        else frame.setLine(await connectSetupAddress(text, seam))
        back()
        return undefined
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    }
    return <SetupInput said={phase.said} placeholder={phase.act === 'folder' ? SETUP_FOLDER_PLACEHOLDER : SETUP_ADDRESS_PLACEHOLDER} width={geometry.inner} onHint={frame.setHint} onSubmit={submit} onBack={back} />
  }
  return <SetupList key={listKey} io={seam} width={geometry.inner} rowBudget={geometry.rowBudget} onLegend={frame.setHint} onLine={frame.setLine} onPick={pick} onClose={() => frame.close()} {...(io?.repo !== undefined ? { query: io.repo } : {})} />
}

export function localSetupPopupRequest(road?: LocalSetupRoad, io: LocalSetupRoadIo = {}): SettingsPopupRequest {
  return {
    view: 'localsetup',
    width: hostColumns => Math.min(LOCAL_SETUP_POPUP_WIDTH, hostColumns),
    rows: LOCAL_SETUP_POPUP_ROWS,
    line: LOCAL_SETUP_OPENING_LINE,
    hint: LOCAL_SETUP_POPUP_HINT,
    body: geometry => <LocalSetupPopupBody geometry={geometry} io={io} {...(road !== undefined ? { road } : {})} />,
  }
}

export function openLocalSetupPopup(io: LocalSetupRoadIo = {}): void {
  openSettingsPopup(localSetupPopupRequest(undefined, io))
}

export const call = async (args: string, context: LocalJSXCommandContext): Promise<LocalCommandResult> => {
  openLocalSetupPopup({ setAppState: context.setAppState, ...(args.trim() ? { repo: args.trim() } : {}) })
  return { type: 'skip' }
}
