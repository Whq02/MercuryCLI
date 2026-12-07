import { join } from 'node:path'
import type { RequestPermissionRequest, RequestPermissionResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import { startAgy, type AgyStartOptions } from '../../src/integrations/antigravity/agyClient.ts'
import { readStandInLog, type Road, type StandInEntry } from './standIn.ts'

export interface OnStandIn {
  client: Awaited<ReturnType<typeof startAgy>>
  log: string
  updates: Array<{ sessionId: string; update: SessionUpdate }>
  asks: RequestPermissionRequest[]
  entries: () => StandInEntry[]
}

export type AskAnswer = (req: RequestPermissionRequest, signal: AbortSignal) => Promise<RequestPermissionResponse>

export async function startOnStandIn(
  road: Road,
  label: string,
  scenario: string,
  extra: Partial<AgyStartOptions> = {},
  answer: AskAnswer = async () => ({ outcome: { outcome: 'cancelled' } }),
): Promise<OnStandIn> {
  const log = road.nextLog(label)
  process.env.STANDIN_AGY_LOG = log
  process.env.STANDIN_AGY_SCENARIO = scenario
  const updates: OnStandIn['updates'] = []
  const asks: RequestPermissionRequest[] = []
  const client = await startAgy({
    path: join(road.binDir, 'agy'),
    cwd: road.workspace,
    mcpServers: [],
    onUpdate: (sessionId, update) => updates.push({ sessionId, update }),
    onPermission: (req, signal) => {
      asks.push(req)
      return answer(req, signal)
    },
    ...extra,
  })
  return { client, log, updates, asks, entries: () => readStandInLog(log) }
}
