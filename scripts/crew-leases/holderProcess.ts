#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { drive, enterRoot, makeContext } from '../ast-tools/lib/harness.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const REPO = realpathSync(join(import.meta.dir, '..', '..'))
const options = JSON.parse(process.argv[2] ?? '{}') as { root: string; sessionId: string; agentId?: string; paths: string[] }

await enterRoot(options.root)
const state = await import(join(REPO, 'src/boot/process-state/processState.ts'))
state.switchSession(options.sessionId, options.root)
const mcp = await import(join(REPO, 'src/integrations/mcp/client.ts'))
const { mercuryServerConfig } = await import(join(REPO, 'src/integrations/mcp/mercuryServer.ts'))
const { MERCURY_SERVER_NAME } = await import(join(REPO, 'src/integrations/mcp/mercuryServerName.ts'))
const connection = await mcp.connectToServer(MERCURY_SERVER_NAME, { ...mercuryServerConfig()[MERCURY_SERVER_NAME], scope: 'dynamic' })
const tools: Array<{ name: string }> = connection.type === 'connected' ? await mcp.fetchToolsForClient(connection) : []
const prover = await makeContext(tools)
prover.ctx.agentId = options.agentId
const call = async (name: string, input: Record<string, unknown>): Promise<string> => {
  const tool = tools.find(candidate => candidate.name === name)
  if (!tool) return `${name} is not offered by the in-process mercury server`
  const result = await drive(tool, input, prover)
  return `${result.isError ? 'ERROR ' : ''}${result.text}`.replaceAll('\n', ' ')
}

console.log(`holder:${await call('mcp__mercury__lease_take', { paths: options.paths })}`)
for await (const line of createInterface({ input: process.stdin })) {
  if (line === 'release') console.log(`holder:${await call('mcp__mercury__lease_release', {})}`)
  if (line === 'list') console.log(`holder:${await call('mcp__mercury__lease_list', {})}`)
}
await call('mcp__mercury__lease_release', {})
process.exit(0)
