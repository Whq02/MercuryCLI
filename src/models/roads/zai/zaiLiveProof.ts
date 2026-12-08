let zaiLiveProof: { at: number; model: string } | null = null

export function zaiLiveProofState(): { at: number; model: string } | null {
  return zaiLiveProof
}

export function noteZaiLiveProof(model: string): void {
  zaiLiveProof = { at: Date.now(), model }
}
