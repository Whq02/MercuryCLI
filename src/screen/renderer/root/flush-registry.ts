
type FlushProbe = {
  name: string
  pending(): number
}

const probes = new Set<FlushProbe>()

export function registerFlushProbe(probe: FlushProbe): () => void {
  probes.add(probe)
  return () => {
    probes.delete(probe)
  }
}
