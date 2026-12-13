#!/usr/bin/env bun
import { mock } from 'bun:test'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const scratch = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'mcp-window-')))
const home = join(scratch, 'home')
const cwd = join(scratch, 'project', 'one', 'two')
const reads = new Set<string>()
let writes = 0
let measuring = false
const watch = (name: keyof typeof fs, writing: boolean) => {
  const operation = fs[name] as (...args: unknown[]) => unknown
  return Object.assign((path: string, ...args: unknown[]) => {
    if (measuring) {
      if (writing) writes++
      else if (typeof path === 'string' && basename(path) === 'mcp.json') reads.add(path)
    }
    return operation(path, ...args)
  }, operation)
}
const observed = {
  existsSync: watch('existsSync', false), readFileSync: watch('readFileSync', false), statSync: watch('statSync', false),
  mkdirSync: watch('mkdirSync', true), writeFileSync: watch('writeFileSync', true), renameSync: watch('renameSync', true),
}
mock.module('node:fs', () => ({ ...fs, ...observed, default: { ...fs, ...observed } }))

try {
  fs.mkdirSync(home)
  fs.mkdirSync(cwd, { recursive: true })
  await withFrozenEnv({ MERCURY_CONFIG_DIR: home, HOME: home, USERPROFILE: home, ProgramData: home }, async () => {
    const state = await import('../../src/boot/process-state/processState.ts')
    state.setOriginalCwd(cwd)
    state.setCwdState(cwd)
    state.setIsInteractive(true)
    state.setSessionTrustAccepted(true)
    const { enableConfigs } = await import('../../src/platform/settings/config.ts')
    enableConfigs()
    const { getInitialSettings } = await import('../../src/platform/settings/settings.ts')
    getInitialSettings()
    const { getExtensionAgents } = await import('../../src/integrations/extensions/load/agents.ts')
    getExtensionAgents()
    const { resolveMcpConfigs } = await import('../../src/boot/main/mcpConfigs.ts')
    measuring = true
    resolveMcpConfigs({}, 'window')
    measuring = false
    const windowWrites = writes
    const ancestors = reads.size
    reads.clear()
    const explicit = JSON.stringify({ mcpServers: { fixture: { command: 'node', args: ['-v'] } } })
    const supplied = resolveMcpConfigs({ mcp: [explicit] }, 'window')
    state.setIsInteractive(false)
    measuring = true
    await resolveMcpConfigs({}, 'runner').mcpConfigPromise
    measuring = false
    const explicitKept = supplied.regularDynamicMcpConfig?.fixture?.scope === 'dynamic'
    const ok = windowWrites === 0 && ancestors === 0 && explicitKept && reads.size > 0
    console.log(`[${ok ? 'PASS' : 'FAIL'}] Empty window MCP setup: ${windowWrites} writes, ${ancestors} ancestors read; explicit server kept: ${explicitKept}, runner searched: ${reads.size > 0}`)
    if (!ok) process.exitCode = 1
  })
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}
