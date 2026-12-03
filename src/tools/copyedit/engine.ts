export type CopyeditReply = { ok: true; text: string; asWritten?: string } | { ok: false; sentence: string }
export type CopyeditSample = { text: string; capped: boolean }

export interface CopyeditEngine {
  rewrite(request: { text: string; signal: AbortSignal }): Promise<CopyeditReply>
  close(): Promise<void>
}

export interface CopyeditRecipe {
  path: string
  partWords: number
  body(text: string, tokens: number): Record<string, unknown>
  read(answer: unknown): CopyeditSample | undefined
  settle(draft: string, sample: () => Promise<CopyeditSample>): Promise<CopyeditReply>
}

export interface CopyeditEngineRow {
  id: string
  label: string
  repo: string
  revision: string
  file: string
  bytes: number
  sha256: string
  kvBytesPerToken: number
  needsBuild?: number
  recipe: CopyeditRecipe
}
