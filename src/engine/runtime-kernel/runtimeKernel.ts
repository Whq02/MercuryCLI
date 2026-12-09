
import { createHash } from 'node:crypto'

interface RuntimeKernelCapabilities {
  hash: boolean
  text: boolean
  search: boolean
  process: boolean
  pty: boolean
  notes: Record<string, string>
}

interface HashKernel {
  id: string
  sha256Hex(data: string | Uint8Array): string
}

interface RuntimeKernel {
  capabilities(): RuntimeKernelCapabilities
  hash: HashKernel
}


const nodeCryptoHash: HashKernel = {
  id: 'node:crypto',
  sha256Hex(data: string | Uint8Array): string {
    const h = createHash('sha256')
    if (typeof data === 'string') h.update(data, 'utf8')
    else h.update(data)
    return h.digest('hex')
  },
}


const kernel: RuntimeKernel = {
  capabilities: () => ({
    hash: true,
    text: false,
    search: false,
    process: false,
    pty: false,
    notes: {
      text: 'owned Mercury Cell Layout (src/screen/renderer/layout/cellLayout.ts) — FLUX-owned surface',
      search: 'vendored ripgrep binary (BUILD-NOTES.md) — native behind one seam',
      process: 'daemon/ownerWatch.ts ps-based tokens — reconcile-frequency, no payoff measured',
      pty: 'no runtime PTY allocation exists (test harnesses are out-of-process)',
    },
  }),
  hash: nodeCryptoHash,
}

export function runtimeKernel(): RuntimeKernel {
  return kernel
}
