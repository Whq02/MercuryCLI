#!/usr/bin/env bun
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { HostRunner } from '../../src/models/hosting/ssh.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { captureDriverOrExit, captureEngineEntry, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const driver = captureDriverOrExit()
const dist = builtDist()
const node = nodeBinPath()
const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[]) => void }
const work = mkdtempSync(join(tmpdir(), 'ci-usd-'))
const home = join(work, 'home'), repo = join(work, 'repo'), config = join(work, 'config')
const frames = process.argv[2] === '--frames' ? process.argv[3] : undefined
let failures = 0
function check(label: string, ok: boolean, detail: unknown): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ' — ' + JSON.stringify(detail).slice(-2200)}`)
}
const key = 'vast-stand-in-budget'
let starts = 0, stops = 0, charges = 0
const now = Math.floor(Date.now() / 1000)
const vast = createServer((req, res) => {
  let text = ''
  req.setEncoding('utf8').on('data', part => { text += part }).on('end', () => {
    const path = new URL(req.url!, 'http://127.0.0.1').pathname
    const answer = (value: object): void => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value)) }
    if (req.headers.authorization !== 'Bearer ' + key) return res.writeHead(401).end()
    if (path === '/api/v0/bundles/') return answer({ offers: [{ id: 41, gpu_name: 'RTX 4090', gpu_ram: 24576, num_gpus: 1, dph_total: 0.50, inet_up_cost: 0.01, inet_down_cost: 0, verification: 'verified', reliability: 0.999, direct_port_count: 10, rentable: true, rented: false, cuda_max_good: 12.4, disk_space: 100 }] })
    if (path === '/api/v0/ssh/') return answer(req.method === 'POST' ? { success: true, key: { public_key: JSON.parse(text).ssh_key } } : { ssh_keys: [] })
    if (path === '/api/v0/asks/41/') { starts++; return answer({ success: true, new_contract: 73 }) }
    if (path === '/api/v0/instances/73/' && req.method === 'DELETE') { stops++; return answer({ success: true }) }
    if (path === '/api/v0/instances/73/') return answer({ instances: { id: 73, actual_status: 'running', dph_total: 0.55, start_date: now } })
    if (path === '/api/v1/instances/') return answer({ success: true, instances: [], instances_found: 0, total_instances: 0, next_token: null })
    if (path === '/api/v0/charges/') {
      charges++
      if (!req.url?.includes('after_token')) return answer({ success: true, results: [{ source: 'instance-74', amount: 20 }], next_token: 'more' })
      return answer({ success: true, results: [{ source: 'instance-73', start: now, end: Math.floor(Date.now() / 1000), amount: 0.12, items: [{ type: 'gpu', amount: 0.02 }, { type: 'bwu', amount: 0.10 }] }], next_token: null })
    }
    res.writeHead(404).end()
  })
})
await new Promise<void>(ready => vast.listen(0, '127.0.0.1', ready))
const ci = `'${node.replaceAll('\\', '/')}' '${dist.replaceAll('\\', '/')}' cloud ci`
const run = `${ci} run --target vast:41 --max-seconds 3600 --max-network-usd 0.5 -- sh -c 'echo from CI'`
const fixture = await startFixtureApi([
  { kind: 'text', text: 'FIRST-REPLY' },
  { kind: 'tool_use', name: 'Bash', input: { command: `${run}; ${ci} status; ${run}`, description: 'cloud CI' } },
  { kind: 'text', text: 'BUDGET-SEEN' },
  { kind: 'tool_use', name: 'Bash', input: { command: `${ci} run --target modal --max-seconds 3600 -- true; ${ci} status`, description: 'cloud CI' } },
  { kind: 'text', text: 'MODAL-SEEN' },
  { kind: 'text', text: 'CHANGE-SEEN' },
  { kind: 'text', text: 'ok', whenBody: '{"role":"user","content":"test"}' },
], { jsonForNonStream: true })
try {
  mkdirSync(repo); mkdirSync(home)
  const git = (...args: string[]): void => { execFileSync('git', ['-c', 'user.name=Proof', '-c', 'user.email=proof@example.invalid', ...args], { cwd: repo }) }
  git('init', '-q'); git('commit', '--allow-empty', '-qm', 'test')
  seedFirstRun(config, [repo])
  const seeded = join(config, '.mercury.json')
  writeFileSync(seeded, JSON.stringify({ ...JSON.parse(readFileSync(seeded, 'utf8')), primaryApiKey: FIXTURE_API_KEY }))
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ cloudRunners: { mode: 'off' }, guardrails: { allow: ['Bash'] }, view: { reducedMotion: true }, activity: { tips: { enabled: false } } }))
  const windows = process.platform === 'win32' ? {
    ...Object.fromEntries(['SystemRoot', 'SystemDrive', 'windir', 'ProgramData', 'ComSpec', 'PATHEXT'].map(name => [name, process.env[name]])),
    USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: work, TMP: work,
  } : {}
  const env = { ...windows, PATH: process.env.PATH, HOME: home, TMPDIR: tmpdir(), LANG: 'en_US.UTF-8', ANTHROPIC_BASE_URL: fixture.url, MERCURY_CONFIG_DIR: config, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_VAST_API_BASE: `http://127.0.0.1:${(vast.address() as { port: number }).port}/api/v0`, MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0', BROWSER: '/usr/bin/true' }
  Object.assign(process.env, env)
  const { saveVendorKey } = await import('../../src/models/hosting/vendors/client.ts')
  saveVendorKey('vast', key)
  const { modalSetup } = await import('../../src/models/hosting/vendors/modal.ts')
  const { venvPythonPath } = await import('../../src/platform/host-os/programs.ts')
  const { userHomeDir } = await import('../../src/platform/host-os/files.ts')
  if (userHomeDir() !== home) throw new Error('Modal fixture requires its own empty home')
  const calls: string[] = []
  let version = '', answers = false
  const runner: HostRunner = {
    tunnel: () => { throw new Error('unexpected tunnel') },
    run: async (command, args) => {
      if (command === 'ssh-keygen') {
        if (args.includes('-t')) writeFileSync(args.at(-1)!, 'fixture')
        return 'ssh-ed25519 AAAA'
      }
      if (args[2] === 'venv') {
        const stub = venvPythonPath(args[3]!)
        mkdirSync(dirname(stub), { recursive: true })
        writeFileSync(stub, '')
        return ''
      }
      if (args[2] === 'pip') { version = args.at(-1)!; return '' }
      if (args[3] === '--version') return version
      if (args[1] === '-c' && args.length === 3) return '3 13 fixture'
      calls.push(args[3]!)
      if (args[3] === 'ensure-image') return JSON.stringify({ id: 'im-standin' })
      if (args[3] === 'open') throw new Error('lost the reply to open')
      if (args[3] === 'end' && answers) return ''
      throw new Error('lost the reply to end')
    },
  }
  const signal = new AbortController().signal
  const setup = await modalSetup(signal, runner)
  await setup!.run(signal, () => {})
  saveVendorKey('modal', 'ak-ci-standin:as-ci-standin')
  const down = '\x1b[B'
  const gate = (awaitText: string, data: string, mark?: string) => ({ requireAwait: true, awaitText, awaitSettleTicks: 3, data, ...(mark ? { mark } : {}) })
  const sends = [
    { ...gate('↑↓', '\r'), awaitPattern: BOOT_FACE_READY },
    gate('Type a prompt', 'hello\r'), gate('FIRST-REPLY', '/cloud\r'), gate('MY COMPUTERS', '\r'),
    gate('› Let the agent handle it', '\r', 'ci'), gate('Which provider?', down, 'providers'), gate('› Vast.ai', '\r'),
    gate('Total budget for Vast.ai, in USD', '1\r', 'amount'), gate('Give this chat $1.00 for CI on Vast.ai?', down, 'confirm'),
    gate('› Give $1.00 and start CI', '\r'), gate('Gave this chat $1.00', '\x1b', 'given'),
    gate('BUDGET-SEEN', '/cloud\r'), gate('MY COMPUTERS', '\r'), gate('Take it back', down.repeat(3), 'status'),
    gate('› Add a provider', '\r'), gate('Which provider?', down), gate('› Modal', '\r'),
    gate('Total budget for Modal, in USD', '0.01\r'), gate('Give this chat $0.01 for CI on Modal?', down, 'modal'),
    gate('› Give $0.01 and start CI', '\r'), gate('Gave this chat $0.01', '\x1b'),
    gate('MODAL-SEEN', '/cloud\r'), gate('MY COMPUTERS', '\r'), gate('Take it back', down.repeat(2), 'both'),
    gate('› Change budget · Vast.ai', '\r'), gate('Total budget for Vast.ai, in USD', '\x7f2\r', 'change'),
    gate('Give this chat $2.00 for CI on Vast.ai?', down), gate('› Change budget to $2.00', '\r'),
    gate('Gave this chat $2.00', '\x1b'), gate('CHANGE-SEEN', '/cloud\r'), gate('MY COMPUTERS', '\r'), gate('Take it back', down, 'changed'),
    gate('› Take it back', '\r'), gate('Vast.ai budget taken back', '', 'withdrawn'),
  ]
  const out = join(work, 'panel.json'), cfg = join(work, 'panel.cfg.json')
  writeFileSync(cfg, JSON.stringify({ argv: [node, dist], cwd: repo, cols: 80, rows: 32, total: 300, sends, readyText: 'Vast.ai budget taken back', readySettleTicks: 3, stableTicks: 3, out }))
  const engine = spawn(driver.python, [captureEngineEntry(driver, join(import.meta.dir, '..', '..')), cfg], { env, stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  engine.stderr.on('data', (part: Buffer) => { stderr += part.toString('utf8') })
  const wall = setTimeout(() => engine.kill('SIGKILL'), vshotBudgetMs(120_000))
  const status = await new Promise<number | null>(done => engine.on('exit', code => { clearTimeout(wall); done(code) }))
  type Grid = Array<Array<{ c: string }>>
  const captured = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) as { marks?: Array<{ label: string; grid: Grid }>; grid?: Grid } : {}
  const asText = (grid: Grid): string => grid.map(row => row.map(cell => cell.c).join('').trimEnd()).join('\n')
  const marks = new Map(captured.marks?.map(mark => [mark.label, asText(mark.grid)]) ?? [])
  if (captured.grid) marks.set('last', asText(captured.grid))
  const frame = (name: string): string => (marks.get(name) ?? '').replace(/[│\s]+/g, ' ')
  if (frames) {
    mkdirSync(frames, { recursive: true })
    for (const [mark, text] of marks) writeFileSync(join(frames, `${mark}.txt`), text + '\n')
  }
  const requests = fixture.messageRequests().map(request => JSON.stringify(request.body))
  const note = requests.find(body => body.includes('mercury cloud ci run --target vast')) ?? ''
  const report = JSON.stringify((fixture.messageRequests().at(-1)?.body as { messages?: unknown[] } | undefined)?.messages ?? [])
  check('the 80-column drive delivered every key', status === 0, { status, stderr: stderr.slice(-400), last: frame('last') })
  check('CI opens on the agent, with Manual setup below, then asks only the provider and total', frame('ci').includes('› Let the agent handle it') && frame('ci').includes('Manual setup') && frame('providers').includes('Modal') && frame('amount').includes('Other providers have separate budgets'), [...marks.keys()])
  check('the one confirmation says what goes, who may start and how Vast.ai can go over', ['The agent chooses commands', 'commit and tracked changes', 'Your key stays here', 'Vast.ai has no hard stop', 'timer on the machine', 'network limits'].every(part => frame('confirm').includes(part)), frame('confirm'))
  check('the chat receives the budget facts and both commands, not a key, and no CI profile was needed', note.includes('$1.00 left') && note.includes('mercury cloud ci status') && !requests.some(body => body.includes(key) || body.includes('as-ci-standin')) && !existsSync(join(repo, '.mercury', 'cloud-ci.json')), note.slice(-900))
  check('the first rental comes back dearer, is destroyed, and its charge alone from the second page leaves too little for another start', starts === 1 && stops === 1 && charges === 2 && report.includes('$0.12 spent (billed)') && report.includes('$0.88 left') && report.includes('needs $1.00'), { starts, stops, charges, report: report.slice(-1200) })
  check('the panel shows all four amounts and take-back, and the operator can end it from here', ['Vast.ai', '$1.00 total', '$0.12 spent (billed)', '$0.00 reserved', '$0.88 left', 'Taking it back stops'].every(part => frame('status').includes(part)) && frame('withdrawn').includes('Vast.ai budget taken back'), frame('status'))
  check('the Modal card explains the lifetime and extras; one cent cannot buy an hour and the Vast.ai remainder stays separate', frame('modal').includes('Modal enforces the lifetime') && frame('modal').includes('Volumes and network cost extra') && frame('both').includes('$0.88 left') && frame('both').includes('Modal · $0.01 total') && report.includes('needs $0.379872') && report.includes('$0.01 left'), { both: frame('both'), report: report.slice(-1400) })
  check('changing one total keeps its spend and leaves the other provider alone', frame('change').includes('keeps what was spent and reserved') && frame('changed').includes('$2.00 total · $0.12 spent (billed)') && frame('changed').includes('$1.88 left') && frame('changed').includes('Modal · $0.01 total'), frame('changed'))
  const { CiBudget } = await import('../../src/models/hosting/compute/ciBudget.ts')
  const { listRunnerRecords, openRunnerLease, releaseRunnerRecord, runnerSpec } = await import('../../src/models/hosting/compute/lease.ts')
  const budget = new CiBudget('modal', 0.01)
  const open = () => openRunnerLease(runnerSpec('modal', { capUsd: 1 }), runner, signal, { budget, kind: 'ci', targetLabel: 'modal' }).then(() => 'started', String)
  const refused = await open()
  check('an unaffordable Modal start does not even begin to build an image', refused.includes('needs $0.379872') && !calls.length, { refused, calls })
  budget.change(1)
  const failed = await open()
  const record = listRunnerRecords().find(row => row.vendor === 'modal')
  check('after a lost start reply and no answer to teardown the whole reserve stays held', calls.join() === 'ensure-image,open,end' && failed.includes('teardown is unconfirmed') && record?.status === 'unconfirmed' && budget.status().includes('$0.379872 reserved'), { failed, calls, status: budget.status() })
  answers = true
  if (record) await releaseRunnerRecord(record.id, 'operator', runner)
  await budget.refresh()
  check('after the operator clears that runner the window confirms the stop too, then releases only unused time', calls.slice(-2).join() === 'end,end' && budget.status().includes('spent (estimated) · $0.00 reserved'), { calls, status: budget.status() })
  answers = false
  await open()
  const another = listRunnerRecords().find(row => row.vendor === 'modal' && row.id !== record?.id)
  answers = true
  if (another) await releaseRunnerRecord(another.id, 'failed', runner)
  await budget.refresh()
  const finalReason = listRunnerRecords().find(row => row.id === another?.id)?.reason
  check('a late charge confirmation preserves an already recorded failure', finalReason === 'failed' && budget.status().includes('$0.00 reserved'), { finalReason, status: budget.status() })
} finally {
  reapDaemonFoldersSync([config])
  await fixture.close()
  vast.closeAllConnections(); vast.close()
  removeScratch(work)
}
process.exit(failures === 0 ? 0 : 1)
