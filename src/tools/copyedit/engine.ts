export interface CopyeditRequest {
  text: string
  signal: AbortSignal
}

export type CopyeditReply = { ok: true; text: string } | { ok: false; sentence: string }

export interface CopyeditEngine {
  rewrite(request: CopyeditRequest): Promise<CopyeditReply>
  close(): Promise<void>
}

export interface CopyeditWebRow {
  kind: 'web'
  id: string
  label: string
  sentTo: string
  unavailable?(): string | undefined
  open(): CopyeditEngine
}

export interface CopyeditRecipe {
  path: string
  partWords: number
  serverArgs: readonly string[]
  body(text: string): Record<string, unknown>
  read(answer: unknown): string | undefined
  settle(draft: string, sample: () => Promise<string>): Promise<CopyeditReply>
}

export interface CopyeditLocalRow {
  kind: 'local'
  id: string
  label: string
  group: 'humanizer' | 'light'
  repo: string
  revision: string
  file: string
  bytes: number
  sha256: string
  cacheBytes: number
  needsBuild?: number
  recipe: CopyeditRecipe
}

export type CopyeditEngineRow = CopyeditLocalRow | CopyeditWebRow
