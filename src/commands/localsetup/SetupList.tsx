import * as React from 'react'
import { useRef, useState } from 'react'
import { useLoad } from '../../screen/effects/effects.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { MercuryModelPicker, type ModelChoice } from '../model/picker/MercuryModelPicker.js'
import type { PickerColumns, ProviderHeading } from '../../models/facts/modelPickerGroups.js'
import type { GgufSetupIo } from '../../models/local-setup/ggufRoad.js'
import { resolveSetupIo } from '../../models/local-setup/setupIo.js'
import { readSetupAddresses, readSetupBank, readSetupHub, readSetupMachine, readSetupOllama, readSetupRunning, searchSetupHub, setupHubReading, SETUP_GROUP_NAMES, SETUP_READING_WORDS, SETUP_GROUPS, type SetupAct, type SetupGroup, type SetupGroupRead, type SetupMachine, type SetupRow } from '../../models/local-setup/setupList.js'

const SETUP_LIST_WORDS = { search: 'type to search a model or a Hugging Face repository id', searching: 'searching Hugging Face…', open: 'serve', exit: 'esc keeps your model' }
const SETUP_MACHINE_READING = 'reading this machine…'
const SEARCH_PAUSE_MS = 400

function setupColumns(rowWidth: number): PickerColumns {
  const wide = rowWidth >= 100
  const alias = Math.min(36, Math.max(20, Math.round(rowWidth * 0.3)))
  const id = 8
  const ctx = wide ? 11 : 0
  const tail = wide ? 12 : 0
  return { alias, id, state: Math.max(0, rowWidth - alias - id - ctx - tail), ctx, tail }
}

function setupChoiceOf(row: SetupRow): ModelChoice {
  const foundBy = row.foundBy !== undefined ? { foundBy: row.foundBy } : {}
  if (row.action === true) return { id: row.id, group: row.group, name: row.name, ctx: '', tag: row.tag, action: true, searchableAction: true, ...(row.enter !== '' ? { enter: row.enter } : {}), ...foundBy }
  return { id: row.id, group: row.group, name: row.name, ctx: row.ctx, tag: row.tag, cells: { id: { text: row.size }, state: { text: row.state, ...(row.dim ? { tone: 'faint' as const } : {}) }, tail: { text: row.enter !== '' && !row.dim ? '↵ ' + row.enter : '' }, dim: row.dim }, ...(row.enter !== '' ? { enter: row.enter } : {}), ...foundBy }
}

function setupHeadingOf(group: SetupGroup, read: SetupGroupRead | undefined): ProviderHeading {
  return { name: SETUP_GROUP_NAMES[group], doors: [], status: read?.heading.status ?? SETUP_READING_WORDS, ...(read?.heading.act !== undefined ? { act: read.heading.act } : {}) }
}

function setupFoldedOnOpen(groups: readonly SetupGroup[], reads: Partial<Record<SetupGroup, SetupGroupRead>>): string[] {
  return groups.filter(group => group === 'address' || (group !== 'hub' && reads[group] !== undefined && reads[group]!.rows.filter(row => row.action !== true).length === 0))
}

export type SetupListPick = { act: SetupAct; row?: SetupRow }

export function SetupList({ io, width, rowBudget, onLegend, onLine, onPick, onClose, query }: { io: GgufSetupIo; width: number; rowBudget: number; onLegend: (legend: string) => void; onLine: (line: string) => void; onPick: (pick: SetupListPick) => void; onClose: () => void; query?: string }): React.ReactNode {
  const groups = SETUP_GROUPS
  const [reads, setReads] = useState<Partial<Record<SetupGroup, SetupGroupRead>>>({})
  const [machine, setMachine] = useState<SetupMachine | undefined>(undefined)
  const searchRef = useRef<{ timer?: NodeJS.Timeout; text: string }>({ text: '' })
  const [opened, setOpened] = useState({ search: '', turn: 0 })
  const put = (group: SetupGroup, read: SetupGroupRead): void => setReads(prev => ({ ...prev, [group]: read }))
  const failed = (group: SetupGroup, error: unknown): void => put(group, { heading: { group, status: `could not be read: ${error instanceof Error ? error.message : String(error)}` }, rows: [] })
  useLoad(signal => {
    const seam = { ...io, signal }
    const read = (group: SetupGroup, run: () => Promise<SetupGroupRead>): void => {
      const lands = (): boolean => !signal.aborted && (group !== 'hub' || searchRef.current.text === '')
      void run().then(result => { if (lands()) put(group, result) }, error => { if (lands()) failed(group, error) })
    }
    read('running', () => readSetupRunning(seam))
    read('address', () => readSetupAddresses(seam))
    void readSetupMachine(seam).then(found => {
      if (signal.aborted) return
      setMachine(found)
      read('bank', () => readSetupBank(found, seam))
      read('hub', () => (query !== undefined && query !== '' ? searchSetupHub(query, found, seam) : readSetupHub(found, seam)))
      read('ollama', () => readSetupOllama(found, seam))
    }, error => { if (!signal.aborted) for (const group of ['bank', 'hub', 'ollama'] as const) failed(group, error) })
    return () => { if (searchRef.current.timer !== undefined) stopTimeout(searchRef.current.timer) }
  }, [io, query])
  const onFilter = (text: string, immediate = false): void => {
    const previous = searchRef.current
    const asked = text.trim()
    if (machine === undefined || (asked === previous.text && (!immediate || previous.timer === undefined))) return
    if (previous.timer !== undefined) stopTimeout(previous.timer)
    const search: typeof previous = { text: asked }
    searchRef.current = search
    const load = (): void => {
      search.timer = undefined
      put('hub', setupHubReading(asked))
      void (asked.length < 3 ? readSetupHub(machine, io) : searchSetupHub(asked, machine, io)).then(result => { if (searchRef.current === search) put('hub', result) }, error => { if (searchRef.current === search) failed('hub', error) })
    }
    if (immediate) load()
    else search.timer = startTimeout(load, SEARCH_PAUSE_MS)
  }
  const rows = groups.flatMap(group => reads[group]?.rows ?? [])
  const headings = Object.fromEntries(groups.map(group => [group, setupHeadingOf(group, reads[group])]))
  const current = resolveSetupIo(io).currentModel()
  const landing = rows.find(row => typeof current === 'string' && row.selects?.includes(current) === true)?.id ?? 'heading:' + groups[0]
  const select = (value: string): void => {
    const row = rows.find(known => known.id === value)
    if (row?.act.kind === 'repo') { const search = row.act.repo; onFilter(search, true); setOpened(prev => ({ search, turn: prev.turn + 1 })); return }
    if (row !== undefined) { onPick({ act: row.act, row }); return }
    if (value === 'ollama') onPick({ act: { kind: 'ollama' } })
    else if (value === 'address') onPick({ act: { kind: 'address' } })
  }
  return (
    <MercuryModelPicker
      key={opened.turn}
      initialFilter={opened.search}
      models={rows.map(setupChoiceOf)}
      headings={headings}
      onSelect={select}
      onClose={onClose}
      frame={{ width, rows: rowBudget, words: SETUP_LIST_WORDS, columns: setupColumns, groups, folded: setupFoldedOnOpen(groups, reads), landing, note: machine?.line ?? SETUP_MACHINE_READING, onLegend, onLine, onFilter }}
    />
  )
}
