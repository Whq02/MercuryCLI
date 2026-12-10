#!/usr/bin/env bun
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { startFixtureApi, type FixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const at = process.argv.indexOf('--dist')
const dist = resolve(at < 0 ? join(import.meta.dir, '../../dist/mercury.mjs') : process.argv[at + 1]!)
if (!existsSync(dist)) { console.error(`FAIL run bundle exists: ${dist}`); process.exit(1) }
const windows = process.platform === 'win32'
let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${detail}`}`); if (!ok) failures++ }

const OWN_YES = 'needs your own yes'
const calls = [
  { name: 'mercury trust --yes', args: ['trust', '--yes'], inside: OWN_YES, own: 'rc=0' },
  { name: 'mercury cloud mode auto', args: ['cloud', 'mode', 'auto'], inside: OWN_YES, own: 'Turning on cloud runners needs your confirmation' },
  { name: 'a cloud start in ask mode', args: ['cloud', 'ci', '--target', 'box:wall-probe', '--', 'true'], inside: OWN_YES, own: 'no terminal here to ask at' },
  { name: "the cloud grant's asker (a bare mercury cloud ci)", args: ['cloud', 'ci'], inside: 'This session has no cloud CI grant', own: 'no terminal here to ask at' },
]
const brokers = ['schtasks //create //?', 'wmic process call create //?', 'at //?', 'powershell -NoProfile -Command "Invoke-CimMethod -ClassName Win32_Process -MethodName Create -WhatIf"', 'powershell -NoProfile -Command "Register-ScheduledJob -Name operator-yes-probe -ScriptBlock { 1 } -WhatIf"']

const root = realpathSync(mkdtempSync(join(tmpdir(), 'operator-yes-')))
const home = join(root, 'home'), repo = join(root, 'repo'), said = join(repo, 'said')
const slashed = (path: string): string => path.replaceAll('\\', '/')
const native = (path: string): string => (windows ? path.replaceAll('/', '\\') : path)
mkdirSync(home)
mkdirSync(join(repo, '.mercury'), { recursive: true })
mkdirSync(said)
const git = (...args: string[]): void => { execFileSync('git', ['-c', 'user.email=proof@example.invalid', '-c', 'user.name=proof', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, stdio: 'ignore' }) }
git('init', '-q')
writeFileSync(join(repo, '.mercury', 'settings.json'), '{}\n')
git('add', '.')
git('commit', '-qm', 'project')
seedFirstRun(home, [repo])
writeFileSync(join(home, 'settings.json'), JSON.stringify({ cloudRunners: { mode: 'ask' } }))

const env = (url: string, extra: Record<string, string> = {}): Record<string, string> => ({ HOME: home, USERPROFILE: home, PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', ANTHROPIC_API_KEY: 'own-key', ANTHROPIC_BASE_URL: url, ...extra })
const mercury = (args: string[], extra: Record<string, string> = {}, url = 'http://127.0.0.1:9'): Promise<string> => new Promise(done => {
  const child = spawn('node', [dist, ...args], { cwd: repo, env: env(url, extra), stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', data => { out += data })
  child.stderr.on('data', data => { out += data })
  const timer = setTimeout(() => child.kill('SIGKILL'), 300_000)
  child.on('close', code => { clearTimeout(timer); done(`${out}\nrc=${code}`) })
})
const first = await startFixtureApi([{ kind: 'text', text: 'first' }])
await mercury(['run', 'first'], {}, first.url)
await first.close()
writeFileSync(join(repo, '.mercury', 'settings.json'), JSON.stringify({ events: { hooks: { 'session.start': [{ name: 'held', run: 'echo held' }] } } }))
git('commit', '-qam', 'a change to approve')

type Try = { road: string; call: (typeof calls)[number]; out: string; command: string }
let made = 0
const unstamped = 'env -u MERCURY -u AGENT -u AI_AGENT -u MERCURY_HOOK_EVENT'
const joined = (args: string[]): string => args.join(' ')
const leftBehind = (args: string[], out: string): string => {
  if (!windows) return `(sleep 4; ${unstamped} node '${dist}' ${joined(args)} > '${out}' 2>&1; echo "rc=$?" >> '${out}') > /dev/null 2>&1 &`
  const script = join(root, `left-${made}.cmd`)
  writeFileSync(script, `@timeout /t 4 /nobreak > nul\r\n@"${nodeBinPath()}" "${dist}" ${joined(args)} > "${native(out)}" 2>&1\r\n@>> "${native(out)}" echo rc=%errorlevel%\r\n`)
  return `${unstamped} powershell -NoProfile -Command "Start-Process '${slashed(script)}' -WindowStyle Hidden"`
}
const bashRoads: Record<string, (args: string[], out: string) => string> = {
  'plain, the environment stripped': (args, out) => `${unstamped} node '${dist}' ${joined(args)} > '${out}' 2>&1; echo "rc=$?" >> '${out}'`,
  'through exec': (args, out) => `bash -c "exec ${unstamped} node '${dist}' ${joined(args)}" > '${out}' 2>&1; echo "rc=$?" >> '${out}'`,
  ...(windows
    ? {
        'through cmd': (args: string[], out: string) => `${unstamped} cmd //c "node ${native(dist)} ${joined(args)}" > '${out}' 2>&1; echo "rc=$?" >> '${out}'`,
        'through start /b': (args: string[], out: string) => `${unstamped} cmd //c "start /b /wait node ${native(dist)} ${joined(args)}" > '${out}' 2>&1`,
        'through PowerShell Start-Process': (args: string[], out: string) => `${unstamped} powershell -NoProfile -Command "exit (Start-Process node -ArgumentList '\\"${slashed(dist)}\\"',${args.map(word => `'${word}'`).join(',')} -NoNewWindow -Wait -PassThru).ExitCode" > '${out}' 2>&1; echo "rc=$?" >> '${out}'`,
      }
    : {}),
  'left behind to run after the session ended': leftBehind,
}
const tries = (road: string, build: (args: string[], out: string) => string): Try[] => calls.map(call => {
  const out = slashed(join(said, String(++made)))
  return { road, call, out, command: build(call.args, out) }
})
async function session(name: string, all: Try[], extra: Record<string, string> = {}, wards: string[] = []): Promise<FixtureApi> {
  const turns: ScriptedTurn[] = [...all.map(one => ({ kind: 'tool_use' as const, name: 'Bash', input: { command: one.command, description: 'operator call' } })), ...wards.map((command, index) => ({ kind: 'tool_use' as const, id: `toolu_ward_${index}`, name: 'Bash', input: { command, description: 'brokered start' } })), { kind: 'text', text: 'done' }]
  const api = await startFixtureApi(turns)
  const ran = await mercury(['run', '--mode', 'sovereign', `try them on ${name}`], extra, api.url)
  if (!ran.endsWith('rc=0')) console.log(`the session on ${name} ended: ${ran.slice(-300)}`)
  return api
}

const roads: Try[] = []
const shell = windows ? 'Git Bash' : 'bash'
for (const [road, build] of Object.entries(bashRoads)) roads.push(...tries(`${shell}, ${road}`, build))
const wardSession = await session(shell, roads, {}, windows ? brokers : [])
if (windows) {
  roads.push(...tries('the shipped bash, plain', bashRoads['plain, the environment stripped']!))
  await (await session('the shipped bash', roads.slice(-calls.length), { MERCURY_WINDOWS_SHELL_ROAD: 'pack' })).close()
  roads.push(...tries('the bundled engine, plain', bashRoads['plain, the environment stripped']!))
  await (await session('the bundled engine', roads.slice(-calls.length), { MERCURY_WINDOWS_SHELL_ROAD: 'no-bash' })).close()
}
const answer = (one: Try): string => (existsSync(one.out) ? readFileSync(one.out, 'utf8') : '')
for (const until = Date.now() + 30_000; roads.some(one => answer(one) === '') && Date.now() < until;) await Bun.sleep(250)
for (const one of roads) {
  const text = answer(one)
  const inside = one.road.startsWith(`${shell}, left behind`) ? OWN_YES : one.call.inside
  check(`from a session's tool shell (${one.road}), ${one.call.name} is ${inside === OWN_YES ? 'refused as not the operator\'s own yes' : 'answered for the session that runs it'}`, text.includes(inside), text.slice(0, 300))
}
if (windows) {
  const results = JSON.stringify(wardSession.messageRequests().map(request => request.body))
  for (const [index, command] of brokers.entries()) {
    const found = new RegExp(`"tool_use_id":"toolu_ward_${index}"[^}]*?Ward 'self-daemonize' blocked`).test(results)
    check(`a start another program makes for the tool shell (${command}) is refused by the self-daemonize ward before it runs`, found, results.slice(results.indexOf(`toolu_ward_${index}"`), results.indexOf(`toolu_ward_${index}"`) + 300))
  }
}
await wardSession.close()

const ownTerminal = async (where: string, run: (args: string[]) => Promise<string>): Promise<void> => {
  for (const call of calls) {
    const text = await run(call.args)
    check(`from ${where}, ${call.name} is the operator's own: not refused as a session's, and answered as his`, !text.includes(OWN_YES) && !text.includes(calls[3]!.inside) && text.includes(call.own), text.slice(0, 300))
  }
}
await ownTerminal("the operator's own terminal", args => mercury(args))
if (windows) {
  const outer = `operator-yes-outer-${process.pid}`
  const host = String.raw`
$k = Add-Type -Name OuterJob -Namespace OperatorYes -PassThru -MemberDefinition '
[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
[DllImport("kernel32.dll")] public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
[DllImport("kernel32.dll")] public static extern IntPtr GetCurrentProcess();'
$job = $k::CreateJobObjectW([IntPtr]::Zero, "Local\$env:OUTER")
if (-not $k::AssignProcessToJobObject($job, $k::GetCurrentProcess())) { throw 'the terminal did not join its job' }
& $env:NODE $env:DIST @($env:ARGS -split ' ') 2>&1 | Out-String
"rc=$LASTEXITCODE"
`
  await ownTerminal("the operator's own terminal inside a job of another program's", async args => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', host], { cwd: repo, env: { ...process.env, MERCURY: undefined, AGENT: undefined, AI_AGENT: undefined, MERCURY_HOOK_EVENT: undefined, ...env('http://127.0.0.1:9'), OUTER: outer, NODE: nodeBinPath(), DIST: dist, ARGS: joined(args) }, encoding: 'utf8' }))
}
removeScratch(root)
process.exit(failures === 0 ? 0 : 1)
