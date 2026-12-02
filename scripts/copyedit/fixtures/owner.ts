#!/usr/bin/env bun
import { join } from 'node:path'
import { DRAFT, MAC_48, dispatch, fixtureRow, placeInBank, scriptedHost } from './world.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { scratch, name } = JSON.parse(process.argv[2]!) as { scratch: string; name: string }
const { enableConfigs } = await import('../../../src/platform/settings/config.ts')
enableConfigs()
const session = await import('../../../src/tools/copyedit/session.ts')
const { CopyeditTool } = await import('../../../src/tools/copyedit/CopyeditTool.ts')
const { HUMANIZER_RECIPE } = await import('../../../src/tools/copyedit/engines/local/recipes.ts')
const { installCopyeditFile } = await import('../../../src/tools/copyedit/engines/local/files.ts')

const bank = join(scratch, 'bank')
const row = fixtureRow('fixture-humanizer', HUMANIZER_RECIPE)
placeInBank(bank, row)
await installCopyeditFile(row, { signal: new AbortController().signal, bank })
const host = scriptedHost(scratch, name, ['A plain rewrite with nothing in it to check.'])
session.__pinCopyeditForTest({ rows: [row], host: { ...host.io, bank, machine: MAC_48 }, idleMs: 600_000 })
session.turnCopyeditOn(row.id)
const result = await dispatch(CopyeditTool, { text: DRAFT })
console.log('\nREADY ' + JSON.stringify({ refused: result.refused, told: result.told }))
setInterval(() => {}, 60_000)
