#!/usr/bin/env bun
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SCRATCH = mkdtempSync(join(tmpdir(), 'mercury-telemetry-absence-'))
process.env.MERCURY_CONFIG_DIR = SCRATCH
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ' — ' + detail : ''}`)
}

console.log('============================================================')
console.log(' Telemetry absence (SM-J-P5) — structural proof')
console.log('============================================================')

console.log('\n§3 error classes carry no telemetry wrapper or properties')
try {
  const { McpToolCallError } = (await import('../../src/integrations/mcp/client.ts')) as {
    McpToolCallError: new (message: string, mcpMeta?: Record<string, unknown>) => Error & { mcpMeta?: Record<string, unknown> }
  }
  const toolErr = new McpToolCallError('boom', { tag: 1 })
  check(
    'McpToolCallError carries mcpMeta without telemetry properties',
    toolErr instanceof Error &&
      toolErr.name === 'McpToolCallError' &&
      toolErr.mcpMeta?.tag === 1 &&
      !('telemetryMessage' in toolErr) &&
      !('telemetrySafeMessage' in toolErr),
    `name=${toolErr.name} keys=${Object.keys(toolErr).join(',')} — make McpToolCallError extend Error with (message, mcpMeta?) in src/integrations/mcp/client/errors.ts`,
  )

  const mcpUtilsMod = await import('../../src/integrations/mcp/utils.ts')
  const McpConnectTimeoutErrorCtor = (mcpUtilsMod as Record<string, unknown>).McpConnectTimeoutError
  if (typeof McpConnectTimeoutErrorCtor === 'function') {
    const deadline = Reflect.construct(McpConnectTimeoutErrorCtor, [
      'MCP server "x" (stdio) did not answer in 1.5s — retry from /mcp',
    ]) as Error
    const reason = mcpUtilsMod.describeMcpConnectFailure(deadline, { transport: 'stdio', command: 'node', stderrTail: '' })
    check(
      'McpConnectTimeoutError keeps its sentence in describeMcpConnectFailure without telemetryMessage',
      deadline instanceof Error &&
        deadline.name === 'McpConnectTimeoutError' &&
        !('telemetryMessage' in deadline) &&
        reason === deadline.message,
      `reason=${reason} — check instanceof McpConnectTimeoutError in describeMcpConnectFailure (src/integrations/mcp/utils.ts)`,
    )
  } else {
    check(
      'McpConnectTimeoutError is exported from src/integrations/mcp/utils.ts',
      false,
      'export McpConnectTimeoutError from src/integrations/mcp/utils.ts',
    )
  }

  const mcpResultsMod = await import('../../src/integrations/mcp/client/results.ts')
  let resultErr: unknown = null
  try {
    await mcpResultsMod.transformMCPResult({}, 'ping', 'srv')
  } catch (err) {
    resultErr = err
  }
  check(
    'transformMCPResult throws a plain Error without telemetryMessage',
    resultErr instanceof Error &&
      resultErr.constructor === Error &&
      resultErr.name === 'Error' &&
      !('telemetryMessage' in resultErr),
    resultErr instanceof Error
      ? `name=${resultErr.name} keys=${Object.keys(resultErr).join(',')} — throw new Error in transformMCPResult (src/integrations/mcp/client/results.ts)`
      : 'did not throw — transformMCPResult in src/integrations/mcp/client/results.ts must throw on unexpected format',
  )

  const structuredMod = await import('../../src/tools/structured-output/StructuredOutputTool.ts')
  const bound = structuredMod.getSchemaBoundStructuredOutputTool({ type: 'object', required: ['ok'] })
  let schemaErr: unknown = null
  if (bound.ok) {
    const callFn = bound.tool.call as (input: unknown) => Promise<unknown>
    try {
      await callFn({})
    } catch (err) {
      schemaErr = err
    }
  }
  check(
    'SchemaMismatchError extends Error without telemetry properties',
    schemaErr instanceof structuredMod.SchemaMismatchError &&
      schemaErr.name === 'SchemaMismatchError' &&
      !('telemetryMessage' in schemaErr) &&
      !('telemetrySafeMessage' in schemaErr),
    schemaErr instanceof Error
      ? `name=${schemaErr.name} keys=${Object.keys(schemaErr).join(',')} — make SchemaMismatchError extend Error without telemetrySafeMessage in src/tools/structured-output/StructuredOutputTool.ts`
      : 'did not throw SchemaMismatchError — check getSchemaBoundStructuredOutputTool in src/tools/structured-output/StructuredOutputTool.ts',
  )
} finally {
  rmSync(SCRATCH, { recursive: true, force: true })
}

console.log(failures === 0 ? '\n ✅ TELEMETRY ABSENCE GREEN' : `\n ❌ ${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
