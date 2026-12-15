
type ContaminationReason =
  | 'selection-overlay'
  | 'search-overlay'
  | 'undelivered'
  | 'blank-reset'
  | 'self-heal'
  | 'force-redraw'
  | 'stderr-leak'
  | 'overlay-unmount'
  | 'takeover'

export class FrameLedger {
  private frameSeq = 0
  private frontFrameSeq = 0
  private deliveredSeq = 0
  private contamination: ContaminationReason | null = null
  commitFrame(changed = true): void {
    if (!changed) {
      return
    }
    this.frontFrameSeq = ++this.frameSeq
  }

  settle(delivered: boolean, contaminate: ContaminationReason | null): void {
    if (delivered) this.deliveredSeq = this.frontFrameSeq
    this.contamination = contaminate ?? (delivered ? null : 'undelivered')
  }

  syncAfterDeliberateReset(): void {
    this.frontFrameSeq = this.deliveredSeq
  }

  contaminate(reason: ContaminationReason): void {
    this.contamination = reason
  }

  isContaminated(): boolean {
    return this.contamination !== null
  }

  contaminationReason(): ContaminationReason | null {
    return this.contamination
  }

  frontSeq(): number {
    return this.frontFrameSeq
  }

  deliveredGeneration(): number {
    return this.deliveredSeq
  }
}
