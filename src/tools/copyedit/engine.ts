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
