import { dirname } from 'node:path'
import { bytesWords, shortFolder } from '../../models/hosting/bank.js'
import { gibWords } from '../../models/local-server/localServerMemory.js'
import { START_REFUSED_WORDS, freeMemoryGapWords, localStartShort } from '../../models/local-fit/index.js'
import { copyeditFilePath } from '../../tools/copyedit/engines/local/files.js'
import { displayWidth, padTo } from '../theme/glyphs.js'
import type { CopyeditFacts, CopyeditRowFacts } from './copyeditFacts.js'

interface CopyeditCell {
  text: string
  tone: 'faint' | 'warn' | 'info'
}

export const COPYEDIT_WORDS = {
  local: 'Copyedit rewrites your text on this machine.',
  slow: 'No GPU on this machine can hold an engine: a rewrite will be slow here.',
  nothingFits: 'No engine fits the memory of this machine.',
  unreadGpu: "Mercury cannot read this machine's GPU, and a rewrite on the processor alone is slow.",
  paraphrase: "For this machine there is /paraphrase, which sends your text to Scribbr's site to rewrite it: enable paraphrase in /extensions (press space on paraphrase), then use /paraphrase.",
  off: 'Off',
  offWords: 'turn Copyedit off',
  footer: '↑↓ select · ↵ pick · esc closes',
  askFooter: '↵ downloads · esc goes back',
  busyFooter: 'esc stops',
} as const

const STATE_WORDS = { ready: 'downloaded', unchecked: 'in the Bank', absent: 'not downloaded' } as const
const GAP = 2
const DROP_ORDER = ['needs', 'size', 'best'] as const

export function copyeditReadFailure(error: string): string {
  return `Copyedit could not read its engines here (${error.replace(/[.\s]+$/, '')}): Escape closes this, and /copyedit tries again.`
}

export function copyeditMachineWords(facts: CopyeditFacts): string {
  const est = facts.machine.gpuEstimated === true ? ` est. (allows ${Math.round((facts.machine.gpuContextAllowanceBytes ?? 350 * 1024 ** 2) / (1024 ** 2))} MiB context)` : ''
  const gpu = facts.machine.gpuUsableBytes !== undefined && facts.machine.gpuUsableBytes !== facts.machine.usableBytes ? ` · ${gibWords(facts.machine.gpuUsableBytes)} GPU${est}` : ''
  return `${gibWords(facts.machine.ramBytes)} memory${gpu} · ${gibWords(facts.machine.usableBytes)} for a model`
}

export function copyeditStateWords(facts: CopyeditFacts): string {
  if (facts.on === undefined) return 'Copyedit is off'
  return `Copyedit is on · ${facts.rows.find(candidate => candidate.row.id === facts.on)?.row.label ?? facts.on}`
}

export function copyeditAdvice(facts: CopyeditFacts): string[] {
  if (facts.rows.some(candidate => candidate.best)) return []
  const smallest = facts.rows.findLast(candidate => candidate.fit.fits)
  if (smallest === undefined) return [COPYEDIT_WORDS.nothingFits, COPYEDIT_WORDS.paraphrase]
  if (facts.machine.gpuState === 'unreadable' || (facts.machine.gpuState === undefined && facts.machine.gpuBytes === undefined)) return [COPYEDIT_WORDS.unreadGpu, COPYEDIT_WORDS.paraphrase]
  if (facts.slow) return [COPYEDIT_WORDS.slow, COPYEDIT_WORDS.paraphrase]
  return [COPYEDIT_WORDS.paraphrase]
}

export function copyeditLabelWidth(facts: CopyeditFacts): number {
  return Math.max(displayWidth(COPYEDIT_WORDS.off), ...facts.rows.map(candidate => displayWidth(candidate.row.label))) + GAP
}

export function copyeditCells(facts: CopyeditFacts, row: CopyeditRowFacts, width: number): CopyeditCell[] {
  const sizes = facts.rows.map(candidate => bytesWords(candidate.row.bytes))
  const needs = facts.rows.map(candidate => `needs ${gibWords(candidate.fit.neededBytes)}`)
  const fitText = (candidate: CopyeditRowFacts): string => {
    if (!candidate.fit.fits) return 'does not fit'
    const short = copyeditShortBytes(facts, candidate)
    return short !== undefined ? `free ${gibWords(short)}` : candidate.fit.placement === 'gpu-cpu' ? 'GPU + CPU' : candidate.fit.onCpu ? 'CPU · slow' : 'fits'
  }
  const widest = (words: readonly string[]): number => Math.max(...words.map(displayWidth)) + GAP
  const cells: Array<CopyeditCell & { key: string; width: number }> = [
    { key: 'size', text: bytesWords(row.row.bytes), tone: 'faint', width: widest(sizes) },
    { key: 'needs', text: `needs ${gibWords(row.fit.neededBytes)}`, tone: 'faint', width: widest(needs) },
    { key: 'fit', text: fitText(row), tone: fitText(row) === 'fits' ? 'faint' : 'warn', width: widest(['does not fit', 'CPU · slow', 'GPU + CPU', ...facts.rows.map(fitText)]) },
    { key: 'state', text: STATE_WORDS[row.place.state], tone: 'faint', width: widest(Object.values(STATE_WORDS)) },
    { key: 'best', text: row.best ? 'best fit' : '', tone: 'info', width: displayWidth('best fit') },
  ]
  for (const drop of DROP_ORDER) {
    if (cells.reduce((sum, cell) => sum + cell.width, 0) <= width) break
    cells.splice(cells.findIndex(cell => cell.key === drop), 1)
  }
  return cells.map(cell => ({ text: padTo(cell.text, cell.width), tone: cell.tone }))
}

function copyeditFolder(row: CopyeditRowFacts): string {
  return dirname(copyeditFilePath(row.row, row.place.folder))
}

export function copyeditCard(facts: CopyeditFacts, row: CopyeditRowFacts): string {
  if (!row.fit.fits) return `needs ${gibWords(row.fit.neededBytes)}, and this machine can give a model ${gibWords(facts.machine.usableBytes)}`
  const cpuNote = row.fit.placement === 'gpu-cpu' ? 'runs partly on the GPU and partly on the CPU · ' : row.fit.onCpu ? 'runs on the CPU (slow) · ' : ''
  if (row.place.state === 'absent') return `${cpuNote}↵ downloads ${bytesWords(row.row.bytes)} to ${shortFolder(copyeditFolder(row))}, then turns Copyedit on`
  if (row.place.state === 'unchecked') return `${cpuNote}↵ checks the file, with no download, and turns Copyedit on if it is the engine's`
  return facts.on === row.row.id ? `${cpuNote}this session's engine` : `${cpuNote}↵ turns Copyedit on with this engine`
}

function copyeditShortBytes(facts: CopyeditFacts, row: CopyeditRowFacts): number | undefined {
  if (!row.fit.fits || facts.on === row.row.id || facts.available === undefined || !localStartShort({ needBytes: row.fit.neededBytes, onDiscreteCard: false }, facts.available)) return undefined
  return row.fit.neededBytes - facts.available
}

export function copyeditMemoryHint(facts: CopyeditFacts, row: CopyeditRowFacts): string | undefined {
  if (copyeditShortBytes(facts, row) === undefined) return undefined
  return `needs ${gibWords(row.fit.neededBytes)} free and ${gibWords(facts.available!)} is free right now (${freeMemoryGapWords(row.fit.neededBytes, facts.available!)}): ${START_REFUSED_WORDS} — close other apps before a rewrite`
}

export function copyeditAskWords(facts: CopyeditFacts, row: CopyeditRowFacts): string {
  const what = `${row.row.label}, ${bytesWords(row.row.bytes)}, to ${copyeditFolder(row)}`
  return facts.disconnected === undefined ? `Download ${what}?` : `The Bank at ${facts.disconnected} is not connected: download ${what} instead?`
}

export function copyeditLanding(facts: CopyeditFacts): number {
  const at = (id: string | undefined): number => (id === undefined ? -1 : facts.rows.findIndex(candidate => candidate.row.id === id))
  return [at(facts.on), at(facts.remembered), facts.rows.findIndex(candidate => candidate.best), facts.rows.findLastIndex(candidate => candidate.fit.fits)].find(index => index >= 0) ?? 0
}
