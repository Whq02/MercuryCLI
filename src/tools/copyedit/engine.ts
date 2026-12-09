import type { CopyeditVoicePair } from './voice.js'

export type CopyeditReply = { ok: true; text: string; asWritten?: string } | { ok: false; sentence: string }
export type CopyeditSample = { text: string; capped: boolean }

export interface CopyeditEngine {
  rewrite(request: { text: string; signal: AbortSignal; voice?: readonly CopyeditVoicePair[] }): Promise<CopyeditReply>
  close(): Promise<void>
}

export interface CopyeditRecipe {
  path: string
  partWords: number
  instruction: string
  body(text: string, tokens: number, voice?: readonly CopyeditVoicePair[]): Record<string, unknown>
  examples(voice: readonly CopyeditVoicePair[]): string
  read(answer: unknown): CopyeditSample | undefined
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
  onGpu?: { weightsBytes: number; computeBytes: number; hostBytes: number }
  needsBuild?: number
  recipe: CopyeditRecipe
}
