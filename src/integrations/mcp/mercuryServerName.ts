import { flagEnabled } from '../../platform/substrate/flagRegistry.js'

export const MERCURY_SERVER_NAME = 'mercury'

const MERCURY_SERVER_ENV = 'MERCURY_COORDINATION_MCP'

export function isMercuryServerEnabled(): boolean {
  return flagEnabled(MERCURY_SERVER_ENV)
}

export function isMercuryServer(name: string): boolean {
  return name === MERCURY_SERVER_NAME
}
