export const BURST_WINDOW_MS = 24

const listeners = new Set<(kind: string | null) => void>()

export function subscribeRoomStatusFeed(cb: (kind: string | null) => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}
