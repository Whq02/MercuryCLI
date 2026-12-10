#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { dist, quote, runDoor, sceneRoot, type Row } from './lib/runDoor.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
let failures = 0
const check = (label: string, good: boolean, detail = '', hint = ''): void => {
  if (!good) failures++
  const shown = [detail, hint].filter(Boolean).join(' — ')
  console.log(`[${good ? 'PASS' : 'FAIL'}] ${label}${!good && shown ? ` — ${shown}` : ''}`)
}
if (!existsSync(dist)) {
  console.log(`FAIL — ${dist} is missing; build first`)
  process.exit(1)
}
const readLines = (path: string): Row[] => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Row) : [])

const roads: Array<{ signal: NodeJS.Signals; code: number; by: string }> = process.platform === 'win32'
  ? [{ signal: 'SIGINT', code: 130, by: 'Ctrl+C in its console' }, { signal: 'SIGBREAK', code: 149, by: 'Ctrl+Break in its console' }]
  : [{ signal: 'SIGINT', code: 130, by: 'SIGINT' }]

for (const road of roads) {
  console.log(`── a turn cut by ${road.by}`)
  const paths = sceneRoot('hook-cut-')
  const ends = join(paths.root, 'turn-ends.jsonl')
  const afters = join(paths.root, 'tool-afters.jsonl')
  const endMark = join(paths.root, 'slow-end-mark')
  const sleeperPid = join(paths.root, 'sleeper.pid')
  const result = await runDoor(paths, {
    args: ['--sovereign'],
    turns: [
      { kind: 'tool_use', name: 'Bash', input: { command: `echo $$ > ${quote(sleeperPid)}; sleep 40` }, id: 'cut_call_1' },
      { kind: 'text', text: 'never reached' },
    ],
    hooks: {
      'turn.end': [
        { name: 'end facts', run: `cat >> ${quote(ends)}` },
        { name: 'slow end', match: 'interrupted', run: `echo started > ${quote(endMark)}; sleep 20; echo finished > ${quote(endMark)}` },
      ],
      'tool.after': [{ name: 'after facts', match: 'Bash', run: `cat >> ${quote(afters)}` }],
    },
    signalWhen: { ready: () => existsSync(sleeperPid), signal: road.signal },
    timeoutMs: 60_000,
  })
  if (existsSync(sleeperPid)) {
    const pid = Number(readFileSync(sleeperPid, 'utf8').trim())
    if (Number.isInteger(pid) && pid > 1) spawnSync('bash', ['-c', `kill -9 ${pid} 2>/dev/null`])
  }
  const rows = result.rows
  const call = rows.find(row => row.type === 'tool_call')
  const outcome = rows.find(row => row.type === 'outcome')
  check('the cut turn ends interrupted on the rows stream, and the door leaves with the signal\'s code', outcome?.status === 'interrupted' && result.code === road.code, JSON.stringify({ outcome, code: result.code, stderr: result.stderr.slice(0, 300) }), `${road.by} during a running Bash tool must end the turn with outcome status interrupted and exit code ${road.code}; read the stderr above`)
  check('the tool call the cut ended is on the stream', call?.call_id === 'cut_call_1', JSON.stringify(call), 'the tool_call row for the Bash call cut_call_1 must reach the rows stream before the cut ends the turn')
  const ended = readLines(ends)
  const end = ended[0]
  check('turn.end fires once for the cut turn with status interrupted', ended.length === 1 && end?.status === 'interrupted', JSON.stringify(ended), 'the turn.end hook must fire exactly once for a cut turn, with status interrupted')
  check('…carrying the cut: reason operator, no detail, tools naming the call the cut ended', end !== undefined && typeof end.cut === 'object' && (end.cut as Row).reason === 'operator' && (end.cut as Row).detail === undefined && JSON.stringify((end.cut as Row).tools) === JSON.stringify(['Bash']), JSON.stringify(end?.cut), 'the turn.end payload of a cut turn must carry cut with reason operator, no detail and tools [Bash]')
  check('…and the turn facts: steps, wall_ms, usage, with no answer', end !== undefined && typeof end.steps === 'number' && typeof end.wall_ms === 'number' && typeof end.usage === 'object' && end.answer === undefined, JSON.stringify(end), 'the turn.end payload must carry steps, wall_ms and usage and no answer when the turn was cut')
  const afterRows = readLines(afters)
  const after = afterRows[0]
  check('tool.after fires once for the call the cut ended, with ok false and cut true', afterRows.length === 1 && after?.ok === false && after.cut === true && after.call_id === 'cut_call_1' && typeof after.error === 'string', JSON.stringify(afterRows), 'the tool.after hook must fire exactly once for the call the cut ended, with ok false, cut true, call_id and an error string')
  const mark = existsSync(endMark) ? readFileSync(endMark, 'utf8').trim() : 'never ran'
  check('a cut turn.end runs under the 1.5 s budget: the slow hook was started and killed, and the door left within seconds', mark === 'started' && result.tookMs < 4_000 + 15_000, `${mark} after ${result.tookMs}ms`, 'the turn.end hooks of a cut turn run under a 1.5 s budget: the slow hook must have started and been killed, and the process must exit within seconds')
  check('no model call followed the cut', result.requests === 1, `${result.requests} requests`, 'after the cut the loop must not make another model call')
  if (failures) console.log(JSON.stringify({ rows, stderr: result.stderr.slice(0, 800) }))
  removeScratch(paths.root)
}
console.log(failures === 0 ? 'HOOK CUT GREEN' : `${failures} HOOK CUT FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
