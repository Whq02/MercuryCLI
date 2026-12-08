import { closeSync, readSync } from 'node:fs'

export type RelayLink = { readonly socketPath: string; readonly capability: string }

const CAPABILITY_LINE_BYTES = 256

let armed: RelayLink | undefined

export class RelayArmRefusal extends Error {}

function capabilityLine(fd: number): string {
  const line = Buffer.alloc(CAPABILITY_LINE_BYTES)
  let length = 0
  while (length < line.length) {
    const read = readSync(fd, line, length, line.length - length, null)
    if (read === 0) break
    length += read
    if (line.subarray(0, length).includes(0x0a)) break
  }
  return line.subarray(0, length).toString('utf8').split('\n', 1)[0]!.trim()
}

export function armRelay(socketPath: string | undefined, capabilityFd: string | undefined): void {
  if (socketPath === undefined && capabilityFd === undefined) return
  const fd = Number(capabilityFd)
  if (socketPath === undefined || socketPath === '' || !Number.isInteger(fd) || fd < 3) {
    throw new RelayArmRefusal('This cloud runner was started without both halves of its model relay (the socket and the capability descriptor); start it with mercury cloud agent.')
  }
  let capability: string
  try {
    capability = capabilityLine(fd)
  } finally {
    closeSync(fd)
  }
  if (capability === '') throw new RelayArmRefusal('The model relay capability descriptor was empty; start the cloud runner again with mercury cloud agent.')
  armed = { socketPath, capability }
}

export function armedRelay(): RelayLink | undefined {
  return armed
}
