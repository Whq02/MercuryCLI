#!/usr/bin/env bun
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { builtDist, withFixtureRunner } from '../lib/builtProduct.ts'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { runArtifactArena } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('context-labels')
const SESSION = 'b485610b-0f13-468e-8176-07979318b7f4'
const MODEL = 'claude-opus-4-8'
const ANSWER = 'WORK-MEASURED'
let failures = 0
function check(label: string, ok: boolean, detail: string): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — check the unit and rounding in src/platform/text/format.ts`}`)
}

const run = await runArtifactArena({
  cols: 240,
  rows: 80,
  seconds: 30,
  endOnWalk: true,
  anchor: null,
  distPath: builtDist(),
  extraEnv: { MERCURY_MODEL: MODEL, MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
  turns: [],
  seedHome: async (config, cwd) => {
    await withFixtureRunner([{ kind: 'text', text: ANSWER, model: MODEL, usage: { input_tokens: 32_000, output_tokens: 40 } }], async runner => {
      await runner.prompt('Measure the work')
      await runner.waitFor('the session settles', row => row.type === 'outcome', 30_000)
    }, { cwd, model: MODEL, argv: ['--session-id', SESSION], env: { MERCURY_CONFIG_DIR: config } })
    const root = join(config, 'projects')
    const file = join(root, readdirSync(root, { recursive: true, encoding: 'utf8' }).find(path => path.endsWith(`${SESSION}.jsonl`))!)
    const records = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const input = records.find(row => row.payload?.kind === 'input' && JSON.stringify(row).includes('Measure the work'))
    input.payload.content = [1150, 59_960].map(ms => ({ kind: 'text', text: `<bash-stdout>Finished at ${ms}</bash-stdout><bash-stderr></bash-stderr><bash-exit-code>0</bash-exit-code><bash-duration-ms>${ms}</bash-duration-ms>` }))
    writeFileSync(file, records.map(row => JSON.stringify(row)).join('\n') + '\n')
  },
  sends: [
    { awaitText: 'Type a prompt', text: `/resume ${SESSION}` },
    { awaitText: SESSION, text: '\r' },
    { awaitText: ANSWER, settleMs: 400, text: '/context' },
    { awaitText: '/context', text: '\r' },
    { awaitText: 'what the next request would send', settleMs: 400, text: '' },
  ],
})
const screen = run.sendLog.at(-1)?.screen?.join('\n') ?? ''
const gauge = /ctx [^│\n]+/.exec(screen)?.[0] ?? ''
const chart = /claude-opus-4-8 [^│\n]+? tokens/.exec(screen)?.[0] ?? ''
check('the cockpit and /context both name the chosen million-token window as 1M', run.outcome.complete && gauge.includes('1M') && chart.includes('/1M tokens'), `${gauge} · ${chart} ${run.outcome.reason ?? ''}`)
const exits = screen.match(/exit 0 · [\d.sm ]+/g)?.map(line => line.trim()) ?? []
check('Bash rounds 1,150 ms to 1.2s and carries 59,960 ms to 1m 0s on resume', exits.includes('exit 0 · 1.2s') && exits.includes('exit 0 · 1m 0s'), exits.join(' | '))
console.log(`context labels: ${failures} failed`)
process.exit(failures ? 1 : 0)
