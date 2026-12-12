#!/usr/bin/env bun
import { withFixtureRunner } from '../lib/builtProduct.ts'

let failures = 0
function check(name: string, ok: boolean, detail: string): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${ok ? '' : ` — ${detail.slice(-600)}`}`)
}

function clock(zone: string, at: string): Record<string, string> {
  const code = `Date.now = () => ${Date.parse(at)} + Math.floor(performance.now())`
  return { TZ: zone, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(code)}` }
}

async function schedule(zone: string, at: string, input: Record<string, unknown>): Promise<string> {
  return withFixtureRunner([
    { kind: 'tool_use', name: 'CronCreate', input: { ...input, prompt: 'Check the calendar' } },
    { kind: 'text', text: 'Read the clock.' },
  ], async (runner, api) => {
    runner.onAsk(() => ({ outcome: 'allow' }))
    await runner.request('session/facts', {})
    await runner.prompt('set the time')
    await runner.waitFor('the tool answers', row => row.type === 'outcome', 30_000)
    const request = api.messageRequests().find(row => row.raw.includes('"tool_result"'))
    const messages = (request?.body as { messages?: Array<{ content?: unknown }> } | undefined)?.messages ?? []
    const result = messages.flatMap(m => Array.isArray(m.content) ? m.content : []).find(block => block.type === 'tool_result')
    return result?.content === undefined ? runner.stderr() : JSON.stringify(result.content)
  }, { env: clock(zone, at) })
}

const leap = await schedule('UTC', '2096-02-29T12:00:00Z', { cron: '0 0 29 2 *' })
check('a leap-day recurrence can cross a century without a leap year', leap.includes('Queued, not confirmed'), leap)

const single = await schedule('UTC', '2096-02-29T12:00:00Z', { cron: '0 0 29 2 *', recurring: false })
check('a one-shot keeps its 366-day limit', single.includes('366 days') && single.includes('Nothing was scheduled'), single)

const gap = await schedule('Pacific/Chatham', '2026-09-26T13:45:00Z', { cron: '0 3 * * *', recurring: false })
check('a 03:00 cron in the Chatham spring gap takes the first valid minute', gap.includes('27 Sept 2026 03:45'), gap)
const fold = await schedule('Pacific/Chatham', '2026-04-04T14:00:00Z', { cron: '45 3 * * *', recurring: false })
check('the first unrepeated minute after the autumn fold still matches', fold.includes('5 Apr 2026 03:45'), fold)

process.exitCode = failures === 0 ? 0 : 1
