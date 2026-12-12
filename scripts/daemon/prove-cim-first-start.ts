#!/usr/bin/env bun
import { probeOwnStartForms } from '../../src/daemon/control/ownerWatch.ts'
import { powerShellSelection } from '../../src/platform/shell/powershellDetection.ts'

let failures = 0
function check(label: string, ok: boolean, detail: unknown): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail)}`}`)
}
const names = () => ['first', 'second']
const instant = '2026-11-30T00:00:00.0000000Z'
const reply = (stdout: string, code = 0) => ({ kind: 'reply' as const, stdout, stderr: '', code })
const both = reply(JSON.stringify([{ token: 'local time', instant }]))
const started = (answer: typeof both | { kind: 'failed' | 'timeout' }) => ({ kind: 'started' as const, answer: Promise.resolve(answer) })
const pid = 827
for (const skip of [false, true]) {
  const calls: string[] = []
  const deadlines = new Set<number>()
  const shell = powerShellSelection(names, file => { calls.push(`exit ${file}`); return true })
  const requested = probeOwnStartForms(pid, shell, (file, args, deadline) => {
    deadlines.add(deadline)
    if (!args.some(arg => arg.includes(`ProcessId=${pid}`) && arg.includes('token=') && arg.includes('instant='))) throw new Error('one CIM read must ask both start forms')
    calls.push(file)
    return skip && file === 'first' ? { kind: 'unstarted' } : started(both)
  })
  const concurrent = shell.path()
  const got = await requested
  const expected = skip ? 'second' : 'first'
  check(skip ? 'an unstarted candidate alone advances the shared-deadline search' : 'the real CIM lookup is the only process needed for both start forms', got.token === 'local time' && got.instant === instant && deadlines.size === 1 && calls.join() === (skip ? 'first,second' : 'first'), { calls, got })
  check('a reader during and after the query sees the executable that actually started', concurrent === expected && shell.path() === expected, { calls, concurrent })
}
for (const result of [reply('malformed'), reply('[]'), reply('[]', 1), { kind: 'failed' as const }, { kind: 'timeout' as const }]) {
  const calls: string[] = []
  const shell = powerShellSelection(names, () => true)
  const got = await probeOwnStartForms(pid, shell, file => { calls.push(file); return started(result) })
  check(`no second attempt or identity from ${JSON.stringify(result)}`, got.token === null && got.instant === null && calls.join() === 'first' && shell.path() === 'first', { got, calls })
}
{
  const calls: string[] = []
  const shell = powerShellSelection(names, file => { calls.push(file); return file === 'second' })
  const got = await probeOwnStartForms(pid, shell, () => ({ kind: 'timeout' }))
  check('an expired deadline names no candidate; a later shell reader still chooses a runnable one', got.token === null && got.instant === null && calls.length === 0 && shell.path() === 'second' && calls.join() === 'first,second', calls)
}
process.exitCode = failures === 0 ? 0 : 1
