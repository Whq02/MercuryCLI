import { isLocalModelId, localWireId, LOCAL_MODEL_PREFIX, localModelIdOf } from '../roads/local/localCatalogue.js'
import { cachedLocalModels, refreshLocalDiscovery, type LocalServerKind } from '../roads/local/localDiscovery.js'
import { decideLocalWindow, localWindowSettingOf } from '../roads/local/localWindow.js'
import { settleModelSelection, type SettledSelection } from '../catalogue/modelTransition.js'
import { gbWords, gibWords, tokensWords, type KvGeometry } from '../local-server/localServerMemory.js'
import { parseOllamaTags, readLocalMachineTruth, type LocalServerTruth } from '../local-server/localServerTruth.js'
import { fitLocalWindowOn } from '../local-server/localWindowFit.js'
import { cappedLocalWindowFit } from '../roads/local/localWindow.js'
import { parallelSlotsSetting, currentSessionModel, num, readJson, rec, resolveSetupIo, str, type ResolvedSetupIo } from './setupIo.js'
import { getFocusedSessionConnector } from '../../engine/connector/focusedConnector.js'
import { persistModelChoice } from '../../commands/model/persistModelChoice.js'
import { SETUP_READ_TIMEOUT_MS, SETUP_CHOOSE_KEYS, SETUP_CURRENT_WORDS, SETUP_MODEL_LIBRARY, SETUP_MODEL_TAG, SETUP_SHOW_BOUND, type DetectedServer, type LocalSelection, type SessionModelDoor, type SessionModelSlice, type SessionSwitchReceipt, type SetupIo, type SetupModelChoice, type SetupModelRow, type SetupPullCandidate } from './setupTypes.js'
import { localFetch } from '../roads/local/localFetch.js'

const QWEN35_TRAINED_MAX = 262_144

function qwen35(blockCount: number, attentionLayers: number, kvHeadsPerLayer: number): KvGeometry {
  return { kvHeads: attentionLayers * kvHeadsPerLayer, keyLength: 256, valueLength: 256, attentionLayers, blockCount }
}

const SETUP_PULL_CANDIDATES: readonly SetupPullCandidate[] = [
  { tag: 'qwen3.5:0.8b', sizeWords: '1.2 GB', sizeBytes: 1.2e9, trainedMax: QWEN35_TRAINED_MAX, geometry: qwen35(24, 6, 2) },
  { tag: 'qwen3.5:2b', sizeWords: '3.1 GB', sizeBytes: 3.1e9, trainedMax: QWEN35_TRAINED_MAX, geometry: qwen35(24, 6, 2) },
  { tag: 'qwen3.5:4b', sizeWords: '4.0 GB', sizeBytes: 4e9, trainedMax: QWEN35_TRAINED_MAX, geometry: qwen35(32, 8, 4) },
  { tag: SETUP_MODEL_TAG, sizeWords: '7.6 GB', sizeBytes: 7.6e9, trainedMax: QWEN35_TRAINED_MAX, geometry: qwen35(32, 8, 4) },
  { tag: 'qwen3.5:27b', sizeWords: '20 GB', sizeBytes: 20e9, trainedMax: QWEN35_TRAINED_MAX, geometry: qwen35(64, 16, 4) },
  { tag: 'qwen3.5:35b', sizeWords: '22 GB', sizeBytes: 22e9, trainedMax: QWEN35_TRAINED_MAX, geometry: qwen35(40, 10, 2) },
  { tag: 'qwen3.6:35b-a3b-coding', sizeWords: '24 GB', sizeBytes: 24e9, trainedMax: QWEN35_TRAINED_MAX, geometry: qwen35(41, 10, 2), note: '35B-A3B MoE · 3B active · coding' },
  { tag: 'qwen3.5:122b', sizeWords: '81 GB', sizeBytes: 81e9, trainedMax: QWEN35_TRAINED_MAX, geometry: qwen35(48, 12, 2) },
]

export function pullCandidateOf(tag: string): SetupPullCandidate | undefined {
  return SETUP_PULL_CANDIDATES.find(c => c.tag === tag)
}

function currentWireTag(model: string | null | undefined): string | undefined {
  if (model === null || model === undefined || !isLocalModelId(model)) return undefined
  return localWireId(model)
}

function pullRowWords(candidate: SetupPullCandidate, fit: { window: number; fits: boolean }): string {
  return `pull ${candidate.sizeWords} · ${fit.fits ? `fits · ${tokensWords(fit.window)}` : 'does not fit'}${candidate.note !== undefined ? ` · ${candidate.note}` : ''}`
}

export function otherServerChoice(server: Pick<DetectedServer, 'models' | 'loaded' | 'label' | 'root'>, current: string | null | undefined): SetupModelChoice {
  const loaded = new Set(server.loaded ?? [])
  const serverRows: SetupModelRow[] = server.models.map(tag => ({ tag, on: 'server', words: loaded.has(tag) ? 'on the server · loaded now' : 'on the server' }))
  const currentTag = currentWireTag(current)
  const nothingLocal = currentTag === undefined
  const rows = markRows(serverRows, currentTag)
  const session = current === undefined || current === null ? 'no local model is set up yet' : currentTag === undefined ? `no local model is set up yet (the session is on ${current})` : rows.some(r => r.current === true) ? `the session is on ${current}` : `the session is on ${current}, not on this server`
  return {
    rows,
    ...(current !== undefined && current !== null ? { current } : {}),
    ...(currentTag !== undefined ? { currentTag } : {}),
    nothingLocal,
    words: `${server.label} at ${server.root} lists ${server.models.length} models (the loaded one first) · ${session} · nothing is pre-chosen · the window is sized by the product when the model loads`,
  }
}

function serverRowWords(sizeBytes: number | undefined, trainedMax: number | undefined): string {
  const parts = ['on the server']
  if (sizeBytes !== undefined) parts.push(gbWords(sizeBytes))
  if (trainedMax !== undefined) parts.push(`trained ${tokensWords(trainedMax)}`)
  return parts.join(' · ')
}

function pullCandidateRows(truth: LocalServerTruth, listed: ReadonlySet<string>, slots?: number, candidates: readonly SetupPullCandidate[] = SETUP_PULL_CANDIDATES): SetupModelRow[] {
  const rows: SetupModelRow[] = []
  for (const candidate of candidates) {
    if (listed.has(candidate.tag)) continue
    const fit = cappedLocalWindowFit(fitLocalWindowOn(truth, { name: candidate.tag, weightsBytes: candidate.sizeBytes, geometry: candidate.geometry, trainedMax: candidate.trainedMax }, slots))
    const summary = { window: fit.window, fits: fit.fits }
    rows.push({ tag: candidate.tag, on: 'pull', words: pullRowWords(candidate, summary), sizeBytes: candidate.sizeBytes, trainedMax: candidate.trainedMax, fit: summary })
  }
  return rows
}

function markRows(rows: SetupModelRow[], currentTag: string | undefined): SetupModelRow[] {
  return rows.map(row => {
    const current = currentTag !== undefined && row.tag === currentTag
    return current ? { ...row, words: `${row.words} · ${SETUP_CURRENT_WORDS}`, current: true } : row
  })
}

export function chooseKeysLine(current: string | undefined): string {
  return current !== undefined ? `${SETUP_CHOOSE_KEYS} · esc keeps ${current}` : `${SETUP_CHOOSE_KEYS} · esc stop`
}

function choiceWords(label: string, root: string, rows: SetupModelRow[], truth: LocalServerTruth, current: string | undefined, currentTag: string | undefined): string {
  const onServer = rows.filter(r => r.on === 'server').length
  const listedWords = onServer === 0 ? `${label} at ${root} lists no model` : `${label} at ${root} lists ${onServer} model${onServer === 1 ? '' : 's'}`
  const box = `pulls sized for this box: ${gibWords(truth.machine.usableMemoryBytes)} usable of ${gibWords(truth.machine.totalMemoryBytes)} (${SETUP_MODEL_LIBRARY})`
  const session =
    current === undefined
      ? `no local model is set up yet`
      : currentTag === undefined
        ? `no local model is set up yet (the session is on ${current})`
        : rows.some(r => r.current === true && r.on === 'server')
          ? `the session is on ${current}`
          : `the session is on ${current}, not on this server`
  return `${listedWords} · ${session} · nothing is pre-chosen · ${box}`
}

export async function readModelChoice(root: string, label: string, seam: SetupIo = {}): Promise<SetupModelChoice> {
  const io = resolveSetupIo(seam)
  const tags = await readJson(io, `${root}/api/tags`)
  const listed = tags === undefined ? [] : parseOllamaTags(tags)
  const truth = await readLocalMachineTruth({ env: io.env }, 'ollama')
  const serverRows: SetupModelRow[] = []
  for (const model of listed.slice(0, SETUP_SHOW_BOUND)) {
    let trainedMax = model.trainedContext
    if (trainedMax === undefined) {
      const show = rec(await readJson(io, `${root}/api/show`, { model: model.name }))
      const info = rec(show?.model_info)
      const arch = info ? str(info['general.architecture']) : undefined
      trainedMax = info && arch ? num(info[`${arch}.context_length`]) : undefined
    }
    serverRows.push({ tag: model.name, on: 'server', words: serverRowWords(model.sizeBytes, trainedMax), ...(model.sizeBytes !== undefined ? { sizeBytes: model.sizeBytes } : {}), ...(trainedMax !== undefined ? { trainedMax } : {}) })
  }
  const names = new Set(listed.map(m => m.name))
  const current = currentSessionModel()
  const currentTag = currentWireTag(current)
  const nothingLocal = currentTag === undefined
  const rows = markRows([...serverRows, ...pullCandidateRows(truth, names, parallelSlotsSetting())], currentTag)
  return {
    rows,
    ...(current !== undefined ? { current } : {}),
    ...(currentTag !== undefined ? { currentTag } : {}),
    nothingLocal,
    words: choiceWords(label, root, rows, truth, current, currentTag),
  }
}

export function setupModelIdOf(tag: string, server?: LocalServerKind): string {
  const listing = cachedLocalModels().filter(m => m.id.toLowerCase() === tag.toLowerCase())
  const collides = listing.length > 1
  return collides && server !== undefined ? `${LOCAL_MODEL_PREFIX}${server}/${tag}` : `${LOCAL_MODEL_PREFIX}${tag}`
}

type SessionSwitch = Pick<LocalSelection, 'settled' | 'settledBy' | 'settledDetail'>

async function switchSessionModel(model: string, io: Pick<ResolvedSetupIo, 'setAppState'>): Promise<SessionSwitch> {
  let focused: SessionModelDoor | undefined
  try {
    focused = getFocusedSessionConnector()
  } catch (error) {
    return { settled: 'refused', settledBy: 'none', settledDetail: `no session door: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (focused.carrier === 'daemon') {
    let receipt: SessionSwitchReceipt
    try {
      receipt = await focused.setModel(model)
    } catch (error) {
      return { settled: 'refused', settledBy: 'daemon', settledDetail: error instanceof Error ? error.message : String(error) }
    }
    if (receipt.state === 'refused') return { settled: 'refused', settledBy: 'daemon', settledDetail: receipt.detail }
    return { settled: receipt.state, settledBy: 'daemon', ...(receipt.state === 'applied' && receipt.note !== undefined ? { settledDetail: receipt.note } : {}) }
  }
  if (!io.setAppState) return { settled: 'unavailable', settledBy: 'none', settledDetail: 'the in-process engine has no state setter here' }
  let landed: SettledSelection = { kind: 'no-op', patch: null, receipt: null }
  io.setAppState(<S extends SessionModelSlice>(prev: S): S => {
    landed = settleModelSelection(prev, model, { turnActive: prev.foregroundTurnActive || prev.pendingModelSwitch !== null })
    return landed.patch ? { ...prev, ...landed.patch } : prev
  })
  return { settled: landed.kind, settledBy: 'in-process' }
}

export async function pickLocalModel(tag: string, seam: SetupIo & { root: string; server: LocalServerKind }): Promise<LocalSelection> {
  const io = resolveSetupIo(seam)
  await refreshLocalDiscovery({ force: true, env: io.env, fetchImpl: localFetch, timeoutMs: SETUP_READ_TIMEOUT_MS, ...(io.signal !== undefined ? { signal: io.signal } : {}) })
  const baseUrl = seam.root.replace(/\/+$/, '') + '/v1'
  const record = cachedLocalModels().find(m => m.id === tag && m.server === seam.server && m.baseUrl === baseUrl)
  const model = localModelIdOf(record ?? { id: tag, server: seam.server, baseUrl })
  const switched = await switchSessionModel(model, io)
  const saved = switched.settled === 'refused' ? '' : persistModelChoice(model).sentence
  const window = record?.server === 'ollama' ? decideLocalWindow(record, 64, localWindowSettingOf(record)).window : record?.contextWindow?.tokens
  const ok = switched.settled !== 'refused'
  const words = ok ? [model, window !== undefined ? tokensWords(window) + ' window' : undefined, switched.settledDetail].filter(Boolean).join(' · ') : switched.settledDetail ?? model
  return { model, wireId: tag, server: seam.server, ...switched, saved, ok, ...(window !== undefined ? { window } : {}), words }
}
