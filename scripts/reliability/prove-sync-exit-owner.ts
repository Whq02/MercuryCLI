#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { nodeBinPath } from '../lib/nodeBin.ts'

const moduleUrl = new URL('../../src/platform/processes/syncExit.ts', import.meta.url).href
let failed = 0
function check(label: string, ok: boolean, detail: unknown): void {
  if (!ok) failed++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail)}`}`)
}
function run(program: string) {
  return spawnSync(nodeBinPath(), ['--input-type=module', '-e', `
import { writeSync } from 'node:fs'
import { registerSyncExit as register } from ${JSON.stringify(moduleUrl)}
import { registerSyncExit as other } from ${JSON.stringify(moduleUrl + '?second-copy')}
const say = value => { writeSync(1, String(value) + '\\n') }
const before = process.listenerCount('exit')
const limit = process.getMaxListeners()
${program}`], { encoding: 'utf8', windowsHide: true })
}

for (const [name, leave] of [['ordinary end', 'process.exitCode = 23'], ['explicit exit', 'process.exit(23)']]) {
  const result = run(`
const duplicate = code => say('duplicate ' + code)
const stop = register(duplicate)
other(duplicate)
stop()
stop()
register(code => { removeLater(); other(() => say('late')); say('first ' + code) })
const removeLater = other(code => say('second ' + code))
for (let n = 0; n < 24; n++) register(code => say(n + ' ' + code))
say(process.listenerCount('exit') - before)
say(process.getMaxListeners() === limit)
${leave}`)
  const lines = result.stdout.trim().split(/\r?\n/)
  check(`${name}: two copies share one exit listener and do not change the limit`, lines[0] === '1' && lines[1] === 'true' && !result.stderr.includes('MaxListenersExceededWarning'), result.stderr || lines)
  const expected = ['duplicate 23', 'first 23', 'second 23', ...Array.from({ length: 24 }, (_, n) => `${n} 23`)]
  check(`${name}: the exit code and order survive independent removal, late registration and one action removing another`, result.status === 23 && JSON.stringify(lines.slice(2)) === JSON.stringify(expected), { status: result.status, lines })
}
const failedAction = run(`
const first = new Error('first')
register(() => { say('one'); throw first })
other(() => { say('two'); throw new Error('second') })
register(code => say('three ' + code))
try { process.emit('exit', 17) } catch (error) { say(error === first ? 'first' : 'wrong error') }
`)
check('all synchronous actions run before the first thrown value is surfaced', failedAction.status === 0 && failedAction.stdout.trim().split(/\r?\n/).join(',') === 'one,two,three 17,first', failedAction.stdout || failedAction.stderr)
process.exitCode = failed ? 1 : 0
