#!/usr/bin/env bun
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'service-words-'))
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const ROOT = join(import.meta.dir, '..', '..')
const { ServiceTool } = await import(join(ROOT, 'src/tools/service/ServiceTool.ts'))

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

const prompt = await ServiceTool.prompt({} as never)
check('the description stays under 250 bytes without a second schema or sibling tool', !/Operations:|Bash|Inspect|readiness:/.test(prompt) && Buffer.byteLength(prompt) <= 250, `${prompt}; the prompt text of ServiceTool in src/tools/service/ServiceTool.ts must stay under 250 bytes and name no Bash, Inspect or readiness`)
const { zodToJsonSchema } = await import('../../src/platform/primitives/zodToJsonSchema.ts')
const field = (zodToJsonSchema(ServiceTool.inputSchema) as any).properties.readiness
check('the schema itself owns the readiness array and five variants', field.type === 'array' && field.maxItems === 8 && field.items.anyOf.length === 5, 'the readiness field in src/tools/service/ServiceTool.ts must stay z.array of the readiness schema with max 8 and five variants')
const parsed = (ServiceTool.inputSchema as { safeParse(v: unknown): { success: boolean } }).safeParse({ op: 'start', name: 'web', command: 'node', args: [], readiness: { kind: 'tcp', port: 3000 } })
check('a bare condition object (not an array) is still refused by the schema', parsed.success === false, 'the readiness field in src/tools/service/ServiceTool.ts must accept only an array, not a bare condition object')

console.log(failures === 0 ? 'PASS: the Service readiness field is an array of five variants' : `FAIL: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
