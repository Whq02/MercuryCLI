#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { SYSTEM_PYTHON3 } from '../lib/python3.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
process.chdir(ROOT)
const { FLAG_REGISTRY } = await import('../../src/platform/substrate/flagRegistry.ts')
const { zaiApiBase } = await import('../../src/models/roads/zai/zaiClient.ts')
const { FIXTURE_API_KEY, seedFirstRun } = await import('../lib/firstRunSeed.ts')

const DIST = join(ROOT, 'dist', 'mercury.mjs')
const BOX_HOST = '127.0.0.1'
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost', '0.0.0.0', '::'])
const FAMILY_BASE = /^MERCURY_[A-Z0-9]+_(?:[A-Z]+_)*BASE$/
const UPDATE_SEAM = 'MERCURY_UPDATE_API_BASE_URL'
const SLOTS = ['MERCURY_COMPAT_BASE_URL', 'MERCURY_LOCAL_BASE_URL']
const OAUTH_SEAM = 'MERCURY_ANTHROPIC_OAUTH_BASE'
const INHERITED_GATEWAY = 'https://gateway.example.invalid'
const DEADLINE_BOUND_MS = 15_000
const INVALID_KEY = /Invalid API key/

const HS_FIX_HINTS: Array<[string, string]> = [
  ['the synthetic shard', 'fix scripts/gate/ci-shard.sh so the shard ends with rc 0 whatever the suite reports'],
  ['the runner exports', 'fix the pin in scripts/gate/ci-shard.sh so it exports ANTHROPIC_BASE_URL as one loopback address, http://127.0.0.1:<port>'],
  ['an inherited gateway', 'fix scripts/gate/ci-shard.sh so it overwrites an inherited ANTHROPIC_BASE_URL with the box'],
  ['every provider-family', 'fix scripts/gate/ci-shard.sh so every provider-family *_BASE row of the flag registry (FLAG_REGISTRY) is exported at the box, and a seam that follows a parent when unset is left unset'],
  ['the derived seams', 'fix the *_BASE rows in the flag registry (FLAG_REGISTRY) or zaiApiBase in src/models/roads/zai/zaiClient.ts so only MERCURY_ZAI_CODING_API_BASE follows a parent and both Z.AI bases resolve to the box'],
  ['the update channel', 'fix scripts/gate/ci-shard.sh so it exports MERCURY_UPDATE_API_BASE_URL at the box'],
  ['MERCURY_', 'fix scripts/gate/ci-shard.sh so it leaves the compat and local base slots exactly as the runner found them'],
  ['the sign-in endpoint', 'fix scripts/gate/ci-shard.sh so it exports MERCURY_ANTHROPIC_OAUTH_BASE at the box'],
  ['the probe reached', 'the probe inside the suite could not reach the box: look at scripts/gate/dead-letter.py and the pin in scripts/gate/ci-shard.sh'],
  ['a messages request', 'fix scripts/gate/dead-letter.py so POST /v1/messages answers 401 with an authentication_error body in under 2000 ms'],
  ['the answer carries', 'fix scripts/gate/dead-letter.py so the 401 answer carries x-should-retry: false'],
  ['the reachability probe', 'fix scripts/gate/dead-letter.py so GET / answers 200 in under 2000 ms'],
  ['zero connections', 'a host outside the loopback was reached under the pin: route its base through the pin in scripts/gate/ci-shard.sh'],
  ['the turn went to the box', 'fix the pin in scripts/gate/ci-shard.sh so the headless turn connects to the box port'],
  ['the turn reports the invalid key', 'fix scripts/gate/dead-letter.py so the turn receives the Invalid API key answer; the turn report line below shows what it got'],
  ['the turn ends inside', 'the headless turn ran past the bound: look at how fast scripts/gate/dead-letter.py answers and at the turn report line below'],
  ['a box of this section', 'fix scripts/gate/dead-letter.py so it writes its port file within 10 s (it runs under SYSTEM_PYTHON3, scripts/lib/python3.ts)'],
  ['the census was taken', 'the refresh-road turn recorded no connection: see the report line above this check'],
  ['the refresh road makes no', 'route the host named in the detail through the two pins ANTHROPIC_BASE_URL and MERCURY_ANTHROPIC_OAUTH_BASE'],
  ['the refresh went to the box', 'the refresh-road turn must connect to the box port set by MERCURY_ANTHROPIC_OAUTH_BASE'],
  ['the box answered the token', 'fix scripts/gate/dead-letter.py so it records POST /v1/oauth/token in its ledger'],
  ['a suite run alone', 'fix suite_dead_letter_fence in scripts/lib/suite-env.sh so suite_env_guard exports every name of DEAD_LETTER_BASES (scripts/lib/dead-letter-env.sh) at a box it starts'],
  ['the box of a suite run alone', 'fix suite_home_cleanup in scripts/lib/suite-env.sh so the EXIT trap of the runner ends the box its fence started (dead_letter_pid); scripts/gate/dead-letter.py ends itself too once its parent is gone'],
  ['the local pool', 'fix scripts/run-all-suites.sh so it calls dead_letter_fence once before the first suite and every suite inherits MERCURY_GATE_DEAD_LETTER'],
]

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  const fix = cond ? undefined : HS_FIX_HINTS.find(([prefix]) => label.startsWith(prefix))?.[1]
  const shown = !cond && (detail || fix) ? ` — ${[detail, fix].filter(Boolean).join(' | ')}` : ''
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${shown}`)
}
function section(t: string): void {
  console.log(`\n${'─'.repeat(76)}\n${t}`)
}

console.log('============================================================')
console.log(' hermetic shard — no request leaves the box')
console.log('============================================================')

if (!existsSync(DIST)) {
  console.log('❌ dist/mercury.mjs absent — build first (the pooled gate prebuilds it)')
  process.exit(1)
}
const nodeBin = Bun.which('node')
if (!nodeBin) {
  console.log('❌ no node binary on PATH')
  process.exit(1)
}

const work = mkdtempSync(join(tmpdir(), 'hermetic-shard-'))
const cleanup = (): void => rmSync(work, { recursive: true, force: true })
const guard = setTimeout(() => {
  console.log('\n❌ TIMEOUT — the hermetic shard proof exceeded 240 s')
  cleanup()
  process.exit(1)
}, 240_000)

const ambientKey = process.env.ANTHROPIC_API_KEY || FIXTURE_API_KEY

const preload = join(work, 'net-census.cjs')
writeFileSync(
  preload,
  `'use strict'
const fs = require('node:fs')
const net = require('node:net')
const dns = require('node:dns')
const LOG = process.env.PROOF_NETLOG
const log = line => { try { fs.appendFileSync(LOG, process.pid + ' ' + line + '\\n') } catch {} }
const origConnect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const head = Array.isArray(args[0]) ? args[0][0] : args[0]
  const opts = typeof head === 'object' && head !== null ? head : { port: args[0], host: args[1] }
  if (opts.path) log('unix ' + opts.path)
  else if (opts.port === undefined && opts.host === undefined) log('local ' + Object.keys(opts).join(','))
  else log('tcp ' + (opts.host || 'localhost') + ':' + opts.port)
  return origConnect.apply(this, args)
}
const origLookup = dns.lookup
dns.lookup = function (hostname, ...rest) { log('dns ' + hostname); return origLookup.call(this, hostname, ...rest) }
const origFetch = globalThis.fetch
if (typeof origFetch === 'function') {
  globalThis.fetch = function (input, init) {
    log('fetch ' + (typeof input === 'string' ? input : (input && input.url) || String(input)))
    return origFetch.call(this, input, init)
  }
}
try { require('node:module').syncBuiltinESMExports() } catch {}
`,
)

const probeScript = join(work, 'probe.cjs')
writeFileSync(
  probeScript,
  `'use strict'
const http = require('node:http')
const fs = require('node:fs')
const base = new URL(process.env.ANTHROPIC_BASE_URL)
const hit = (method, path, body) => new Promise(resolve => {
  const t0 = Date.now()
  const req = http.request({ host: base.hostname, port: base.port, method, path, headers: body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {} }, res => {
    let data = ''
    res.on('data', c => { data += c })
    res.on('end', () => resolve({ status: res.statusCode, retry: res.headers['x-should-retry'] ?? null, body: data, ms: Date.now() - t0 }))
  })
  req.on('error', e => resolve({ status: 0, retry: null, body: String(e.code || e.message), ms: Date.now() - t0 }))
  if (body) req.write(body)
  req.end()
})
;(async () => {
  const messages = await hit('POST', '/v1/messages', JSON.stringify({ model: 'probe', max_tokens: 1, messages: [{ role: 'user', content: 'x'.repeat(200000) }] }))
  const root = await hit('GET', '/')
  fs.writeFileSync(process.argv[2], JSON.stringify({ messages, root }))
})()
`,
)

function turnScript(opts: { cwd: string; netlog: string; out: string; err: string; rc: string; ms: string }): string {
  return [
    `cd '${opts.cwd}' || exit 9`,
    `rm -f '${opts.netlog}'`,
    `t0=$(perl -MTime::HiRes=time -e 'printf "%d", time*1000')`,
    `NODE_OPTIONS='--require ${preload}' PROOF_NETLOG='${opts.netlog}' perl -e 'alarm 90; exec @ARGV' -- '${nodeBin}' '${DIST}' run 'say hi' --format json >'${opts.out}' 2>'${opts.err}'`,
    `echo $? >'${opts.rc}'`,
    `t1=$(perl -MTime::HiRes=time -e 'printf "%d", time*1000')`,
    `echo $(( t1 - t0 )) >'${opts.ms}'`,
  ].join('\n')
}
const readTrim = (p: string): string => (existsSync(p) ? readFileSync(p, 'utf8').trim() : '')
const censusOf = (p: string): string[] => readTrim(p).split('\n').filter(Boolean)
function outsideOf(lines: string[]): string[] {
  return lines.filter(l => {
    const m = /^\d+ (tcp|dns|fetch) (.+)$/.exec(l)
    if (!m) return false
    const target = m[2]!
    if (m[1] === 'tcp') return !LOOPBACK.has(target.slice(0, target.lastIndexOf(':')))
    if (m[1] === 'dns') return !LOOPBACK.has(target)
    try {
      return !LOOPBACK.has(new URL(target).hostname.replace(/^\[|\]$/g, ''))
    } catch {
      return true
    }
  })
}
const portOf = (base: string): number => {
  try {
    return Number(new URL(base).port)
  } catch {
    return 0
  }
}

const home = join(work, 'config-home')
const cwd = join(work, 'cwd')
mkdirSync(cwd, { recursive: true })
seedFirstRun(home, [ROOT, cwd])
const baseEnv: NodeJS.ProcessEnv = {
  ...process.env,
  MERCURY_CONFIG_DIR: home,
  MERCURY_HOME: join(work, 'boot-home'),
  MERCURY_CREDENTIAL_STORE: 'file',
  MERCURY_LOCAL_PROBE_TARGETS: 'none',
  BROWSER: '/usr/bin/true',
  ANTHROPIC_API_KEY: ambientKey,
}
for (const k of ['NODE_OPTIONS', 'MERCURY_SUITE_TIMEOUT', 'MERCURY_SUITE_TIMEOUT_FLOOR', 'MERCURY_SUITE_CEILING']) delete baseEnv[k]
for (const k of Object.keys(baseEnv)) if (FAMILY_BASE.test(k) || k === 'ANTHROPIC_BASE_URL' || k === UPDATE_SEAM) delete baseEnv[k]

section('§1/§2/§3 — the runner\'s pin, read and probed by a suite; one headless turn under it')
const suites = join(work, 'suites')
const out = join(work, 'out')
const pinned = {
  env: join(work, 'env.txt'),
  probe: join(work, 'probe.json'),
  netlog: join(work, 'net-pinned.log'),
  out: join(work, 'turn-pinned.json'),
  err: join(work, 'turn-pinned.err'),
  rc: join(work, 'turn-pinned.rc'),
  ms: join(work, 'turn-pinned.ms'),
}
mkdirSync(join(suites, 'hermetic'), { recursive: true })
writeFileSync(
  join(suites, 'hermetic', 'run-all.sh'),
  `#!/usr/bin/env bash\n# gate-class: pure\nenv >'${pinned.env}'\n'${nodeBin}' '${probeScript}' '${pinned.probe}'\n${turnScript({ cwd, ...pinned })}\nexit 0\n`,
)
chmodSync(join(suites, 'hermetic', 'run-all.sh'), 0o755)
writeFileSync(join(work, 'seed.tsv'), 'hermetic\t30\n')
writeFileSync(join(work, 'ceilings.tsv'), '')
const shard = spawnSync('bash', ['scripts/gate/ci-shard.sh', '0', '1'], {
  cwd: ROOT,
  env: {
    ...baseEnv,
    MERCURY_CI_SHARD_SUITES_DIR: suites,
    MERCURY_CI_SHARD_SEED_FILE: join(work, 'seed.tsv'),
    MERCURY_CI_SHARD_CEILING_FILE: join(work, 'ceilings.tsv'),
    MERCURY_CI_SHARD_OUT: out,
    ANTHROPIC_BASE_URL: INHERITED_GATEWAY,
  },
  encoding: 'utf8',
  timeout: 200_000,
  killSignal: 'SIGKILL',
})
check('the synthetic shard ran to a verdict (rc 0: the suite reports, never fails)', shard.status === 0, (shard.stdout + shard.stderr).slice(-400))

const dump: Record<string, string> = {}
for (const line of readTrim(pinned.env).split('\n')) {
  const i = line.indexOf('=')
  if (i > 0) dump[line.slice(0, i)] = line.slice(i + 1)
}
const box = dump.ANTHROPIC_BASE_URL ?? ''
const boxPort = portOf(box)
check('the runner exports ONE loopback address, http://127.0.0.1:<port>', /^http:\/\/127\.0\.0\.1:\d+$/.test(box), box || '(unset)')
check('an inherited gateway base is overridden, never honoured', box !== INHERITED_GATEWAY)
const familyRows = FLAG_REGISTRY.filter(r => FAMILY_BASE.test(r.env) && !r.consumer.startsWith('scripts/'))
const families = familyRows.map(r => r.env)
const parentOf = (row: { off?: string }): string | undefined => /unset ⇒ (MERCURY_[A-Z0-9_]+) when set/.exec(row.off ?? '')?.[1]
const derived = familyRows.filter(r => parentOf(r) !== undefined).map(r => r.env)
const unpinned = familyRows.filter(r => (derived.includes(r.env) ? dump[r.env] !== undefined || dump[parentOf(r)!] !== box : dump[r.env] !== box)).map(r => r.env)
check(
  `every provider-family base the registry lists rides the box (${families.length} registry rows + the SDK's own; a seam that follows another when unset is left unset and its parent rides the box)`,
  families.length >= 10 && unpinned.length === 0,
  unpinned.length > 0 ? `unpinned: ${unpinned.join(' ')}` : `only ${families.length} family rows found`,
)
check(
  `the derived seams are the Z.AI Coding Plan base alone, and the product resolves the Coding Plan base to the box under the shard's env (${derived.join(' ') || 'none'})`,
  derived.length === 1 && derived[0] === 'MERCURY_ZAI_CODING_API_BASE' && zaiApiBase(dump, 'coding') === box && zaiApiBase(dump, 'general') === box,
  `coding → ${zaiApiBase(dump, 'coding')}, general → ${zaiApiBase(dump, 'general')}, box ${box}`,
)
check(`the update channel's anonymous road rides the box (${UPDATE_SEAM})`, dump[UPDATE_SEAM] === box, `dump=${dump[UPDATE_SEAM] ?? '(unset)'}`)
for (const k of SLOTS) check(`${k} is left as the runner found it (a base there configures a slot, or throws)`, dump[k] === baseEnv[k], `dump=${dump[k] ?? '(unset)'} env=${baseEnv[k] ?? '(unset)'}`)
check(`the sign-in endpoint rides the box (${OAUTH_SEAM})`, dump[OAUTH_SEAM] === box, `dump=${dump[OAUTH_SEAM] ?? '(unset)'}`)

section('§2 — the box answers like the real host, in milliseconds')
let probe: { messages: { status: number; retry: string | null; body: string; ms: number }; root: { status: number; ms: number } } | null = null
try {
  probe = JSON.parse(readTrim(pinned.probe))
} catch {
  probe = null
}
check('the probe reached the box from inside the suite', probe !== null, readTrim(pinned.probe).slice(0, 200) || '(no probe record)')
if (probe) {
  check(`a messages request is answered 401 with the vendor error body — ${probe.messages.ms} ms`, probe.messages.status === 401 && /authentication_error/.test(probe.messages.body) && probe.messages.ms < 2_000, `${probe.messages.status} ${probe.messages.body.slice(0, 120)}`)
  check('the answer carries x-should-retry: false (the header the retry ladder obeys)', probe.messages.retry === 'false', String(probe.messages.retry))
  check(`the reachability probe on / is answered 200 — ${probe.root.ms} ms`, probe.root.status === 200 && probe.root.ms < 2_000, String(probe.root.status))
}

section('§3 — under the pin: zero egress, the box named, the host\'s answer in milliseconds')
const lines = censusOf(pinned.netlog)
const outside = outsideOf(lines)
check(`zero connections, lookups or fetches outside the loopback (${lines.length} census lines)`, lines.length > 0 && outside.length === 0, outside.slice(0, 5).join(' · ') || '(empty census)')
check('the turn went to the box (the census names its port)', boxPort > 0 && lines.some(l => l.endsWith(`tcp ${BOX_HOST}:${boxPort}`)), lines.slice(0, 6).join(' · '))
const pinnedText = readTrim(pinned.out) + readTrim(pinned.err)
check('the turn reports the invalid key — the real host\'s answer, now from the box', readTrim(pinned.rc) !== '' && readTrim(pinned.rc) !== '0' && INVALID_KEY.test(pinnedText), pinnedText.slice(0, 300) || '(no report)')
const ms = Number(readTrim(pinned.ms))
check(`the turn ends inside the deadline bound — ${ms} ms (bound ${DEADLINE_BOUND_MS})`, ms > 0 && ms < DEADLINE_BOUND_MS)
console.log(`  · the pinned turn's report: ${pinnedText.replace(/\s+/g, ' ').slice(0, 220)}`)

section('§4 — the sign-in refresh road under the pin: a home seeded expired-with-refresh, one headless turn, the census')
{
  const oauthHome = join(work, 'oauth-home')
  mkdirSync(oauthHome, { recursive: true })
  seedFirstRun(oauthHome, [ROOT, cwd])
  process.env.MERCURY_CONFIG_DIR = oauthHome
  process.env.MERCURY_CREDENTIAL_STORE = 'file'
  const { enableConfigs } = await import('../../src/platform/settings/config.ts')
  enableConfigs()
  const auth = { ...(await import('../../src/models/sign-in/credentials/auth.ts')), ...(await import('../../src/models/sign-in/lifecycle/oauthLifecycle.ts')) }
  const { storeOAuthAccountInfo } = await import('../../src/models/sign-in/oauth/client.ts')
  storeOAuthAccountInfo({ accountUuid: '00000000-0000-4000-8000-00000000c0de', emailAddress: 'sam@example.com' })
  auth.saveOAuthTokensIfNeeded({
    accessToken: 'fixture-access-token',
    refreshToken: 'fixture-refresh-token',
    expiresAt: Date.now() - 60_000,
    scopes: ['user:inference', 'user:profile'],
    subscriptionType: 'max',
    rateLimitTier: 'default_claude_max_20x',
  })
  const boxDir = join(work, 'box')
  mkdirSync(boxDir, { recursive: true })
  const ownBox = spawn(SYSTEM_PYTHON3, [join(ROOT, 'scripts', 'gate', 'dead-letter.py'), join(boxDir, 'port')], { stdio: 'ignore' })
  const portFile = join(boxDir, 'port')
  const boxUp = await new Promise<boolean>(resolve => {
    const t0 = Date.now()
    const tick = (): void => {
      if (existsSync(portFile) && readTrim(portFile) !== '') return resolve(true)
      if (Date.now() - t0 > 10_000) return resolve(false)
      setTimeout(tick, 100)
    }
    tick()
  })
  check('a box of this section\'s own answers for the pinned base', boxUp)
  const refreshRoad = {
    netlog: join(work, 'net-refresh.log'),
    out: join(work, 'turn-refresh.json'),
    err: join(work, 'turn-refresh.err'),
    rc: join(work, 'turn-refresh.rc'),
    ms: join(work, 'turn-refresh.ms'),
  }
  const boxBase = `http://${BOX_HOST}:${readTrim(portFile)}`
  const env: NodeJS.ProcessEnv = { ...baseEnv, MERCURY_CONFIG_DIR: oauthHome, ANTHROPIC_BASE_URL: boxBase, MERCURY_ANTHROPIC_OAUTH_BASE: boxBase }
  delete env.ANTHROPIC_API_KEY
  spawnSync('bash', ['-c', turnScript({ cwd, ...refreshRoad })], { cwd: ROOT, env, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL' })
  try {
    ownBox.kill('SIGKILL')
  } catch {
  }
  const refreshLines = censusOf(refreshRoad.netlog)
  const refreshOutside = outsideOf(refreshLines)
  const refreshText = readTrim(refreshRoad.out) + readTrim(refreshRoad.err)
  console.log(`  · the refresh road's census: ${refreshLines.length} lines; outside the loopback: ${refreshOutside.join(' · ') || 'none'}`)
  console.log(`  · the refresh road's report: ${refreshText.replace(/\s+/g, ' ').slice(0, 220)}`)
  check('the census was taken on the refresh road (a signed-in home; lines recorded)', refreshLines.length > 0, refreshText.slice(0, 200))
  check('the refresh road makes no connection, lookup or fetch outside the loopback under the two pins', refreshOutside.length === 0, refreshOutside.slice(0, 5).join(' · '))
  check('the refresh went to the box (the census names its port)', refreshLines.some(l => l.endsWith(`tcp ${BOX_HOST}:${readTrim(portFile)}`)), refreshLines.slice(0, 6).join(' · '))
  const ledger = censusOf(`${portFile}.ledger`)
  check('the box answered the token refresh itself (POST /v1/oauth/token in its ledger)', ledger.some(l => l === 'POST /v1/oauth/token'), ledger.join(' · ') || '(empty ledger)')
}

section('§5 — a suite run alone, and the local pool, stand behind the fence the shard stands behind')
{
  const fenced = Object.keys(dump).filter(name => dump[name] === box && name !== 'MERCURY_GATE_DEAD_LETTER').sort()
  const dumpOf = (file: string): Record<string, string> => Object.fromEntries(readTrim(file).split('\n').flatMap(line => (line.indexOf('=') > 0 ? [[line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]] : [])))
  const runner = (envFile: string, more = ''): string => `#!/usr/bin/env bash\n# gate-class: pure\nset -u\n. '${join(ROOT, 'scripts', 'lib', 'suite-env.sh')}' || exit 78; suite_env_guard "$0"\nenv >'${envFile}'\n${more}exit 0\n`
  const answers = (base: string): number => Number(spawnSync('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '3', '-X', 'POST', '-d', '{}', `${base}/v1/messages`], { encoding: 'utf8' }).stdout || 0)
  const lone = { env: join(work, 'lone-env.txt'), answer: join(work, 'lone-answer.txt') }
  mkdirSync(join(work, 'alone', 'lone'), { recursive: true })
  writeFileSync(join(work, 'alone', 'lone', 'run-all.sh'), runner(lone.env, `curl -s -o /dev/null -w '%{http_code}' --max-time 3 -X POST -d '{}' "$ANTHROPIC_BASE_URL/v1/messages" >'${lone.answer}'\n`))
  const scrubbed: NodeJS.ProcessEnv = { ...baseEnv, ANTHROPIC_BASE_URL: INHERITED_GATEWAY }
  for (const k of Object.keys(scrubbed)) if (/^MERCURY_(?:GATE|CI|SUITE)_/.test(k)) delete scrubbed[k]
  const alone = spawnSync('bash', [join(work, 'alone', 'lone', 'run-all.sh')], { cwd: ROOT, env: scrubbed, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' })
  const loneDump = dumpOf(lone.env)
  const loneBox = loneDump.ANTHROPIC_BASE_URL ?? ''
  const loneOpen = fenced.filter(name => loneDump[name] !== loneBox)
  check(
    `a suite run alone has every base the shard fences at one loopback box of its own (${fenced.length} names)`,
    alone.status === 0 && /^http:\/\/127\.0\.0\.1:\d+$/.test(loneBox) && loneBox !== box && fenced.length >= 49 && loneOpen.length === 0,
    alone.status !== 0 ? (alone.stdout + alone.stderr).slice(-300) : loneOpen.length > 0 ? `not at the box ${loneBox || '(unset)'}: ${loneOpen.join(' ')}` : `box ${loneBox || '(unset)'}, ${fenced.length} names`,
  )
  check('a suite run alone gets the 401 of the box from inside the suite', readTrim(lone.answer) === '401', `HTTP ${readTrim(lone.answer) || '(no answer)'}`)
  let gone = false
  for (let n = 0; n < 24 && !gone; n++) {
    gone = answers(loneBox) === 0
    if (!gone) await new Promise(r => setTimeout(r, 250))
  }
  check('the box of a suite run alone exits with its runner', gone, `${loneBox} still answers`)

  const pool = { one: join(work, 'pool-one.txt'), two: join(work, 'pool-two.txt'), verdict: join(work, 'pool-verdict.json') }
  for (const [name, file] of [['one', pool.one], ['two', pool.two]] as const) {
    mkdirSync(join(work, 'pool', name), { recursive: true })
    writeFileSync(join(work, 'pool', name, 'run-all.sh'), runner(file))
  }
  const pooled = spawnSync('bash', ['scripts/run-all-suites.sh'], {
    cwd: ROOT,
    env: { ...scrubbed, MERCURY_GATE_SUITES_DIR: join(work, 'pool'), MERCURY_GATE_NO_PREBUILD: '1', MERCURY_GATE_JOBS: '2', MERCURY_GATE_VERDICT_FILE: pool.verdict },
    encoding: 'utf8',
    timeout: 120_000,
    killSignal: 'SIGKILL',
  })
  const one = dumpOf(pool.one)
  const two = dumpOf(pool.two)
  const poolBox = one.ANTHROPIC_BASE_URL ?? ''
  const poolOpen = fenced.filter(name => one[name] !== poolBox || two[name] !== poolBox)
  check(
    'the local pool starts one box, and both of its suites have every fenced base at it',
    pooled.status === 0 && /^http:\/\/127\.0\.0\.1:\d+$/.test(poolBox) && poolOpen.length === 0 && one.MERCURY_GATE_DEAD_LETTER === poolBox && two.MERCURY_GATE_DEAD_LETTER === poolBox,
    pooled.status !== 0 ? (pooled.stdout + pooled.stderr).slice(-300) : `box ${poolBox || '(unset)'}; not at it: ${poolOpen.join(' ') || 'none'}; the second suite's box ${two.ANTHROPIC_BASE_URL ?? '(unset)'}`,
  )
}

clearTimeout(guard)
cleanup()
console.log(`\n${failures === 0 ? '✅' : '❌'} prove-hermetic-shard — ${failures === 0 ? 'all checks pass' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
