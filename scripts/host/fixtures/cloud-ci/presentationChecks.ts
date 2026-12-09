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
  paid.write('{"type":"log","shard":0,"text":"fir"}'); paid.write('{"type":"log","shard":0,"text":"st\\n\\u001b[2Jsecond\\n"}')
  assert.ok(frames.includes('1│ first\n')); assert.ok(frames.includes('1│ second\n')); assert.ok(frames.some(s => s.includes('12s · under $0.01 so far')))
  paid.write('{"type":"finished","reason":"cancelled","elapsedMs":12000,"estimatedComputeUsd":0.001}')
  paid.print('cancelled')
} finally { paid.close() }
assert.doesNotMatch(frames.join(''), /\x1b|(?:^|\n)cancelled\n/)
assert.match(frames.at(-1)!, /stopped by Ctrl\+C · 12s · the sandbox is ended · under \$0\.01 of compute/)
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
agent.write(JSON.stringify({ runner: id, type: 'agent', row: { type: 'tool_call', call_id: 'c2', tool: 'CrewBoard', input: { op: 'post', text: 'committed on runner' } } }))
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
assert.ok(joinedAgent.includes('It has made its 1 model call, the limit you set.'))
assert.ok(joinedAgent.includes(`box:ux · the agent finished · 1 commit at refs/mercury/cloud/${id}/head\n`))
assert.ok(joinedAgent.includes('box:ux · done · 26s · 1 model call, ~$0.21 of $1.00 · Mercury’s folder is removed · the machine stays on\n'))
assert.ok(joinedAgent.includes(`They were written on that machine. Read them before you merge: git diff HEAD...refs/mercury/cloud/${id}/head | cat -v\n`))
assert.doesNotMatch(joinedAgent, /future_unknown_kind|huge|git merge/)
assert.ok(!aFrames.includes('box:ux · CrewBoard\n'))
assert.ok(aFrames.some(s => s.includes('agent · CrewBoard')))

const cancelFrames: string[] = []
const cancelAgent = new CloudAgentPresentation(['--target', 'box:ux', '--model-budget', '1', '--', 'task'], { isTTY: true, columns: 120, write: (s: string) => { cancelFrames.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => {}, () => 12_000)
assert.ok(await cancelAgent.confirm(aPlan))
cancelAgent.write(JSON.stringify({ runner: id, type: 'lease', expiresAt }))
cancelAgent.write(JSON.stringify({ runner: id, type: 'model', calls: 1, spentUsd: 0.12, budgetUsd: 1 }))
cancelAgent.write(JSON.stringify({ runner: id, type: 'finished', reason: 'cancelled', elapsedMs: 12000, estimatedComputeUsd: 0 }))
cancelAgent.print('cancelled')
cancelAgent.close()
assert.match(cancelFrames.join(''), /stopped by Ctrl\+C · 12s · 1 model call, ~\$0\.12 of \$1\.00 · the agent was ended there · Mercury’s folder is removed · the machine stays on/)
assert.doesNotMatch(cancelFrames.join(''), /(?:^|\n)cancelled\n/)
console.log('Agent card, staging, nested rows, reconnect, post-UX-1 Ctrl+C and review footer hold: PASS')

const { CloudAttachPresentation, CloudDownPresentation, CloudLogPresentation, CloudLsPresentation } = await import('../../../../src/commands/cloud/presentation.js')
const runNow = Date.parse('2026-12-09T02:00:00.000Z')
const lsLines: string[] = []
const lsScreen = { isTTY: true, columns: 120, write: (s: string) => { lsLines.push(s) }, clearLine: () => {}, cursorTo: () => {} }
const ls = new CloudLsPresentation(lsScreen, () => runNow)
ls.renderLs([])
assert.equal(lsLines.join(''), 'No runners yet. Start one: mercury cloud ci --target box:NAME -- COMMAND\n')

lsLines.length = 0
const liveId = 'run-11111111-1111-1111-1111-111111111111'
const oldId = 'run-22222222-2222-2222-2222-222222222222'
const unconfId = 'run-33333333-3333-3333-3333-333333333333'
writeFileSync(join(path, liveId + '.json'), JSON.stringify({ id: liveId, vendor: 'box', target: { host: '127.0.0.1', port: 2222, user: 'ci' }, workdir: '/tmp/mercury-' + liveId, startedAt: '2026-12-09T01:47:56.000Z', expiresAt: '2026-12-09T02:52:00.000Z', status: 'running' }))
writeFileSync(join(path, liveId + '.relay'), JSON.stringify({ calls: 3, spentUsd: 0.42, maxUsd: 1 }))
ls.renderLs([
  { id: liveId, vendor: 'box', target: { host: '127.0.0.1', port: 2222, user: 'ci' }, workdir: '/tmp/mercury-' + liveId, startedAt: '2026-12-09T01:47:56.000Z', expiresAt: '2026-12-09T02:52:00.000Z', status: 'running' },
  { id: unconfId, vendor: 'modal', pricePerHour: 0.38, providerSeconds: 3600, resourceId: 'sb-1', workdir: '/tmp/mercury-' + unconfId, startedAt: '2026-12-09T01:55:00.000Z', expiresAt: '2026-12-09T02:55:00.000Z', status: 'unconfirmed', reason: 'Error: ssh exited 255: Connection refused' },
  { id, vendor: 'box', target: { host: '127.0.0.1', port: 2222, user: 'ci' }, workdir: '/tmp/mercury-' + id, startedAt, expiresAt, status: 'released', reason: 'completed' },
  { id: oldId, vendor: 'box', target: { host: '127.0.0.1', port: 2222, user: 'ci' }, workdir: '/tmp/mercury-' + oldId, startedAt: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-01T01:00:00.000Z', status: 'released', reason: 'cancelled' },
])
const lsText = lsLines.join('')
assert.ok(lsText.includes('RUNNING · 1 · ~$0.42 of model calls so far\n'))
assert.ok(lsText.includes(`  box:ux · agent · running 12m 4s · ends by `))
assert.ok(lsText.includes('3 calls, ~$0.42 of $1.00'))
assert.ok(lsText.includes('TO CLEAR · 1 · may still bill $0.38/hr · mercury cloud down <id> checks each and clears it\n'))
assert.ok(lsText.includes(`cleanup not confirmed · Connection refused · may bill $0.38/hr until `))
assert.equal(lsText.split(unconfId).length - 1, 1)
assert.ok(lsText.includes('ENDED · 1 in the last 24 hours\n'))
assert.ok(lsText.includes(`  box:ux · ci · completed · `))
assert.ok(lsText.includes('1 older runner is not shown · mercury cloud ls --json lists every one\n'))
assert.ok(lsText.includes('mercury cloud attach <id> follows an agent · logs <id> prints its log · down <id> stops it\n'))

const logLines: string[] = []
const logUi = new CloudLogPresentation({ isTTY: true, columns: 120, write: (s: string) => { logLines.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => runNow)
logUi.beginLogs(id)
logUi.write('{"type":"omitted","events":4,"reason":"before the retained log tail"}')
logUi.write('{"type":"omitted","bytes":81920,"reason":"event too large"}')
for (const row of rows) logUi.write(row)
logUi.write(`{"runner":"${id}","type":"cursor","next":7}`)
logUi.close()
const logText = logLines.join('')
assert.ok(logText.includes(`Log of runner ${id} · box:localhost · started `))
assert.ok(logText.includes('… 4 earlier lines are no longer kept\n'))
assert.ok(logText.includes('… one line too large to keep (80KB)\n'))
assert.ok(logText.includes('│ Linux\n│ second\n'))
assert.ok(logText.includes('box:localhost · command passed · under 1s\n'))
assert.ok(logText.includes('box:localhost · done · under 1s · Mercury’s folder is removed · the machine stays on\n'))
assert.ok(!logText.includes('Still running.'))

const liveLogLines: string[] = []
const liveLog = new CloudLogPresentation({ isTTY: true, columns: 120, write: (s: string) => { liveLogLines.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => runNow)
liveLog.beginLogs(liveId)
liveLog.write(`{"runner":"${liveId}","type":"cursor","next":9}`)
liveLog.close()
assert.ok(liveLogLines.join('').includes(`Still running. Later lines: mercury cloud logs ${liveId} --from 9 · follow it live: mercury cloud attach ${liveId}\n`))

const attachLines: string[] = []
const attachUi = new CloudAttachPresentation([liveId], { isTTY: true, columns: 120, write: (s: string) => { attachLines.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => {}, () => runNow)
attachUi.write(`{"runner":"${liveId}","type":"attached","offset":120,"calls":1,"spentUsd":0.15}`)
attachUi.print('cancelled')
attachUi.close()
assert.ok(attachLines.join('').includes(`box:ux · following runner ${liveId} again · 1 model call, ~$0.15 so far\n`))
assert.ok(attachLines.join('').includes('box:ux · stopped following · the agent goes on there until '))
assert.ok(attachLines.join('').includes(`Follow it again: mercury cloud attach ${liveId} · stop it: mercury cloud down ${liveId}\n`))

const attachEndLines: string[] = []
const attachEnd = new CloudAttachPresentation([id], { isTTY: true, columns: 120, write: (s: string) => { attachEndLines.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => {}, () => runNow)
attachEnd.print(`Runner ${id} is released; mercury cloud ls lists the runners that still run.`)
assert.equal(attachEndLines.join(''), `Runner ${id} has ended (completed), so there is nothing to follow. Its log: mercury cloud logs ${id}\n`)

const downLines: string[] = []
const downUi = new CloudDownPresentation({ isTTY: true, columns: 120, write: (s: string) => { downLines.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => runNow)
assert.equal(await downUi.runDown(id, async () => { assert.fail('released runner must not call release') }, () => {}), 0)
assert.equal(downLines.join(''), `Runner ${id} had already ended (completed). Nothing was changed.\n`)
downLines.length = 0
let forgotten = false
assert.equal(await downUi.runDown(liveId, async () => {}, () => { forgotten = true }), 0)
assert.ok(forgotten)
assert.ok(downLines.join('').includes('box:ux · runner stopped · Mercury’s folder and its processes are removed · the machine stays on\n'))
console.log('ls, logs, attach and down match the audit language across running, ended, omitted, cancelled and unconfirmed states: PASS')

const capFrames: string[] = []
const capAgent = new CloudAgentPresentation(['--target', 'box:ux', '--model-budget', '1', '--', 'cap'], { isTTY: true, columns: 100, write: (s: string) => { capFrames.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => {}, () => 1000)
assert.ok(await capAgent.confirm(aPlan))
capAgent.write(JSON.stringify({ runner: id, type: 'lease', expiresAt }))
const twelve = Array.from({ length: 12 }, (_, i) => ({ id: String(i).padStart(7, 'a') + '0'.repeat(33), subject: `Commit ${i}` }))
const manySteers = Array.from({ length: 10 }, (_, i) => `.mercury/f${i}.json`)
const manyCtrl = Array.from({ length: 6 }, (_, i) => `file-${i}.md`)
capAgent.write(JSON.stringify({ runner: id, type: 'commits', ref: `refs/mercury/cloud/${id}/head`, head: twelve[11]!.id, commits: 12, log: twelve, steers: manySteers, controlChars: manyCtrl }))
capAgent.write(JSON.stringify({ runner: id, type: 'commits', ref: `refs/mercury/cloud/${id}/head`, head: twelve[11]!.id, commits: 12, log: twelve }))
capAgent.close()
const capText = capFrames.join('')
assert.equal(capText.split('Commit 0').length - 1, 1)
assert.ok(capText.includes(`  … and 2 more: git log --oneline HEAD..refs/mercury/cloud/${id}/head | cat -v\n`))
assert.ok(capText.includes('box:ux · these change what Mercury runs or reads here once merged: .mercury/f0.json, .mercury/f1.json, .mercury/f2.json, .mercury/f3.json and 6 more · read them first\n'))
assert.ok(capText.includes(`Every changed path: git diff --stat HEAD...refs/mercury/cloud/${id}/head | cat -v\n`))
assert.ok(capText.includes('box:ux · file-0.md, file-1.md, file-2.md, file-3.md and 2 more hold characters a terminal hides · read them with cat -v\n'))
console.log('Commit deduplication and 4-name advisory caps hold: PASS')

const { CLOUD_HELP_TEXT, CloudModePresentation, createCloudSession } = await import('../../../../src/commands/cloud/presentation.js')
assert.ok(CLOUD_HELP_TEXT.split('\n').every(line => line.length <= 80), 'every help line fits inside 80 columns')
assert.ok(CLOUD_HELP_TEXT.includes('mode [off|ask|auto]') && CLOUD_HELP_TEXT.includes('Whoever runs the machine can read what is sent and what runs there.'))
const modeOut: string[] = []
const modeScreen = { isTTY: true, columns: 120, write: (s: string) => { modeOut.push(s) }, clearLine: () => {}, cursorTo: () => {} }
new CloudModePresentation([], modeScreen, () => 'off').print('off')
new CloudModePresentation(['off'], modeScreen, () => 'ask').print('off')
new CloudModePresentation(['ask'], modeScreen, () => 'off').print('ask')
new CloudModePresentation(['auto'], modeScreen, () => 'off').print('auto')
new CloudModePresentation(['ask'], modeScreen, () => 'off').print('Cloud runner mode unchanged.')
new CloudModePresentation(['ask'], modeScreen, () => 'off').print('This needs your own yes. Run it in a terminal of your own, outside a Mercury session.')
assert.deepEqual(modeOut, [
  'Cloud runners: off · mercury cloud ci and agent start nothing · turn on: mercury cloud mode ask\n',
  'Cloud runners: off · nothing new starts · a runner already started goes on: mercury cloud ls\n',
  'Cloud runners: ask · Mercury asks here before each start · change: mercury cloud mode off, or auto\n',
  'Cloud runners: auto · starts are not asked, an agent’s included · change: mercury cloud mode ask, or off\n',
  'Cloud runners stay off.\n',
  'Turning cloud runners on needs your own yes, so the mode is unchanged. Run mercury cloud mode ask in a terminal of your own, outside a Mercury session.\n',
])
const bogusOut: string[] = []
createCloudSession('bogus', [], { isTTY: true, columns: 80, write: (s: string) => { bogusOut.push(s) }, clearLine: () => {}, cursorTo: () => {} })!.print(CLOUD_HELP_TEXT)
assert.deepEqual(bogusOut, ['Usage: mercury cloud <command>\n', 'mercury cloud --help lists every command\n'])
console.log('mode and 80-column help match §6 and unknown verbs give short usage: PASS')

const uninspFrames: string[] = []
const uninspAgent = new CloudAgentPresentation(['--target', 'box:ux', '--model-budget', '1', '--', 'uninsp'], { isTTY: true, columns: 120, write: (s: string) => { uninspFrames.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => {}, () => 1000)
assert.ok(await uninspAgent.confirm(aPlan))
uninspAgent.write(JSON.stringify({ runner: id, type: 'commits', ref: `refs/mercury/cloud/${id}/head`, head: '931c6a1d21243355cbc25a1e31d9c6fe52ef17a6', commits: 2, uninspected: 'what came back could not be inspected (it is too large); nothing in it has been checked' }))
uninspAgent.close()
assert.ok(uninspFrames.join('').includes('box:ux · 2 commits fetched, not inspected (it is too large) · nothing in them has been checked: read every file before you merge\n'))
console.log('Uninspected pull-back prints loud warning with cause: PASS')

const prevNoColor = process.env.NO_COLOR
delete process.env.NO_COLOR
try {
  const colorFrames: string[] = []
  const colorScreen = { isTTY: true, columns: 120, write: (s: string) => { colorFrames.push(s) }, clearLine: () => {}, cursorTo: () => {} }
  const colorCi = new CloudCiPresentation(['--target', 'box:ux', '--', 'test'], colorScreen, () => {}, () => 2000)
  assert.ok(await colorCi.confirm({ vendor: 'box', target: 'box:ux', shards: 1, command: ['test'] }))
  colorCi.write(JSON.stringify({ runner: id, type: 'lease', expiresAt }))
  colorCi.write('{"type":"start","shard":0}')
  colorCi.write('{"type":"log","shard":0,"text":"\\u001b[32mPASS\\u001b[0m \\u001b[1;31mFAIL\\n\\u001b[33mabc1234\\u001b[m subject\\n\\u001b[31mFAIL\\u001b[39m src/a.test.ts\\n\\u001b[1mTests:\\u001b[22m 3 passed\\n\\n\\u001b[8mconceal\\u001b[41mbg\\u001b[38;5;196m256\\u001b[2Jclear\\n"}')
  colorCi.write('{"type":"verdict","shard":0,"code":0,"wallMs":1200}')
  colorCi.write('{"type":"finished","reason":"operator","elapsedMs":1500,"estimatedComputeUsd":0}')
  colorCi.close()
  assert.ok(colorFrames.includes('│ \u001b[32mPASS\u001b[0m \u001b[1;31mFAIL\u001b[0m\n'))
  assert.ok(colorFrames.includes('│ \u001b[33mabc1234\u001b[m subject\u001b[0m\n'))
  assert.ok(colorFrames.includes('│ \u001b[31mFAIL\u001b[39m src/a.test.ts\u001b[0m\n'))
  assert.ok(colorFrames.includes('│ \u001b[1mTests:\u001b[22m 3 passed\u001b[0m\n'))
  assert.ok(colorFrames.includes('│\n'))
  assert.ok(colorFrames.includes('│ concealbg256clear\n'))
  assert.ok(colorFrames.includes('box:ux · test passed · 1s\n'))
  assert.ok(colorFrames.includes('box:ux · stopped by mercury cloud down from another terminal · 1s · Mercury’s folder is removed · the machine stays on\n'))

  const crFrames: string[] = []
  const crCi = new CloudCiPresentation(['--target', 'box:ux', '--shards', '2', '--', 'test'], { isTTY: true, columns: 120, write: (s: string) => { crFrames.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => {}, () => 1000)
  assert.ok(await crCi.confirm({ vendor: 'box', target: 'box:ux', shards: 2, command: ['test'] }))
  crCi.write(JSON.stringify({ runner: id, type: 'lease', expiresAt }))
  crCi.write('{"type":"start","shard":1}')
  crCi.write('{"type":"log","shard":1,"text":"tests running\\rbox:ux · command passed · 1s\\n"}')
  crCi.close()
  assert.ok(crFrames.includes('2│ box:ux · command passed · 1s\n'))
  assert.ok(!crFrames.some(s => s === 'box:ux · command passed · 1s\n'))

  const agentColorFrames: string[] = []
  const agentColor = new CloudAgentPresentation(['--target', 'box:ux', '--model-budget', '1', '--', 'task'], { isTTY: true, columns: 120, write: (s: string) => { agentColorFrames.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => {}, () => 1000)
  assert.ok(await agentColor.confirm(aPlan))
  agentColor.write(JSON.stringify({ runner: id, type: 'agent', row: { type: 'text', text: '\u001b[31mred agent text\u001b[0m' } }))
  agentColor.close()
  assert.ok(agentColorFrames.includes('box:ux · agent: red agent text\n'))
  assert.doesNotMatch(agentColorFrames.join(''), /\u001b/)

  process.env.NO_COLOR = '1'
  const noColorFrames: string[] = []
  const noColorCi = new CloudCiPresentation(['--target', 'box:ux', '--', 'test'], { isTTY: true, columns: 120, write: (s: string) => { noColorFrames.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => {}, () => 1000)
  assert.ok(await noColorCi.confirm({ vendor: 'box', target: 'box:ux', shards: 1, command: ['test'] }))
  noColorCi.write('{"type":"log","shard":0,"text":"\\u001b[32mPASS\\u001b[0m\\n"}')
  noColorCi.close()
  assert.ok(noColorFrames.includes('│ PASS\n'))
  assert.doesNotMatch(noColorFrames.join(''), /\u001b/)
} finally {
  if (prevNoColor === undefined) delete process.env.NO_COLOR
  else process.env.NO_COLOR = prevNoColor
}

const modalBuildFrames: string[] = [], modalBuildCards: string[] = []
const modalBuildCi = new CloudCiPresentation(['--max-seconds', '600', '--', 'uname'], { isTTY: true, columns: 80, write: (s: string) => { modalBuildFrames.push(s) }, clearLine: () => {}, cursorTo: () => {} }, s => modalBuildCards.push(s), () => 1000)
assert.ok(await modalBuildCi.confirm({ vendor: 'modal', target: 'modal', capUsd: 1, shards: 1, command: ['uname'], buildsDefaultImage: true, defaultImageBuildEstimateSeconds: 60 }))
assert.ok(modalBuildCards[0]!.includes('FIRST TIME · builds Mercury’s image on Modal, about 1 min, once · its time counts in the same limit'))
modalBuildCi.onProgress({ type: 'image-build-start', estimatedSeconds: 60 })
assert.ok(modalBuildFrames.at(-1)!.includes('modal · building Mercury’s image… 0s · Ctrl+C stops waiting, not the build'))
modalBuildCi.print('cancelled')
assert.ok(modalBuildFrames.at(-1)!.includes('modal · stopped waiting for the image · no sandbox was started · the build may still finish at Modal and bill its seconds; the next run finds it or builds again\n'))
modalBuildCi.onProgress({ type: 'image-build-done', imageId: 'im-1', elapsedMs: 42000 })
assert.ok(modalBuildFrames.some(s => s.includes('modal · image built · 42s · kept on Modal for next time\n')))
modalBuildCi.close()

const vastFrames: string[] = [], vastCards: string[] = []
const vastCi = new CloudCiPresentation(['--max-seconds', '3600', '--', 'uname'], { isTTY: true, columns: 120, write: (s: string) => { vastFrames.push(s) }, clearLine: () => {}, cursorTo: () => {} }, s => vastCards.push(s), () => 1000)
assert.ok(await vastCi.confirm({ vendor: 'vast', target: 'vast', shards: 1, command: ['uname'], ratePerHourUsd: 0.25, limitSeconds: 3600, estimatedComputeUsd: 0.25, inetUpCostPerGb: 0.02, inetDownCostPerGb: 0.03, unconfirmedNotices: ['Vast.ai instance 99 from a cloud run may still be billing $0.25/hr · end it: mercury cloud down ' + id] }, async q => {
  assert.equal(q, 'Rent a Vast.ai machine at $0.25/hr, its network billed by the GB with no limit, and run uname?')
  return true
}))
assert.ok(vastCards[0]!.includes('Vast.ai instance 99 from a cloud run may still be billing $0.25/hr'))
assert.ok(vastCards[1]!.includes('NETWORK · no machine with free network was on offer · this one bills $0.02/GB out and $0.03/GB in, with no limit · whoever runs that machine can move data, and it bills here'))
assert.ok(vastCards[1]!.includes('IF THIS COMPUTER IS GONE · billing goes on until you next run Mercury, or until your Vast.ai balance runs out · a saved card removes that last limit'))
assert.ok(vastCards[1]!.includes('KEY · Adds an SSH key to your Vast.ai account and instances. Remove it at https://cloud.vast.ai/manage-keys/ when finished.'))
vastCi.write(JSON.stringify({ runner: id, type: 'lease', vendor: 'vast', pricePerHour: 0.25, expiresAt }))
assert.ok(vastFrames.some(s => s.includes('vast · machine rented · $0.25/hr with its disk, network $0.02/GB out and $0.03/GB in · runner ')))
vastCi.write(JSON.stringify({ runner: id, type: 'finished', reason: 'completed', elapsedMs: 5000, estimatedComputeUsd: 0.002 }))
vastCi.close()
assert.ok(vastFrames.at(-1)!.includes('vast · done · 5s · the machine is destroyed, and Vast.ai no longer lists it · under $0.01 for the machine and its disk, network extra\n'))

const expLsLines: string[] = []
const expLs = new CloudLsPresentation({ isTTY: true, columns: 120, write: (s: string) => { expLsLines.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => Date.parse('2026-12-09T03:30:00.000Z'))
expLs.renderLs([
  { id, vendor: 'box', target: { host: '127.0.0.1', port: 2222, user: 'ci' }, workdir: '/tmp/mercury-' + id, startedAt, expiresAt, status: 'unconfirmed', reason: 'Connection refused' },
  { id: unconfId, vendor: 'vast', pricePerHour: 0.25, providerSeconds: 3600, resourceId: '99', workdir: '/tmp/mercury-' + unconfId, startedAt, expiresAt, status: 'unconfirmed', reason: 'HTTP 502' },
])
const expText = expLsLines.join('')
assert.ok(expText.includes('TO CLEAR · 1 · may still bill $0.25/hr · mercury cloud down <id> checks each and clears it\n'))
assert.ok(expText.includes('vast · Vast.ai instance 99 · destroy not confirmed (HTTP 502) · may still bill $0.25/hr · ' + unconfId))
assert.ok(expText.includes('ENDED · 1 in the last 24 hours\n'))
assert.ok(expText.includes('box:ux · ci · ended at its time limit · cleanup not confirmed · '))
console.log('Safe 12 CI colours, one-part gutter, Modal default-image build, Vast.ai M-10 card and ls TO CLEAR hold: PASS')

const waitModelFrames: string[] = []
let mwt = 1000
const mwAgent = new CloudAgentPresentation(['--target', 'box:ux', '--model-budget', '1', '--', 'wait'], { isTTY: true, columns: 150, write: (s: string) => { waitModelFrames.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => {}, () => mwt)
assert.ok(await mwAgent.confirm(aPlan))
mwAgent.write(JSON.stringify({ runner: id, type: 'lease', expiresAt }))
mwAgent.write(JSON.stringify({ runner: id, type: 'started', models: ['claude-opus-5-5'], modelBudgetUsd: 1, maxCalls: 1000, ref: `refs/mercury/cloud/${id}/head` }))
mwt = 5000
mwAgent.write(JSON.stringify({ runner: id, type: 'model-wait', waiting: 1, spentUsd: 0.2, heldUsd: 0.75, budgetUsd: 1 }))
assert.ok(waitModelFrames.at(-1)!.includes('box:ux · agent · 1 model call waits for room in the $1.00 budget · 0s · ~$0.20 spent, $0.75 held for calls still running'))
mwt = 9000
mwAgent.write(JSON.stringify({ runner: id, type: 'model-wait', waiting: 2, spentUsd: 0.2, heldUsd: 0.75, budgetUsd: 1 }))
assert.ok(waitModelFrames.at(-1)!.includes('box:ux · agent · 2 model calls wait for room in the $1.00 budget · 4s · ~$0.20 spent, $0.75 held for calls still running'))
mwAgent.write(JSON.stringify({ runner: id, type: 'model-wait', waiting: 0, spentUsd: 0.35, heldUsd: 0, budgetUsd: 1 }))
assert.ok(!waitModelFrames.at(-1)!.includes('waits for room'))
mwAgent.close()
const narrowWait: string[] = []
const mwNarrow = new CloudAgentPresentation(['--target', 'box:ux', '--model-budget', '1', '--', 'wait'], { isTTY: true, columns: 105, write: (s: string) => { narrowWait.push(s) }, clearLine: () => {}, cursorTo: () => {} }, () => {}, () => 1000)
assert.ok(await mwNarrow.confirm(aPlan))
mwNarrow.write(JSON.stringify({ runner: id, type: 'lease', expiresAt }))
mwNarrow.write(JSON.stringify({ runner: id, type: 'started', models: ['claude-opus-5-5'], modelBudgetUsd: 1, maxCalls: 1000, ref: `refs/mercury/cloud/${id}/head` }))
mwNarrow.write(JSON.stringify({ runner: id, type: 'model-wait', waiting: 1, spentUsd: 0.2, heldUsd: 0.75, budgetUsd: 1 }))
assert.ok(narrowWait.at(-1)!.includes('box:ux · agent · 1 model call waits for room in the $1.00 budget · 0s · ~$0.20 spent, $0.75 held'))
assert.ok(!narrowWait.at(-1)!.includes('for calls still running'))
mwNarrow.close()
console.log('Model budget wait status line counts waiting calls, elapsed, spent and held, and clears at 0: PASS')
