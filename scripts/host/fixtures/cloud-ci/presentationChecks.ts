import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cloudCommand } from '../../../../src/commands/cloud/index.js'
import { cloudOutputArgs } from '../../../../src/commands/cloud/presentation.js'
import { appendRunnerEvent } from '../../../../src/models/hosting/compute/events.js'
import { hostDirectory } from '../../../../src/models/hosting/store.js'

const id = 'run-fdff6ab8-8f70-43c4-8b25-6b4810b54ba7'
const startedAt = '2026-12-09T01:33:41.772Z', expiresAt = '2026-12-09T02:33:41.772Z'
const rows = [
  `{"runner":"${id}","type":"lease","vendor":"box","expiresAt":"${expiresAt}"}`,
  `{"runner":"${id}","type":"runtime","mode":"bare-ssh","commit":"716e02242aeb958bbb25f4ac4e73d48c015f8424","shards":1,"parallel":1}`,
  `{"runner":"${id}","type":"start","shard":0}`,
  `{"runner":"${id}","type":"log","shard":0,"stream":"stdout","text":"Linux\\n"}`,
  `{"runner":"${id}","type":"log","shard":0,"stream":"stderr","text":"second\\n"}`,
  `{"runner":"${id}","type":"verdict","shard":0,"code":0,"wallMs":86}`,
  `{"runner":"${id}","type":"finished","reason":"completed","elapsedMs":447,"estimatedComputeUsd":0}`,
]
const path = join(hostDirectory(), 'runners')
mkdirSync(path, { recursive: true })
writeFileSync(join(path, id + '.json'), JSON.stringify({ id, vendor: 'box', target: { host: 'localhost' }, startedAt, expiresAt, status: 'released', reason: 'completed' }))
for (const row of rows) appendRunnerEvent(id, row)

const stream = async (input: string[], expected: string, rc = 0): Promise<void> => {
  let stdout = ''
  const code = await cloudCommand(input, { mode: 'off', write: line => { stdout += line }, print: words => { stdout += words + '\n' } })
  assert.equal(code, rc, input.join(' '))
  assert.equal(stdout, expected, `preserve every stdout byte of cloud ${input.join(' ')} for a pipe`)
}
await stream(['mode'], 'off\n')
await stream(['ls'], `${id} · box · released (completed) · started ${startedAt} · ends ${expiresAt}\n`)
await stream(['logs', id], [...rows, `{"runner":"${id}","type":"cursor","next":7}`, ''].join('\n'))
await stream(['logs', id, '--from', '7'], `{"runner":"${id}","type":"cursor","next":7}\n`)
await stream(['attach', id], `Runner ${id} is released; mercury cloud ls lists the runners that still run.\n`, 1)
await stream(['down', id], `Runner ${id} is down.\n`)
for (const action of ['ci', 'agent']) await stream([action, '--target', 'box:proof', '--', 'test'], `Cloud runners are off, so mercury cloud ${action} started nothing. Run mercury cloud mode ask at your terminal to turn them on.\n`, 1)
assert.deepEqual(cloudOutputArgs(['ci', '--', 'echo', '--json'], true), { args: ['ci', '--', 'echo', '--json'], readable: true })
assert.deepEqual(cloudOutputArgs(['ci', '--json', '--', 'echo', '--json'], true), { args: ['ci', '--', 'echo', '--json'], readable: false })
assert.deepEqual(cloudOutputArgs(['ls'], false), { args: ['ls'], readable: false })
console.log('Cloud pipes keep their recorded bytes; --json after the command boundary is a remote argument: PASS')

const { CloudCiPresentation } = await import('../../../../src/commands/cloud/presentation.js')
const frames: string[] = [], card: string[] = []
let now = 0
process.env.TERM = 'xterm'
const screen = { isTTY: true, columns: 120, write: (s: string) => { frames.push(s) }, clearLine: () => {}, cursorTo: () => {} }
const paid = new CloudCiPresentation(['--max-seconds', '120', '--', 'test'], screen, s => card.push(s), () => now)
const plan = { vendor: 'modal' as const, capUsd: 0.0125, target: 'modal:im-proof', shards: 2, command: ['check', 'two words'] }
try {
  assert.equal(await paid.confirm(plan, async question => { assert.match(question, /at most \$0\.0125 of compute/); return false }), false)
  assert.equal(frames.length, 0, 'a declined plan must never say it is renting')
  assert.ok(await paid.confirm(plan))
  assert.ok(card[1]!.includes("Run on modal:im-proof · check 'two words' · 2 parts, 2 at a time"))
  paid.write(JSON.stringify({ runner: id, type: 'lease', pricePerHour: 0.38, expiresAt }))
  paid.write('{"type":"start","shard":0}'); now = 12_000
  paid.write('{"type":"log","shard":0,"text":"fir"}'); paid.write('{"type":"log","shard":0,"text":"st\\n\\u001b[31msecond\\u001b[0m\\n"}')
  assert.ok(frames.includes('1│ first\n')); assert.ok(frames.includes('1│ second\n')); assert.ok(frames.some(s => s.includes('12s · ~$0.00 so far')))
  paid.write('{"type":"finished","reason":"cancelled","elapsedMs":12000,"estimatedComputeUsd":0.001}')
  paid.print('cancelled')
} finally { paid.close() }
assert.doesNotMatch(frames.join(''), /\x1b|(?:^|\n)cancelled\n/)
assert.match(frames.at(-1)!, /stopped by Ctrl\+C · 12s · the sandbox is ended · ~\$0.00 of compute/)
console.log('CI consent includes tracked secrets and bounded compute; split output, stopped billing and cancellation keep their meaning: PASS')
