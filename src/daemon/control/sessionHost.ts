import type { PeerProcess } from '../../platform/processes/operatorCaller.js'

const hosts = new Map<string, PeerProcess>()

export function pinSessionHost(sessionId: string, host: PeerProcess): void {
  hosts.set(sessionId, host)
}

export function sessionHostOf(sessionId: string): PeerProcess | undefined {
  return hosts.get(sessionId)
}
