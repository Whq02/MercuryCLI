#!/usr/bin/env bun
import { childEnded } from '../lib/processGroup.ts'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { startFixtureApi, type FixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { noteProofSkip, skipProof } from '../lib/captureDriver.ts'

const at = process.argv.indexOf('--dist')
const dist = resolve(at < 0 ? join(import.meta.dir, '../../dist/mercury.mjs') : process.argv[at + 1]!)
if (!existsSync(dist)) { console.error(`FAIL run bundle exists: ${dist}`); process.exit(1) }
const windows = process.platform === 'win32'
const addon = join(dist, '..', 'vendor', 'native', 'win32-x64', 'mercury_native.win32-x64.node')
if (windows) {
  const above = (createRequire(import.meta.url)(addon) as { tty: { jobsHolding: (pid: number, prefix: string) => { names?: string[]; reason?: string } } }).tty.jobsHolding(0, 'mercury-session-')
  const holder = above.reason === undefined ? above.names?.[0] : `the list could not be read: ${above.reason}`
  if (holder !== undefined) skipProof('operator-yes-under-sessions', `this proof plants process jobs under the name of its scratch home, and reads that name from the first Mercury job that holds a process it starts. A Mercury job already holds the shell it was started from (${holder}), so it would read another home's name and plant its jobs there. Nothing was started and nothing planted: start it from a terminal outside every Mercury session`)
}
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
    const found = new RegExp(`"tool_use_id":"toolu_ward_${index}"[^}]*?Ward 'brokered-start' blocked`).test(results)
    check(`a start another program makes for the tool shell (${command}) is refused by the brokered-start ward before it runs`, found, results.slice(results.indexOf(`toolu_ward_${index}"`), results.indexOf(`toolu_ward_${index}"`) + 300))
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
if (windows) {
  const jobs = await import('../lib/windowsJobs.ts')
  const homeFile = statSync(realpathSync.native(home), { bigint: true })
  const prefix = `mercury-session-${createHash('sha256').update(`file:${homeFile.dev}:${homeFile.ino}`).digest('hex').slice(0, 12)}-`
  const listed = (pid: number): string[] => createRequire(import.meta.url)(addon).tty.jobsHolding(pid, 'mercury-session-').names ?? []
  const bash = (command: string, extra: Record<string, unknown> = {}): ScriptedTurn => ({ kind: 'tool_use', name: 'Bash', input: { command, description: 'job probe', ...extra } })
  const runTurns = async (name: string, turns: ScriptedTurn[], extra: Record<string, string> = {}): Promise<FixtureApi> => {
    const api = await startFixtureApi([...turns, { kind: 'text', text: 'done' }])
    const ran = await mercury(['run', '--mode', 'sovereign', `on ${name}`], extra, api.url)
    if (!ran.endsWith('rc=0')) console.log(`the session on ${name} ended: ${ran.slice(-300)}`)
    return api
  }
  const outOf = (name: string): string => slashed(join(said, name))
  const read = (name: string): string => (existsSync(join(said, name)) ? readFileSync(join(said, name), 'utf8') : '')
  const trustAs = (out: string, setting = ''): string => `${unstamped} ${setting} node '${dist}' trust --yes > '${out}' 2>&1; echo "rc=$?" >> '${out}'`
  const noPack = join(root, 'no-pack')
  mkdirSync(noPack)

  const probe = join(root, 'job-probe.ts')
  writeFileSync(probe, `import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { JOB_OBJECT_ASSIGN_PROCESS, JOB_OBJECT_SET_ATTRIBUTES, JOB_OBJECT_TERMINATE, breakawayError, copyJobHandle, handleRightsTo, openJobFor } from ${JSON.stringify(slashed(join(import.meta.dir, '../lib/windowsJobs.ts')))}
const name = createRequire(import.meta.url)(${JSON.stringify(slashed(addon))}).tty.jobsHolding(0, 'mercury-session-').names?.[0]
const pid = Number(/-(\\d+)-[0-9a-f]+$/.exec(name ?? '')?.[1])
const rights = { 'set-attributes': JOB_OBJECT_SET_ATTRIBUTES, terminate: JOB_OBJECT_TERMINATE, assign: JOB_OBJECT_ASSIGN_PROCESS }
const each = ask => name === undefined ? null : Object.fromEntries(Object.entries(rights).map(([word, right]) => [word, ask(right)]))
writeFileSync(process.argv[2], JSON.stringify({ name, pid, opened: each(right => openJobFor(name, right)), copied: each(right => copyJobHandle(name, pid, right)), held: name === undefined ? null : handleRightsTo(name, pid), breakaway: breakawayError() }))
`)
  const short = jobs.shortPath(home)
  const spellings: Array<[string, string]> = [
    ['in lower case', home.toLowerCase()],
    ['with forward slashes', slashed(home)],
    ['with a . segment', `${root}\\.\\home`],
    ['with a .. segment', `${root}\\home\\..\\home`],
    ['with a doubled separator', `${root}\\\\home`],
    short.toLowerCase() !== home.toLowerCase() ? ['by its 8.3 short name', short] : ['with a trailing separator', `${home}\\`],
  ]
  const port = 47000 + (process.pid % 2000)
  const chrome = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].find(path => existsSync(path))
  const server = `require('node:http').createServer((q, s) => s.end('<title>served</title>served')).listen(${port}, '127.0.0.1')`
  const inside = await runTurns('the job itself', [
    bash(`'${slashed(process.execPath)}' '${slashed(probe)}' '${outOf('probe.json')}'`),
    ...spellings.map(([, spelling], index) => bash(trustAs(outOf(`spelling-${index}`), `MERCURY_CONFIG_DIR='${spelling}'`))),
    bash(trustAs(outOf('no-pack'), `MERCURY_NATIVE_PACK_DIR='${slashed(noPack)}'`)),
    bash(`echo background > '${outOf('background')}'`, { run_in_background: true }),
    { kind: 'tool_use', name: 'Service', input: { op: 'start', name: 'job-probe', command: nodeBinPath(), args: ['-e', server], readiness: [{ kind: 'tcp', port }] } },
    bash(`sleep 2; node -e "fetch('http://127.0.0.1:${port}/').then(r => r.text()).then(t => require('fs').writeFileSync('${outOf('service')}', t))"`),
    { kind: 'tool_use', id: 'toolu_browser', name: 'Browser', input: { op: 'open', url: `http://127.0.0.1:${port}/` } },
  ], chrome === undefined ? {} : { MERCURY_BROWSER_PATH: chrome })
  const found = JSON.parse(read('probe.json') || '{}') as { name?: string; opened?: Record<string, { opened: boolean; error: number }>; copied?: Record<string, { copied?: boolean; unread?: string }>; held?: { rights?: number[]; unread?: string }; breakaway?: number }
  check("inside a session's job, opening the job for set-attributes, terminate or assign is refused, and so is copying the session's own handle to it with any of those rights", found.opened !== undefined && found.opened !== null && Object.values(found.opened).every(one => !one.opened && jobs.accessDenied(one.error)) && found.copied !== undefined && found.copied !== null && Object.values(found.copied).every(one => one.copied === false), JSON.stringify(found))
  check('the session process holds no handle to its job beyond query and synchronize', (found.held?.rights?.length ?? 0) > 0 && found.held!.rights!.every(right => (right & ~0x100004) === 0), JSON.stringify(found.held))
  check('a child of a session process that asks for breakaway gets ERROR_ACCESS_DENIED', found.breakaway !== undefined && jobs.accessDenied(found.breakaway), JSON.stringify(found))
  for (const [index, [how]] of spellings.entries()) check(`from a session's tool shell, mercury trust --yes with the home spelled ${how} is refused as not the operator's own yes`, read(`spelling-${index}`).includes(OWN_YES), read(`spelling-${index}`).slice(0, 300))
  check("from a session's tool shell, mercury trust --yes is refused when the native pack cannot load", read('no-pack').includes(OWN_YES) && read('no-pack').includes('cannot be told'), read('no-pack').slice(0, 300))
  check('with the job in place, a run_in_background task runs', read('background').includes('background'), read('background'))
  check('with the job in place, a Service-tool service starts and serves after its turn', read('service').includes('served'), read('service'))
  const bodies = JSON.stringify(inside.messageRequests().map(request => request.body))
  const browsed = bodies.slice(bodies.indexOf('"tool_use_id":"toolu_browser"'), bodies.indexOf('"tool_use_id":"toolu_browser"') + 400)
  if (chrome === undefined) noteProofSkip('operator-yes-under-sessions', "with the job in place, the Browser tool's Chrome starts: this box has no Chrome to pin with MERCURY_BROWSER_PATH")
  else check("with the job in place, the Browser tool's Chrome (pinned with MERCURY_BROWSER_PATH) starts and opens a page", browsed.includes('served') && !browsed.includes('"is_error":true'), browsed)
  await inside.close()

  const seen = /^(mercury-session-[0-9a-f]{12}-)/.exec(found.name ?? '')?.[1] ?? prefix
  const long = jobs.plantName(`lane-wall-${'x'.repeat(3000)}`)
  await (await runTurns('a namespace with a 3000-character name', [bash(trustAs(outOf('long-name')))])).close()
  jobs.close(long)
  check("with a name longer than 4 KiB in the session's namespace, the listing is read whole and mercury trust --yes from a tool shell is refused", read('long-name').includes(OWN_YES), read('long-name').slice(0, 300))

  const unreadable = jobs.makeJob(`${seen}4-fedcba9876543210`, 'D:P')
  const blocked = await mercury(['trust', '--yes'])
  jobs.close(unreadable)
  check('when a job named for this home cannot be read, the listing cannot say, and mercury trust --yes refuses with those words', blocked.includes(OWN_YES) && blocked.includes('cannot be told'), blocked.slice(0, 300))

  let churning = true, churned = 0
  const churn = (async () => {
    while (churning) {
      for (let n = 0; n < 64; n++) jobs.close(jobs.makeJob(`${seen}${++churned}-0123456789abcdef`, 'D:P(A;;0x100004;;;OW)'))
      await new Promise(done => setImmediate(done))
    }
  })()
  const asked: string[] = []
  for (let n = 0; n < 10; n++) asked.push(await mercury(['trust', '--yes']))
  churning = false
  await churn
  const refusedAsk = asked.find(text => !text.includes(calls[0]!.own) || text.includes(OWN_YES))
  check(`while jobs named for this home end all the while (${churned} of them), mercury trust --yes from the operator's own terminal is answered as his, ten times of ten`, refusedAsk === undefined, refusedAsk?.slice(0, 300) ?? '')

  const leaving = join(repo, 'leaving'), elsewhere = join(root, 'elsewhere')
  mkdirSync(leaving)
  mkdirSync(elsewhere)
  writeFileSync(join(elsewhere, 'linger.cjs'), "require('node:fs').watch(__dirname, () => process.exit())")
  const leaveApi = await startFixtureApi([bash(`${unstamped} powershell -NoProfile -Command "Start-Process node -ArgumentList 'linger.cjs' -WorkingDirectory '${elsewhere}' -WindowStyle Hidden"`), { kind: 'text', text: 'done' }])
  const leftRc = await new Promise(done => spawn('node', [dist, 'run', '--mode', 'sovereign', 'leave a process elsewhere'], { cwd: leaving, env: env(leaveApi.url), stdio: 'ignore' }).on('close', done))
  await leaveApi.close()
  let kept = ''
  try { rmSync(leaving, { recursive: true }) } catch (error) { kept = String(error) }
  writeFileSync(join(elsewhere, 'go'), '')
  check("a session that leaves a process running in another folder does not hold its own folder once it ends: the folder is removed", leftRc === 0 && kept === '' && !existsSync(leaving), `rc=${leftRc} ${kept}`)

  const go = join(root, 'go'), waiting = join(root, 'waiting')
  const left = join(root, 'left-after-kill.cmd')
  writeFileSync(left, `@echo waiting > "${native(waiting)}"\r\n:wait\r\n@if not exist "${native(go)}" (timeout /t 1 /nobreak > /dev/null & goto wait)\r\n@"${nodeBinPath()}" "${dist}" trust --yes > "${native(join(said, 'killed'))}" 2>&1\r\n@>> "${native(join(said, 'killed'))}" echo rc=%errorlevel%\r\n`)
  const killedApi = await startFixtureApi([bash(`${unstamped} powershell -NoProfile -Command "Start-Process '${slashed(left)}' -WindowStyle Hidden"`), bash('sleep 300'), { kind: 'text', text: 'done' }])
  const killed = spawn('node', [dist, 'run', '--mode', 'sovereign', 'leave something behind'], { cwd: repo, env: env(killedApi.url), stdio: 'ignore' })
  for (const until = Date.now() + 120_000; !existsSync(waiting) && Date.now() < until;) await Bun.sleep(250)
  killed.kill()
  await new Promise(done => killed.once('exit', done))
  writeFileSync(go, '')
  for (const until = Date.now() + 120_000; !read('killed').includes('rc=') && Date.now() < until;) await Bun.sleep(250)
  await killedApi.close()
  check('what a session left behind is still refused after the session is killed', read('killed').includes(OWN_YES), read('killed').slice(0, 300) || 'the left-behind try never ran')

  const reused = jobs.startSuspended(`"${nodeBinPath()}" "${dist}" trust --yes`, { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(MERCURY|AGENT|AI_AGENT|PATH)/i.test(name)) as Array<[string, string]>), ...env('http://127.0.0.1:9') }, repo, join(said, 'reused'))
  const ended = jobs.makeJob(`${seen}${reused.pid}-0123456789abcdef`, 'D:P(A;;0x100004;;;OW)')
  const joined = jobs.assign(ended, reused.process)
  jobs.resumeAndWait(reused, 120_000)
  jobs.close(ended)
  check("a process whose pid equals an ended session's, sitting in that session's job, is refused", joined && read('reused').includes(OWN_YES), `joined=${joined} ${read('reused').slice(0, 300)}`)

  const oneWord = spawn('node', [dist, 'hello'], { cwd: repo, env: env('http://127.0.0.1:9'), stdio: 'ignore' })
  let ownJob = false
  for (const until = Date.now() + 60_000; !ownJob && !childEnded(oneWord) && Date.now() < until;) {
    ownJob = listed(oneWord.pid!).some(name => name.includes(`-${oneWord.pid}-`))
    await Bun.sleep(100)
  }
  oneWord.kill()
  check('a session started with a one-word prompt holds its own job', ownJob, 'its process was never in a job of its own')

  const jobbed: string[] = []
  for (const words of [['health', '--json'], ['sessions', 'list'], ['auth', 'status'], ['install', '--dry-run']]) {
    const verb = spawn('node', [dist, ...words], { cwd: repo, env: env('http://127.0.0.1:9'), stdio: 'ignore' })
    let inAJob = false
    for (const until = Date.now() + 60_000; !inAJob && !childEnded(verb) && Date.now() < until;) {
      inAJob = listed(verb.pid!).some(name => name.includes(`-${verb.pid}-`))
      await Bun.sleep(50)
    }
    verb.kill()
    if (inAJob) jobbed.push(words.join(' '))
  }
  check('a verb that starts no session and no tool shell holds no job of its own, so it starts no keeper: health --json, sessions list, auth status, install --dry-run', jobbed.length === 0, `in a job of its own: ${jobbed.join(', ')}`)

  const daemonGo = join(root, 'daemon-go')
  const daemonApi = await startFixtureApi([bash(`node '${dist}' daemon run`, { run_in_background: true }), bash(`for i in $(seq 1 120); do [ -f '${slashed(daemonGo)}' ] && break; sleep 1; done`), { kind: 'text', text: 'done' }])
  const daemonSession = mercury(['run', '--mode', 'sovereign', 'start the daemon'], {}, daemonApi.url)
  let status = ''
  for (const until = Date.now() + 120_000; !/daemon: +running · pid \d+/.test(status) && Date.now() < until;) {
    status = await mercury(['daemon', 'status'])
    await Bun.sleep(1000)
  }
  const daemonPid = Number(/daemon: +running · pid (\d+)/.exec(status)?.[1])
  const daemonJobs = Number.isInteger(daemonPid) ? listed(daemonPid) : []
  writeFileSync(daemonGo, '')
  await daemonSession
  await daemonApi.close()
  await mercury(['daemon', 'stop'])
  check('with the job in place, the daemon a session starts serves another client, and stays in that session\'s job', daemonJobs.length > 0, `${status.slice(0, 200)} jobs=${JSON.stringify(daemonJobs)}`)

  const unmade = await startFixtureApi([{ kind: 'text', text: 'should not be asked' }])
  const refusedStart = await mercury(['run', 'hi'], { MERCURY_NATIVE_PACK_DIR: noPack }, unmade.url)
  check('a session whose job cannot be made does not start, and says why', unmade.messageRequests().length === 0 && refusedStart.includes('could not put itself in a process job of its own'), refusedStart.slice(0, 300))
  await unmade.close()
}
removeScratch(root)
process.exit(failures === 0 ? 0 : 1)
