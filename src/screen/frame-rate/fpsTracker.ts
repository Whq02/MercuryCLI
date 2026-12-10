export type FpsMetrics = { averageFps: number; low1PctFps: number }

const FRAME_MS_FLOOR = 0.01
const FRAME_MS_CEILING = 60_000
const BUCKET_GROWTH = 1.01
const LOG_BUCKET_GROWTH = Math.log(BUCKET_GROWTH)
const BUCKET_COUNT = Math.ceil(Math.log(FRAME_MS_CEILING / FRAME_MS_FLOOR) / LOG_BUCKET_GROWTH) + 1

function bucketOf(durationMs: number): number {
  return Math.min(BUCKET_COUNT - 1, Math.max(0, Math.floor(Math.log(durationMs / FRAME_MS_FLOOR) / LOG_BUCKET_GROWTH)))
}

export class FpsTracker {
  private readonly buckets = new Uint32Array(BUCKET_COUNT)
  private frames = 0
  private firstRecordMs: number | null = null
  private lastRecordMs: number | null = null

  record(durationMs: number): void {
    const now = performance.now()
    this.firstRecordMs ??= now
    this.lastRecordMs = now
    this.frames++
    if (durationMs > 0) this.buckets[bucketOf(durationMs)]!++
  }

  getMetrics(): FpsMetrics | undefined {
    if (this.firstRecordMs === null || this.lastRecordMs === null) return undefined
    const seconds = (this.lastRecordMs - this.firstRecordMs) / 1000
    if (!(seconds > 0)) return undefined
    const duration = this.slowestMs(Math.ceil(this.frames / 100))
    return {
      averageFps: Math.round((this.frames / seconds) * 100) / 100,
      low1PctFps: duration > 0 ? Math.round((1000 / duration) * 100) / 100 : 0,
    }
  }

  private slowestMs(rank: number): number {
    let seen = 0
    for (let bucket = BUCKET_COUNT - 1; bucket >= 0; bucket--) {
      seen += this.buckets[bucket]!
      if (seen >= rank) return FRAME_MS_FLOOR * BUCKET_GROWTH ** (bucket + 0.5)
    }
    return 0
  }
}
