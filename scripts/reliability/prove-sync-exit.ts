#!/usr/bin/env bun
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts } from '../lib/toolVerdicts.ts'

let failed = 0
function check(label: string, holds: boolean, actual: unknown): void {
  if (!holds) failed++
  console.log(`[${holds ? 'PASS' : 'FAIL'}] ${label} — ${JSON.stringify(actual)}`)
}
const home = mkdtempSync(join(tmpdir(), 'exit-owner-'))
try {
  const log = join(home, 'counts')
  const preload = join(home, 'observe.cjs')
  writeFileSync(preload, `const { appendFileSync } = require('node:fs')
delete process.env.NODE_OPTIONS
const note = text => appendFileSync(${JSON.stringify(log)}, text + '\\n')
note('limit ' + process.getMaxListeners())
process.once('exit', code => note('finished ' + code))
process.on('newListener', event => {
  if (event === 'exit') note('added ' + (process.listenerCount('exit') + 1))
})
process.on('warning', w => {
  if (w.name === 'MaxListenersExceededWarning' && w.type === 'exit') note('warning')
})
`)
  const calls = [{ name: 'Bash', input: { command: 'echo completion-probe' } }]
  const [round] = await toolVerdicts([{ mode: 'sovereign', calls }], { argv: ['--allow-sovereign'], env: { NODE_OPTIONS: `--require="${preload.replaceAll('\\', '/')}"` } })
  const lines = readFileSync(log, 'utf8').trim().split('\n')
  check('the host sees the built runner exit cleanly', lines.includes('finished 0'), lines.filter(line => line.startsWith('finished ')))
  const peak = Math.max(...lines.filter(line => line.startsWith('added ')).map(line => Number(line.slice(6))))
  check('the built runner starts a real tool shell', round?.[0]?.said.includes('completion-probe') === true && !round[0].refused, round?.[0]?.said)
  check('the runner and snapshot do not exceed the ordinary process exit limit', lines[0] === 'limit 10' && peak > 0 && peak <= 10 && !lines.includes('warning'), { peak, warning: lines.includes('warning') })
} finally { removeScratch(home) }
process.exitCode = failed ? 1 : 0
