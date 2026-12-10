import { ENGINE_SENTENCE, ENGINE_WORDS } from '../../models/local-engine/server/identity.js'
import { ENGINE_BACKEND_WORDS, engineCheckpointOf, ggufWords, type EngineBackend } from '../../models/local-engine/server/models.js'
import type { EngineFit, EngineFitParts, EngineModelRow, EngineServed } from '../../models/local-engine/contracts.js'
import { LLAMACPP_INSTALL_WORDS } from '../../models/local-engine/install.js'
import { engineWillRun } from '../../models/local-engine/serve.js'
import { bytesWords } from '../../models/hosting/bank.js'
import { LOCAL_MODEL_GROUP } from '../../models/roads/local/localCatalogue.js'
import { gibWords, tokensWords } from '../../models/local-server/localServerMemory.js'
import { freeMemoryGapWords } from '../../models/local-fit/index.js'
import { displayWidth } from '../theme/glyphs.js'
import { liveCount, providerNameOfGroup, type ProviderHeading } from '../../models/facts/modelPickerGroups.js'
import { helperHeadingWords } from '../../models/roads/local/helperModel.js'
import type { CardLine, CardTone } from '../model-picker/RowCard.js'
import type { ModelChoice } from '../model-picker/choice.js'

type EngineCell = { text: string; tone: CardTone }

export type EngineRowAct =
  | { phase: 'pulling'; percent?: number; words?: string }
  | { phase: 'starting'; seconds?: number }
  | { phase: 'refused'; line: string; window?: number; asked?: number; strip?: string }

type EngineInstallFacts = { state?: 'installing' | 'unavailable'; commands: readonly string[]; progress?: string; needs?: string; replaces?: string }
type EnginePortNote = { port: number; taken: number; by: string }

export type EnginePickerFacts = {
  rows: readonly EngineModelRow[]
  best?: string
  served: readonly EngineServed[]
  acts: Readonly<Record<string, EngineRowAct>>
  install?: EngineInstallFacts
  port?: EnginePortNote
  disk?: { into: string; freeBytes?: number }
  free?: { bytes: number; on: string }
  engineWords: string
}

type EngineStop = { kind: 'stop'; row: EngineModelRow }

export type EngineAct =
  | { kind: 'serve'; row: EngineModelRow; window: number }
  | EngineStop
  | { kind: 'install' }

type EnginePickerUi = {
  current?: string
  windows?: Readonly<Record<string, number>>
  confirmStop?: string
}

type EngineKeys = {
  enter?: { words: string; act: EngineAct | { kind: 'switch'; id: string } }
  window?: { rungs: readonly number[]; at: number; repo: string }
  stop?: { words: string; act: EngineStop; confirm: boolean }
  legend?: readonly string[]
}

export type EngineChoice = {
  words?: string
  state?: EngineCell
  memory?: EngineCell
  card: (width: number) => CardLine[]
  keys: EngineKeys
}

const KEY = 10
const GIB = 1024 ** 3
const STOP_WORDS = 's stops'

const seg = (text: string, tone: CardTone = 'faint', bold = false): CardLine[number] => (bold ? { text, tone, bold } : { text, tone })
const pad = (key: string): string => key.padEnd(KEY)
const tok = (window: number): string => tokensWords(window)
const gib = (value: number): string => gibWords(value * GIB)
const one = (value: number): string => value.toFixed(1).replace(/\.0$/, '')
const servingAt = (row: EngineModelRow): string => {
  const host = row.host === undefined ? '127.0.0.1' : row.host.includes(':') ? `[${row.host}]` : row.host
  return row.port === undefined ? host : `${host}:${row.port}`
}

function wrapCells(text: string, width: number): string[] {
  const out: string[] = []
  let line = ''
  const words = text.split(' ').flatMap(word => {
    const parts: string[] = []
    let rest = word
    while (displayWidth(rest) > width) {
      parts.push(rest.slice(0, width))
      rest = rest.slice(width)
    }
    return [...parts, rest]
  })
  for (const word of words) {
    const next = line === '' ? word : `${line} ${word}`
    if (displayWidth(next) <= width || line === '') line = next
    else {
      out.push(line)
      line = word
    }
  }
  if (line !== '') out.push(line)
  return out
}

function kv(key: string, value: string, width: number, tone: CardTone = 'faint'): CardLine[] {
  return wrapCells(value, Math.max(10, width - KEY)).map((text, at) => [seg(at === 0 ? pad(key) : ' '.repeat(KEY)), seg(text, tone)])
}

function willRun(lines: readonly string[], width: number, glyph?: string): CardLine[] {
  const out: CardLine[] = []
  lines.forEach((line, index) => {
    const body = glyph !== undefined && index === 0 ? `${glyph} ${line}` : line
    wrapCells(body, Math.max(10, width - KEY - 2)).forEach((text, at) => {
      out.push([seg(index === 0 && at === 0 ? pad('will run') : at === 0 ? ' '.repeat(KEY) : ' '.repeat(KEY + 2)), seg(text, 'info')])
    })
  })
  return out
}

function installNeeded(facts: EnginePickerFacts): boolean {
  return facts.install !== undefined && facts.install.state !== 'unavailable'
}

function willRunOf(facts: EnginePickerFacts, row: EngineModelRow, window: number): string[] {
  const stops = facts.served.filter(served => served.repo !== row.repo || served.window !== window).map(served => `stop ${served.name} on 127.0.0.1:${served.port}`)
  const install = installNeeded(facts) ? (facts.install?.commands ?? []) : []
  const fit = fitAt(row, window)
  return [...install, ...stops, ...engineWillRun(row, window, fit?.promptCacheGib)]
}

function engineLines(row: EngineModelRow, backend: EngineBackend | undefined, width: number, placement?: string, estimated?: { allowanceMib?: number }): CardLine[] {
  const point = engineCheckpointOf(row.repo)
  const estimateNote = estimated !== undefined ? ` (estimate · allows ${estimated.allowanceMib ?? 350} MiB for GPU context)` : ''
  const where = backend === undefined ? undefined : placement === 'gpu-cpu' ? `${ENGINE_BACKEND_WORDS[backend]} + CPU` : ENGINE_BACKEND_WORDS[backend]
  return [...kv('engine', where === undefined ? ENGINE_SENTENCE : `${ENGINE_SENTENCE} · ${where}${estimateNote}`, width), ...(point !== undefined ? kv('weights', ggufWords(point), width) : [])]
}

function fitAt(row: EngineModelRow, window: number): EngineFit | undefined {
  return row.ladder.find(rung => rung.window === window)?.fit ?? (window === row.window ? row.fit : undefined)
}

function rungsOf(row: EngineModelRow): number[] {
  const rungs = row.ladder.map(rung => rung.window)
  return rungs.length > 0 ? rungs : [row.window]
}

function strip(row: EngineModelRow, at: number, tail: string, tailTone: CardTone = 'faint'): CardLine {
  return [
    seg(pad('window')),
    ...rungsOf(row).map(window => {
      const fit = fitAt(row, window)
      const short = fit !== undefined && fit.verdict !== 'fits'
      return window === at ? seg(`[${tok(window)}] `, short ? 'amber' : 'accent', true) : seg(`${tok(window)} `, short ? 'amber' : 'faint')
    }),
    seg(`· ${tail}`, tailTone),
  ]
}

function memoryPartsWords(parts: EngineFitParts): string {
  return `weights ${one(parts.weightsGib)} + cache ${one(parts.cacheGib)} + prompt cache ${one(parts.promptCacheGib)} + runtime ${one(parts.runtimeGib)} GiB`
}

function memoryLine(fit: EngineFit | undefined, width: number): CardLine[] {
  return fit === undefined ? [] : kv('memory', memoryPartsWords(fit.parts), width)
}

function pulledPercent(row: EngineModelRow, act: EngineRowAct | undefined): number | undefined {
  if (act?.phase === 'pulling' && act.percent !== undefined) return act.percent
  if (row.downloadBytes === undefined || row.downloadBytes <= 0) return undefined
  return Math.min(99, Math.floor((row.bytesOnDisk / row.downloadBytes) * 100))
}

function isServed(row: EngineModelRow): boolean {
  return row.state === 'serving' || row.state === 'loading'
}

function modelChoice(facts: EnginePickerFacts, ui: EnginePickerUi, row: EngineModelRow, rest: boolean): ModelChoice {
  const id = `local/${row.shortName}`
  const chosen = ui.windows?.[row.repo]
  const landed = facts.acts[row.repo]
  const act = landed?.phase === 'refused' && landed.window !== undefined && chosen !== undefined && chosen !== landed.window && chosen !== landed.asked ? undefined : landed
  const unqualified = !row.qualified && row.state === 'on-disk' && act === undefined
  const note = (width: number): CardLine[] => (unqualified ? kv('note', `unqualified on ${ENGINE_WORDS}`, width) : [])
  const at = row.outside === true ? row.window : (chosen ?? (act?.phase === 'refused' && act.window !== undefined ? act.window : row.window))
  const fit = fitAt(row, at)
  const current = row.state === 'serving' && ui.current === id
  const window = { rungs: rungsOf(row), at, repo: row.repo }
  const base = { id, name: row.label, tag: '', ctx: at > 0 ? `${tok(at)} ctx` : '', group: LOCAL_MODEL_GROUP, rest }
  const projected = (tone: CardTone = fit === undefined || fit.verdict === 'fits' ? 'faint' : 'amber'): EngineCell => (unqualified ? { text: 'unqualified', tone: 'faint' } : { text: fit === undefined || fit.memoryGib <= 0 ? '' : gib(fit.memoryGib), tone })
  const portLines = (width: number): CardLine[] => (facts.port === undefined ? [] : kv('port', `${facts.port.port} · ${facts.port.taken} answers as ${facts.port.by} · Mercury remembers it`, width))
  if (act?.phase === 'pulling') {
    const percent = pulledPercent(row, act)
    return {
      ...base,
      engine: {
        state: { text: percent === undefined ? 'pulling' : `pulling ${percent}%`, tone: 'info' },
        memory: projected(),
        card: width => {
          const cells = 22
          const filled = Math.round(((percent ?? 0) / 100) * cells)
          return [
            [seg(pad('pull')), seg('█'.repeat(filled), 'info'), seg('░'.repeat(cells - filled)), seg(`  then serves at ${tok(at)} and switches`, 'secondary')],
            ...(act.words !== undefined ? kv('', act.words, width, 'secondary') : []),
            ...willRun(willRunOf(facts, row, at), width, '◐'),
          ]
        },
        keys: { stop: { words: 's stops, the download resumes next time', act: { kind: 'stop', row }, confirm: false }, legend: ['s stops, the download resumes next time', 'esc closes, it keeps pulling'] },
      },
    }
  }
  if (act?.phase === 'starting' || row.state === 'loading') {
    return {
      ...base,
      engine: {
        state: { text: 'starting', tone: 'info' },
        memory: projected(),
        card: width => willRun(willRunOf(facts, row, at).slice(-1), width, '◐'),
        keys: { stop: { words: STOP_WORDS, act: { kind: 'stop', row }, confirm: false }, legend: [STOP_WORDS, 'esc closes, it keeps starting'] },
      },
    }
  }
  if (act?.phase === 'refused') {
    return {
      ...base,
      engine: {
        state: { text: 'refused', tone: 'failure' },
        memory: projected('faint'),
        card: width => [...kv('refused', act.line, width, 'failure'), strip(row, at, act.strip ?? '←→ changes it'), ...willRun(willRunOf(facts, row, at), width)],
        keys: { enter: { words: `↵ serve at ${tok(at)} and switch`, act: { kind: 'serve', row, window: at } }, window },
      },
    }
  }
  if (row.state === 'serving' && row.outside === true) {
    return {
      ...base,
      engine: {
        state: { text: current ? 'current' : 'serving', tone: 'teal' },
        memory: projected(),
        card: width => [...kv('serving', `on ${servingAt(row)}`, width, 'secondary'), ...kv('service', `${ENGINE_WORDS} · started outside Mercury`, width), ...engineLines(row, undefined, width)],
        keys: current ? {} : { enter: { words: '↵ switch', act: { kind: 'switch', id } } },
      },
    }
  }
  if (row.state === 'serving') {
    const restart = at !== row.window
    const confirming = ui.confirmStop === row.repo
    return {
      ...base,
      engine: {
        state: { text: current ? 'current' : 'serving', tone: 'teal' },
        memory: projected(),
        card: width => [
          ...kv('serving', `on ${servingAt(row)}`, width, 'secondary'),
          ...(restart
            ? [strip(row, at, `↵ restarts it at ${tok(at)}`), ...memoryLine(fit, width), ...willRun(willRunOf(facts, row, at), width)]
            : [strip(row, at, '←→ restarts it at another window'), ...kv('service', `${ENGINE_WORDS} · ${facts.engineWords} · started by Mercury · prompt cache ${one(row.promptCacheGib)} GiB`, width)]),
          ...engineLines(
            row,
            restart ? fit?.backend : (facts.served.find(served => served.repo === row.repo)?.backend ?? fit?.backend),
            width,
            restart ? fit?.placement : (facts.served.find(served => served.repo === row.repo)?.placement ?? fit?.placement),
          ),
          ...(confirming ? kv('stop', 's again stops it · this session uses it', width, 'amber') : []),
        ],
        keys: {
          ...(restart ? { enter: { words: `↵ restart at ${tok(at)}`, act: { kind: 'serve', row, window: at } } } : current ? {} : { enter: { words: '↵ switch', act: { kind: 'switch', id } } }),
          window,
          stop: { words: STOP_WORDS, act: { kind: 'stop', row }, confirm: current },
          ...(confirming ? { legend: ['s again stops', 'esc keeps it'] } : {}),
        },
      },
    }
  }
  const pulled = row.state === 'on-disk'
  const state: EngineCell = fit?.verdict === 'too-big'
    ? { text: 'does not fit', tone: 'amber' }
    : fit?.placement === 'gpu-cpu'
      ? { text: 'GPU + CPU', tone: 'amber' }
      : fit?.cpuFallback === true
        ? { text: 'CPU · slow', tone: 'amber' }
        : pulled
          ? { text: 'on disk', tone: 'faint' }
          : { text: row.downloadBytes !== undefined ? `↓ ${bytesWords(row.downloadBytes)}` : '', tone: 'faint' }
  if (fit?.verdict === 'too-big') {
    const room = [...rungsOf(row)].reverse().find(rung => rung < at && fitAt(row, rung)?.verdict === 'fits')
    return {
      ...base,
      engine: {
        state,
        memory: projected(),
        card: width => [
          ...note(width),
          strip(row, at, `${tok(at)} needs ${gib(fit.neededGib)}, ${gib(fit.availableGib)} usable · ${room !== undefined ? `← ${tok(room)} fits` : 'no window fits this machine'}`, 'amber'),
          ...memoryLine(fit, width),
        ],
        keys: { window },
      },
    }
  }
  const pullLines = (width: number): CardLine[] =>
    pulled || facts.disk === undefined ? [] : kv('pull', `into ${facts.disk.into}${facts.disk.freeBytes !== undefined ? ` · ${bytesWords(facts.disk.freeBytes)} free on this disk` : ''}`, width)
  const tightLines = (width: number): CardLine[] =>
    fit?.tight === true && facts.free !== undefined
      ? kv('now', `${gib(fit.baseMemoryGib)} needed · ${gibWords(facts.free.bytes)} free on ${facts.free.on} · ${freeMemoryGapWords(fit.baseMemoryGib * GIB, facts.free.bytes)} · the start is refused until that much is free`, width, 'amber')
      : []
  const deviceLines = (width: number): CardLine[] =>
    fit?.placement === 'gpu-cpu'
      ? kv(
          'device',
          fit.gpuAllocatedGib !== undefined
            ? `GPU + CPU · ${gib(fit.gpuAllocatedGib)} on the card, rest on the CPU`
            : 'GPU + CPU · llama.cpp puts what fits on the card, rest on the CPU',
          width,
          'amber',
        )
      : fit?.cpuFallback === true
        ? kv('device', 'overflows the GPU · runs on the CPU (slow)', width, 'amber')
        : []
  const blocked = facts.install?.state === 'unavailable'
  const enter = installNeeded(facts) ? (pulled ? '↵ install, serve and switch' : '↵ install, pull, serve and switch') : pulled ? '↵ serve and switch' : '↵ pull, serve and switch'
  return {
    ...base,
    engine: {
      state,
      memory: projected(),
      card: width => [...note(width), strip(row, at, '←→ changes it'), ...memoryLine(fit, width), ...deviceLines(width), ...tightLines(width), ...engineLines(row, fit?.backend, width, fit?.placement, fit?.estimatedGpu === true ? { ...(fit.contextAllowanceMib !== undefined ? { allowanceMib: fit.contextAllowanceMib } : {}) } : undefined), ...pullLines(width), ...willRun(willRunOf(facts, row, at), width), ...portLines(width)],
      keys: { ...(blocked ? {} : { enter: { words: enter, act: { kind: 'serve', row, window: at } } }), window },
    },
  }
}

function installChoice(install: EngineInstallFacts): ModelChoice {
  const installing = install.state === 'installing'
  const unavailable = install.state === 'unavailable'
  return {
    id: 'engine:install',
    name: 'install llama.cpp',
    tag: '',
    ctx: '',
    group: LOCAL_MODEL_GROUP,
    action: true,
    rest: false,
    engine: {
      words: unavailable ? `${ENGINE_WORDS} needs it` : LLAMACPP_INSTALL_WORDS,
      ...(installing ? { state: { text: '◐ installing', tone: 'info' } } : unavailable ? { state: { text: 'unavailable', tone: 'sand' } } : {}),
      card: width =>
        unavailable
          ? kv('needs', install.needs ?? '', width, 'secondary')
          : [...(install.replaces !== undefined ? kv('replaces', install.replaces, width, 'amber') : []), ...willRun(install.commands, width, installing ? '◐' : undefined), ...(installing && install.progress !== undefined ? kv('fetch', install.progress, width, 'secondary') : [])],
      keys: installing ? { legend: ['esc closes, it keeps installing'] } : unavailable ? {} : { enter: { words: '↵ install', act: { kind: 'install' } } },
    },
  }
}

export function enginePickerRows(facts: EnginePickerFacts, ui: EnginePickerUi): ModelChoice[] {
  const offered = facts.rows.filter(row => row.qualified || isServed(row) || row.state === 'on-disk')
  const served = offered.filter(isServed)
  const best = offered.find(row => row.repo === facts.best && !isServed(row))
  const rest = offered.filter(row => !isServed(row) && row !== best)
  const out: ModelChoice[] = []
  if (facts.install !== undefined) out.push(installChoice(facts.install))
  for (const row of [...served, ...(best !== undefined ? [best] : [])]) out.push(modelChoice(facts, ui, row, false))
  for (const row of rest) out.push(modelChoice(facts, ui, row, row.state !== 'on-disk' && facts.acts[row.repo] === undefined))
  return out
}

export function localHeadingWithEngine(given: ProviderHeading | undefined, listed: readonly ModelChoice[], nothingServedWords: string): ProviderHeading {
  const live = liveCount(listed.filter(row => row.group === LOCAL_MODEL_GROUP && (row.engine === undefined || row.engine.state?.tone === 'teal')))
  const servers = given?.doors[0]?.door
  const helper = helperHeadingWords()
  return {
    name: given?.name ?? providerNameOfGroup(LOCAL_MODEL_GROUP),
    doors: [],
    status: [servers ?? nothingServedWords, ...(live > 0 ? [`${live} live`] : []), ...(helper !== undefined ? [helper] : [])].join(' · '),
  }
}
