import type { UUID } from 'node:crypto'
import type { PersistedWorktreeSession } from './transcriptEntries.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { keysOf } from '../../platform/primitives/entriesOf.js'

export type SessionMetaFields = {
  customTitle?: string
  tag?: string
  agentName?: string
  agentColor?: string
  agentSetting?: string
  brief?: string
  briefAdd?: string
  lastPrompt?: string
  mode?: string
  advisor?: boolean
  swarm?: boolean
  codeMode?: boolean
  model?: string
  modelSignOuts?: number
  worktreeSession?: PersistedWorktreeSession | null
  prNumber?: number
  prUrl?: string
  prRepository?: string
}

const scalarFields = [
  ['last-prompt', 'lastPrompt', 'lastPrompt'],
  ['custom-title', 'customTitle', 'customTitle'],
  ['tag', 'tag', 'tag'],
  ['agent-name', 'agentName', 'agentName'],
  ['agent-color', 'agentColor', 'agentColor'],
  ['agent-setting', 'agentSetting', 'agentSetting'],
  ['mode', 'mode', 'mode'],
  ['advisor-switch', 'on', 'advisor'],
  ['swarm-switch', 'on', 'swarm'],
  ['code-mode', 'on', 'codeMode'],
  ['model', 'model', 'model'],
  ['worktree-state', 'worktreeSession', 'worktreeSession'],
] as const

const briefRows = { brief: 'session-brief', briefAdd: 'session-brief-add' } as const
type BriefField = keyof typeof briefRows

export class SessionMeta {
  fields: SessionMetaFields = {}
  private owedBriefs = new Set<BriefField>()

  constructor(private readonly io: {
    currentId: () => UUID
    currentFile: () => string | null
    append: (path: string, entry: Record<string, unknown>) => void
    tail: (path: string) => string
  }) {}

  write(entry: Record<string, unknown>, path: string): void {
    this.io.append(path, entry)
    if (entry.sessionId !== this.io.currentId()) return
    if (entry.type === 'pr-link') {
      this.fields.prNumber = entry.prNumber as number
      this.fields.prUrl = entry.prUrl as string
      this.fields.prRepository = entry.prRepository as string
      return
    }
    const field = scalarFields.find(([kind]) => kind === entry.type)
    if (field) (this.fields as Record<string, unknown>)[field[2]] = entry[field[1]]
  }

  restore(meta: Omit<SessionMetaFields, 'lastPrompt'>): void {
    const current = this.fields
    if (meta.customTitle) current.customTitle ??= meta.customTitle
    if (meta.tag !== undefined) current.tag = meta.tag || undefined
    for (const key of ['agentName', 'agentColor', 'agentSetting', 'mode', 'model', 'prUrl', 'prRepository'] as const) {
      if (meta[key]) (current as Record<string, unknown>)[key] = meta[key]
    }
    if (meta.model) current.modelSignOuts = meta.modelSignOuts
    for (const key of ['advisor', 'swarm', 'codeMode', 'worktreeSession', 'prNumber', 'brief', 'briefAdd'] as const) {
      if (meta[key] !== undefined) (current as Record<string, unknown>)[key] = meta[key]
    }
  }

  clear(): void {
    this.fields = {}
    this.owedBriefs.clear()
  }

  setBrief(field: BriefField, text: string | null): void {
    if (text === null) {
      delete this.fields[field]
      this.owedBriefs.add(field)
    } else if (this.fields[field] !== text) {
      this.fields[field] = text
      this.owedBriefs.add(field)
    }
    this.writeOwedBriefs()
  }

  oweBriefs(): void {
    for (const field of keysOf(briefRows)) {
      if (this.fields[field] !== undefined) this.owedBriefs.add(field)
    }
  }

  private writeOwedBriefs(): void {
    const path = this.io.currentFile()
    const sessionId = this.io.currentId()
    if (!path || !sessionId) return
    for (const field of this.owedBriefs) this.io.append(path, { type: briefRows[field], [field]: this.fields[field] ?? null, sessionId })
    this.owedBriefs.clear()
  }

  cache<K extends keyof SessionMetaFields>(key: K, value: SessionMetaFields[K]): void {
    this.fields[key] = value
  }

  saveModel(model: string, signOuts: number | undefined): void {
    if (!model || (this.fields.model === model && this.fields.modelSignOuts === signOuts)) return
    this.fields.model = model
    this.fields.modelSignOuts = signOuts
    const path = this.io.currentFile()
    if (path) this.io.append(path, { type: 'model', model, ...(signOuts !== undefined ? { signOuts } : {}), sessionId: this.io.currentId() })
  }

  saveCached(kind: 'advisor-switch' | 'swarm-switch' | 'code-mode' | 'worktree-state', value: unknown): void {
    const field = scalarFields.find(([type]) => type === kind)!
    ;(this.fields as Record<string, unknown>)[field[2]] = value
    const path = this.io.currentFile()
    if (path) this.io.append(path, { type: kind, [field[1]]: value, sessionId: this.io.currentId() })
  }

  restamp(skipTitleRefresh = false): void {
    const path = this.io.currentFile()
    const sessionId = this.io.currentId()
    if (!path || !sessionId) return
    const fresh = new Map<string, string>()
    for (const line of this.io.tail(path).split('\n')) {
      try {
        const record = JSON.parse(line)
        if (record.payload?.kind !== 'session-meta') continue
        const { metaKind, fields } = record.payload
        const key = metaKind === 'custom-title' ? 'customTitle' : metaKind === 'tag' ? 'tag' : undefined
        if (key && typeof fields?.[key] === 'string') fresh.set(key, fields[key])
      } catch (error) { passedOver(error) }
    }
    if (!skipTitleRefresh && fresh.has('customTitle')) this.fields.customTitle = fresh.get('customTitle') || undefined
    if (fresh.has('tag')) this.fields.tag = fresh.get('tag') || undefined
    for (const [type, key, field] of scalarFields) {
      const value = this.fields[field]
      const present = field === 'advisor' || field === 'swarm' || field === 'codeMode' || field === 'worktreeSession' ? value !== undefined : Boolean(value)
      if (present) this.io.append(path, { type, [key]: value, ...(type === 'model' && this.fields.modelSignOuts !== undefined ? { signOuts: this.fields.modelSignOuts } : {}), sessionId })
    }
    const { prNumber, prUrl, prRepository } = this.fields
    if (prNumber !== undefined && prUrl && prRepository) {
      this.io.append(path, { type: 'pr-link', sessionId, prNumber, prUrl, prRepository, timestamp: new Date().toISOString() })
    }
    this.writeOwedBriefs()
  }
}

export const SESSION_META_COMPAT_FIELDS = {
  currentSessionTag: 'tag',
  currentSessionTitle: 'customTitle',
  currentSessionAgentName: 'agentName',
  currentSessionAgentColor: 'agentColor',
  currentSessionLastPrompt: 'lastPrompt',
  currentSessionAgentSetting: 'agentSetting',
  currentSessionMode: 'mode',
  currentSessionAdvisor: 'advisor',
  currentSessionSwarm: 'swarm',
  currentSessionCodeMode: 'codeMode',
  currentSessionModel: 'model',
  currentSessionWorktree: 'worktreeSession',
  currentSessionPrNumber: 'prNumber',
  currentSessionPrUrl: 'prUrl',
  currentSessionPrRepository: 'prRepository',
} as const
