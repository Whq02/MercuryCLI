export type CopyeditReply = { ok: true; text: string; asWritten?: string } | { ok: false; sentence: string }

export interface CopyeditEngine {
  rewrite(request: { text: string; signal: AbortSignal }): Promise<CopyeditReply>
  close(): Promise<void>
}

export interface CopyeditRecipe {
  path: string
  partWords: number
  body(text: string): Record<string, unknown>
  read(answer: unknown): string | undefined
  settle(draft: string, sample: () => Promise<string>): Promise<CopyeditReply>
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
