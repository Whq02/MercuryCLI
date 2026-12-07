export interface AiPlanProof {
  check(label: string, ok: boolean, detail?: string): void
  hint(words: string): void
}
