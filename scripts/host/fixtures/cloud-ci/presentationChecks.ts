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

assert.ok(card[1]!.includes('SEEN BY · Modal runs the sandbox and can read what is sent and everything that runs there'))
const nonMinute = new CloudCiPresentation(['--max-seconds', '947', '--', 'test'], screen, s => card.push(s), () => now)
assert.equal(await nonMinute.confirm({ vendor: 'modal', capUsd: 5, target: 'modal:im-proof', shards: 1, command: ['test'] }, async () => false), false)
assert.ok(card.at(-1)!.includes('Modal stops it after 15m 47s'))

const boxDir = join(hostDirectory(), 'boxes')
mkdirSync(boxDir, { recursive: true })
writeFileSync(join(boxDir, 'ux.json'), JSON.stringify({ name: 'ux', kind: 'ssh', target: { host: '127.0.0.1', port: 2222, user: 'ci' }, os: 'linux', arch: 'arm64', home: '/home/ci', memoryGb: 4, unifiedMemory: false, gpus: [], engines: [], bankPaths: [], discoveredAt: startedAt }))

const waitFrames: string[] = []
let wt = 0
const waitScreen = { isTTY: true, columns: 120, write: (s: string) => { waitFrames.push(s) }, clearLine: () => {}, cursorTo: () => {} }
const waitCi = new CloudCiPresentation(['--target', 'box:ux', '--', 'test'], waitScreen, () => {}, () => wt)
assert.ok(await waitCi.confirm({ vendor: 'box', target: 'box:ux', shards: 1, command: ['test'] }))
wt = 30_000
waitCi.write(JSON.stringify({ runner: id, type: 'lease', expiresAt }))
waitCi.write('{"type":"verdict","shard":0,"code":1,"wallMs":30000}')
assert.ok(waitFrames.at(-1)!.includes('removing Mercury’s folder… 0s'))
waitCi.write('{"type":"finished","reason":"failed","elapsedMs":30000,"estimatedComputeUsd":0}')
waitCi.close()
assert.ok(!waitFrames.some(line => line.includes('Its log again:')))

const { CloudAgentPresentation } = await import('../../../../src/commands/cloud/presentation.js')
const aFrames: string[] = [], aCards: string[] = []
let at = 0
const aScreen = { isTTY: true, columns: 60, write: (s: string) => { aFrames.push(s) }, clearLine: () => {}, cursorTo: () => {} }
const agent = new CloudAgentPresentation(['--target', 'box:ux', '--model-budget', '1', '--', 'Make the file and commit it'], aScreen, s => aCards.push(s), () => at)
const aPlan = { target: 'box:ux', vendor: 'box' as const, models: ['claude-opus-5-5'], modelBudgetUsd: 1, maxCalls: 1000, callsInFlight: 4 }
assert.equal(await agent.confirm(aPlan, async q => { assert.equal(q, 'Start the agent on box:ux, with up to $1.00 of model calls?'); return false }), false)
assert.equal(aFrames.length, 0)
assert.ok(await agent.confirm(aPlan))
assert.ok(aCards[1]!.includes('SEEN BY · whoever runs box:ux can read what is sent and everything that runs there'))
assert.ok(aCards[1]!.includes('RETURNS · its commits as refs/mercury/cloud/<runner>/head · nothing is merged or checked out · they were written on that machine: read them before you merge'))
agent.write(JSON.stringify({ runner: id, type: 'lease', expiresAt }))
agent.write(JSON.stringify({ runner: id, type: 'staged', commit: '37afbd79c2def2a94854d2a3c8e31d1533453dde', uploaded: ['node', 'build'], uploadedBytes: 85890313 }))
agent.write(JSON.stringify({ runner: id, type: 'started', models: ['claude-opus-5-5'], modelBudgetUsd: 1, maxCalls: 1000, ref: `refs/mercury/cloud/${id}/head` }))
agent.write(JSON.stringify({ runner: id, type: 'agent', row: { type: 'session', model: 'claude-opus-5-5', huge: 'x'.repeat(200) } }))
agent.write(JSON.stringify({ runner: id, type: 'agent', row: { type: 'future_unknown_kind', data: 123 } }))
agent.write(JSON.stringify({ runner: id, type: 'agent', row: { type: 'tool_call', call_id: 'c1', tool: 'Bash', input: { command: 'sleep 35; echo hi' } } }))
at = 12_000
agent.write(JSON.stringify({ runner: id, type: 'agent', row: { type: 'tool_update', call_id: 'c1', elapsed_s: 12 } }))
agent.write(JSON.stringify({ runner: id, type: 'agent', row: { type: 'tool_result', call_id: 'c1', status: 'error', output: '<tool_use_error>Exit code 2</tool_use_error>\nmore' } }))
agent.write(JSON.stringify({ runner: id, type: 'board', kind: 'result', about: 'README.md', text: 'committed on runner' }))
agent.write(JSON.stringify({ runner: id, type: 'commits', ref: `refs/mercury/cloud/${id}/head`, head: '931c6a1d21243355cbc25a1e31d9c6fe52ef17a6', commits: 1, log: [{ id: '931c6a1d21243355cbc25a1e31d9c6fe52ef17a6', subject: 'Add README line' }], steers: ['.mercury/settings.json'], links: [{ path: 'AGENTS.md', target: '../outside' }], collides: [['AGENTS.md', 'agents.md']], controlChars: ['AGENTS.md'] }))
at = 20_000
agent.write(JSON.stringify({ runner: id, type: 'reconnecting', words: 'Timeout, server 127.0.0.1 not responding.', waitMs: 5000 }))
at = 26_000
agent.write(JSON.stringify({ runner: id, type: 'agent', row: { type: 'text', text: 'First line.\nSecond line.' } }))
agent.write(JSON.stringify({ runner: id, type: 'agent', row: { type: 'outcome', status: 'failed', error: { message: 'API Error: This cloud runner has made its 1 model calls; start it again with a larger --max-calls to go on.' } } }))
agent.write(JSON.stringify({ runner: id, type: 'model', calls: 1, spentUsd: 0.21, budgetUsd: 1 }))
agent.write(JSON.stringify({ runner: id, type: 'returned', code: 0, ref: `refs/mercury/cloud/${id}/head`, head: '931c6a1d21243355cbc25a1e31d9c6fe52ef17a6', commits: 1 }))
agent.write(JSON.stringify({ runner: id, type: 'finished', reason: 'completed', elapsedMs: 26000, estimatedComputeUsd: 0 }))
agent.close()
const joinedAgent = aFrames.join('')
assert.ok(joinedAgent.includes('Mercury’s build and Node sent (86 MB), kept on the machine for next time'))
assert.ok(joinedAgent.includes('box:ux · Bash · sleep 35; echo hi\n'))
assert.ok(joinedAgent.includes('box:ux · Bash did not work · Exit code 2\n'))
assert.ok(joinedAgent.includes('box:ux · on the agent’s own board, not yours · result · README.md: committed on runner\n'))
assert.ok(joinedAgent.includes(`box:ux · 1 commit fetched · 931c6a1 · refs/mercury/cloud/${id}/head\n`))
assert.ok(joinedAgent.includes('  931c6a1 Add README line\n'))
assert.ok(joinedAgent.includes('box:ux · these change what Mercury runs or reads here once merged: .mercury/settings.json · read them first\n'))
assert.ok(joinedAgent.includes('box:ux · links in it: AGENTS.md → ../outside\n'))
assert.ok(joinedAgent.includes('box:ux · names that collide on this disk: AGENTS.md / agents.md\n'))
assert.ok(joinedAgent.includes('box:ux · AGENTS.md holds characters a terminal hides · read it with cat -v\n'))
assert.ok(joinedAgent.includes('box:ux · connection lost · Timeout, server 127.0.0.1 not responding.\n'))
assert.ok(joinedAgent.includes('box:ux · connected again after 6s\n'))
assert.ok(joinedAgent.includes('box:ux · agent: First line.\n  Second line.\n'))
assert.ok(joinedAgent.includes('It has made its 1 model calls, the limit you set.'))
assert.ok(joinedAgent.includes(`box:ux · the agent finished · 1 commit at refs/mercury/cloud/${id}/head\n`))
assert.ok(joinedAgent.includes('box:ux · done · 26s · 1 model calls, ~$0.21 of $1.00 · Mercury’s folder is removed · the machine stays on\n'))
assert.ok(joinedAgent.includes(`They were written on that machine. Read them before you merge: git diff HEAD...refs/mercury/cloud/${id}/head | cat -v\n`))
assert.doesNotMatch(joinedAgent, /future_unknown_kind|huge|git merge/)

const cancelFrames: string[] = []
const cancelAgent = new CloudAgentPresentation(['--target', 'box:ux', '--model-budget', '1', '--', 'task'], { isTTY: true, columns: 120, write: (s: string) => { cancelFrames.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => {}, () => 12_000)
assert.ok(await cancelAgent.confirm(aPlan))
cancelAgent.write(JSON.stringify({ runner: id, type: 'lease', expiresAt }))
cancelAgent.write(JSON.stringify({ runner: id, type: 'model', calls: 1, spentUsd: 0.12, budgetUsd: 1 }))
cancelAgent.write(JSON.stringify({ runner: id, type: 'finished', reason: 'cancelled', elapsedMs: 12000, estimatedComputeUsd: 0 }))
cancelAgent.print('cancelled')
cancelAgent.close()
assert.match(cancelFrames.join(''), /stopped following on Ctrl\+C · 12s · 1 model calls, ~\$0\.12 of \$1\.00 · the agent may still be running there until \d\d:\d\d: check the machine/)
assert.doesNotMatch(cancelFrames.join(''), /(?:^|\n)cancelled\n/)
console.log('Agent card, staging, nested rows, reconnect, truthful Ctrl+C and review footer hold: PASS')
