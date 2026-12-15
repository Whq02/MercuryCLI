
import { createHash } from 'node:crypto'

interface HashKernel {
  sha256Hex(data: string | Uint8Array): string
}

interface RuntimeKernel {
  hash: HashKernel
}


const nodeCryptoHash: HashKernel = {
  sha256Hex(data: string | Uint8Array): string {
    const h = createHash('sha256')
    if (typeof data === 'string') h.update(data, 'utf8')
    else h.update(data)
    return h.digest('hex')
  },
}


const kernel: RuntimeKernel = {
  hash: nodeCryptoHash,
}

export function runtimeKernel(): RuntimeKernel {
  return kernel
}
