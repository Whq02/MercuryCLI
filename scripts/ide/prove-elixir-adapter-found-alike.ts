#!/usr/bin/env bun
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'
import { runWithCwdOverride } from '../../src/platform/files/cwd.ts'
import { dapLaneRecords } from '../../src/platform/health/readiness.ts'
import { builtinAdapters } from '../../src/integrations/debugger/client/builtins.ts'

const HINT = "readiness's Elixir row in src/platform/health/readiness.ts and the Debug tool's adapter table in src/integrations/debugger/client/builtins.ts look for the adapter through one search over ELIXIR_DEBUG_ADAPTER_BINARIES, findElixirDebugAdapter in src/integrations/debugger/client/probes.ts"
const adapter = process.platform === 'win32' ? 'debug_adapter.bat' : 'debug_adapter.sh'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'elixir-adapter-')))
const project = join(scratch, 'project')
const onPath = join(scratch, 'bin')
let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail: string): void => {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail}; ${HINT}`}`)
}

try {
  mkdirSync(project)
  mkdirSync(onPath)
  writeFileSync(join(onPath, adapter), process.platform === 'win32' ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n')
  if (process.platform !== 'win32') chmodSync(join(onPath, adapter), 0o755)
  const [row, table] = runWithCwdOverride(project, () => withFrozenEnv({ PATH: onPath }, () => [dapLaneRecords().find(record => record.id === 'lane:dap:elixir'), builtinAdapters()] as const))
  check(`with ${adapter} alone on PATH, the Debug tool's table has the Elixir adapter`, 'elixir' in table, `the table holds ${Object.keys(table).join(', ')}`)
  check(`with ${adapter} alone on PATH, the readiness row says the Elixir adapter is there, as the Debug tool does`, row?.state === 'configured' && row.detail.includes(adapter), `the row: ${row?.state ?? 'none'} · ${row?.detail ?? ''}`)
} finally {
  removeScratch(scratch)
}

console.log(`prove-elixir-adapter-found-alike: ${checks - failures}/${checks} passed`)
process.exit(failures === 0 ? 0 : 1)
