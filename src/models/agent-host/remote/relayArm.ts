import { closeSync, readFileSync } from 'node:fs'

export type RelayLink = { readonly socketPath: string; readonly capability: string }

let armed: RelayLink | undefined

export class RelayArmRefusal extends Error {}

export function armRelay(socketPath: string | undefined, capabilityFd: string | undefined): void {
  if (socketPath === undefined && capabilityFd === undefined) return
  const fd = Number(capabilityFd)
  if (socketPath === undefined || socketPath === '' || !Number.isInteger(fd) || fd < 3) {
    throw new RelayArmRefusal('This cloud runner was started without both halves of its model relay (the socket and the capability descriptor); start it with mercury cloud agent.')
  }
  let capability: string
  try {
    capability = readFileSync(fd, 'utf8').trim()
  } finally {
    closeSync(fd)
  }
  if (capability === '') throw new RelayArmRefusal('The model relay capability descriptor was empty; start the cloud runner again with mercury cloud agent.')
  armed = { socketPath, capability }
}

export function armedRelay(): RelayLink | undefined {
  return armed
}
