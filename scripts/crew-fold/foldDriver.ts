#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { existsSync } from 'node:fs'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'

type Options = { op: 'fold' | 'recover'; request?: Record<string, unknown>; from?: string; startFile?: string }
const options = JSON.parse(process.argv[2] ?? '{}') as Options
const say = (row: Record<string, unknown>): void => console.log(`fold:${JSON.stringify(row)}`)

const door = await import('../../src/crew/fold/door.ts').catch((error: unknown) => {
  say({ missing: String(error) })
  process.exit(3)
})
if (options.startFile !== undefined) {
  say({ ready: true })
  while (!existsSync(options.startFile)) await new Promise(resolve => setTimeout(resolve, 5))
}
if (options.op === 'recover') {
  say({ verdicts: await door.foldRecover(options.from ?? process.cwd()) })
} else {
  say({ verdict: await door.foldLane(options.request as never, { onWaiting: (waiting: unknown) => say({ waiting }) }) })
}
process.exit(0)
