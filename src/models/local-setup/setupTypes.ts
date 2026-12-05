import type { LocalServerKind } from '../roads/local/localDiscovery.js'
import type { ModelTransitionReceipt } from '../catalogue/modelTransition.js'
import type { LocalServerTruth } from '../local-server/localServerTruth.js'
import { LOCAL_WINDOW_LADDER, type LocalWindowFit } from '../local-server/localWindowFit.js'
import type { KvGeometry } from '../local-server/localServerMemory.js'
import type { CompatTool } from '../roads/openaicompat/compatChatClient.js'

export const SETUP_MODEL_TAG = 'qwen3.5:9b'
export const SETUP_MODEL_ID = 'local/qwen3.5:9b'
export const SETUP_MODEL_LIBRARY = 'ollama.com/library/qwen3.5'
export const SETUP_PROVE_FILE = 'notes.txt'
export const SETUP_PROVE_PROMPT = `Read the file ${SETUP_PROVE_FILE} with the read_file tool and reply with only its first word.`
export const SETUP_PROVE_MAX_TOKENS = 2048
export const SETUP_PROVE_NO_TOOL_WORDS = "answers, but did not call the tool: Mercury's tools may not work with this model"
export const SETUP_PROVE_TOOL: CompatTool = { type: 'function', function: { name: 'read_file', description: 'Read a text file in the working folder and return its text.', parameters: { type: 'object', properties: { path: { type: 'string', description: `The file name, such as ${SETUP_PROVE_FILE}` } }, required: ['path'] } } }
export const SETUP_KEYS_LINE = '↵ run · s skip · esc stop'
export const SETUP_STOP = 'stop'
export const SETUP_CHOOSE_KEYS = '↑↓ choose · ↵ pick'
export const SETUP_TESTED_WORDS = 'the tested one'
export const SETUP_CURRENT_WORDS = 'current'
export const SETUP_SHOW_BOUND = 32
export const SETUP_WINDOW_LADDER: readonly number[] = LOCAL_WINDOW_LADDER
export const SETUP_START_WAIT_MS = 60_000
export const SETUP_START_POLL_MS = 500
export const SETUP_INSTALL_WAIT_MS = 600_000
export const SETUP_INSTALL_POLL_MS = 1_000
export const SETUP_READ_TIMEOUT_MS = 900
export const SETUP_PULL_IDLE_MS = 120_000
export const SETUP_EXEC_TIMEOUT_MS = 30 * 60_000
export const SETUP_SERVE_LOG = 'local-setup/ollama-serve.log'

export type SetupPlatform = 'darwin' | 'linux' | 'win32'
export type SetupServerKind = LocalServerKind | 'none'
export type OllamaInstallForm = 'path' | 'app' | 'brew' | 'systemd' | 'windows' | 'none'
export type InstallVia = 'brew' | 'dmg' | 'script' | 'exe'
export type SetupStepNumber = 1 | 2 | 3 | 4 | 5 | 6
export type SetupStepLabel = '1' | '2' | '2b' | '3' | '4' | '4b' | '5' | '6'
export type SetupStepKind = 'find-server' | 'find-ollama' | 'install' | 'start' | 'choose' | 'pull' | 'window' | 'prove'
export type SetupPick = { pick: string }
export type SetupConsent = 'run' | 'skip' | 'stop' | SetupPick

export interface SetupPullCandidate {
  tag: string
  sizeWords: string
  sizeBytes: number
  trainedMax: number
  geometry: KvGeometry
  tested?: boolean
  note?: string
}

export interface SetupModelRow {
  tag: string
  on: 'server' | 'pull'
  words: string
  current?: boolean
  tested?: boolean
  sizeBytes?: number
  trainedMax?: number
  fit?: { window: number; fits: boolean }
}

export interface SetupModelChoice {
  rows: SetupModelRow[]
  current?: string
  currentTag?: string
  nothingLocal: boolean
  words: string
}

export interface ExecResult {
  rc: number
  stdout: string
  stderr: string
  lastLine: string
  pid?: number
  detached?: boolean
}

export interface ExecOptions {
  detached?: boolean
  logPath?: string
  timeoutMs?: number
  cwd?: string
  env?: NodeJS.ProcessEnv
}

export interface SessionModelSlice {
  engineModel: string | null
  engineModelForSession: string | null
  pendingModelSwitch: { setting: string | null } | null
  lastModelTransition?: ModelTransitionReceipt | null
  foregroundTurnActive: boolean
}

export type SessionModelUpdater = <S extends SessionModelSlice>(prev: S) => S
export type SessionModelSetter = (updater: SessionModelUpdater) => void

export type SessionSwitchReceipt = { state: 'applied'; note?: string } | { state: 'queued' } | { state: 'no-op' } | { state: 'refused'; detail: string }

export interface SessionModelDoor {
  readonly carrier: 'in-process' | 'daemon'
  setModel(setting: string | null): Promise<SessionSwitchReceipt>
}

export interface SetupIo {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  home?: string
  configHome?: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  timeoutMs?: number
  startWaitMs?: number
  installWaitMs?: number
  pullIdleMs?: number
  which?: (name: string) => Promise<string | undefined>
  exists?: (path: string) => boolean
  realpath?: (path: string) => string | undefined
  exec?: (file: string, args: string[], opts?: ExecOptions) => Promise<ExecResult>
  totalMemoryBytes?: number
  parallelSlots?: number
  cacheType?: string
  readTruth?: () => Promise<LocalServerTruth>
  writeWindow?: (tag: string, window: number) => void
  focusedConnector?: () => SessionModelDoor
  currentModel?: () => string | null | undefined
  setAppState?: SessionModelSetter
  persist?: (setting: string) => { sentence: string }
}

export interface DetectedServer {
  kind: SetupServerKind
  models: string[]
  loaded?: string[]
  root: string
  label: string
  probed: Array<{ kind: LocalServerKind; root: string }>
  words: string
}

export interface OllamaInstallFound {
  found: OllamaInstallForm
  where: string
  looked: string[]
  words: string
}

export interface InstallPlan {
  platform: SetupPlatform
  via: InstallVia
  command: string
  says: string[]
  needsSudo: boolean
  waitsFor: string
  source: { url: string; excerpt: string }
}

export interface StartPlan {
  form: OllamaInstallForm
  command: string
  argv: string[]
  says: string[]
  needsSudo: boolean
  detached: boolean
  logPath?: string
  root: string
  waitUrl: string
  alreadyUp?: string
}

export interface StartResult {
  rc: number
  lastLine: string
  up: boolean
  version?: string
  waitedMs: number
  words: string
}

export interface PullProgress {
  status: string
  digest?: string
  completed?: number
  total?: number
  percent?: number
  line: string
}

export interface PullResult {
  skipped: boolean
  success: boolean
  lastStatus: string
  totalBytes?: number
  rows: number
  error?: string
  words: string
}

export type WindowChoice = LocalWindowFit & { tag: string }

export interface ProveTimings {
  totalMs: number
  firstByteMs?: number
  loadMs?: number
  promptTokens?: number
  promptMs?: number
  evalTokens?: number
  evalMs?: number
}

export interface ProveResult {
  model: string
  wireId: string
  server: LocalServerKind
  settled: 'applied' | 'queued' | 'no-op' | 'cancelled-pending' | 'refused' | 'unavailable'
  settledBy: 'daemon' | 'in-process' | 'none'
  settledDetail?: string
  saved: string
  ok: boolean
  toolCalled: boolean
  firstLine: string
  fault?: string
  window?: number
  timings: ProveTimings
  words: string
}

export interface SetupStepPlan {
  step: SetupStepNumber
  label: SetupStepLabel
  kind: SetupStepKind
  title: string
  found: string
  willRun: string
  needsSudo: boolean
  keys: string
  skippable: boolean
  rows?: SetupModelRow[]
  input?: string
}

export interface SetupStepResult {
  step: SetupStepNumber
  label: SetupStepLabel
  kind: SetupStepKind
  outcome: 'ran' | 'skipped' | 'failed'
  rc?: number
  lastLine: string
  detail?: DetectedServer | OllamaInstallFound | ExecResult | StartResult | PullResult | WindowChoice | ProveResult | SetupModelRow
}

export interface SetupSummary {
  ran: SetupStepLabel[]
  skipped: SetupStepLabel[]
  failed: SetupStepLabel[]
  notDone: SetupStepLabel[]
  stoppedAt?: SetupStepLabel
  reason: 'stopped' | 'finished' | 'ended'
  model?: string
  kept?: string
  ready?: ProveResult
  words: string
}

export type SetupEvent =
  | { type: 'step'; plan: SetupStepPlan }
  | { type: 'progress'; step: SetupStepNumber; label: SetupStepLabel; line: string; progress?: PullProgress }
  | { type: 'result'; result: SetupStepResult }
  | { type: 'done'; summary: SetupSummary }

export type SetupConsentFn = (plan: SetupStepPlan) => Promise<SetupConsent> | SetupConsent
