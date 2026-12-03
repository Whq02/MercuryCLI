#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.NODE_ENV = 'test'

import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { rootVars, textOf, visitAsTab, type TabVisit } from '../lib/signInTab.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DIST = process.env.MERCURY_PROOF_DIST ?? join(ROOT, 'dist', 'mercury.mjs')
const FIX = 'change the save step `mercury auth login` hands the flow (`settle` in authLogin, src/commands/verbs/auth.ts) or the flow that awaits it (src/models/sign-in/oauth/index.ts); the head and ground come from signInPageLook in src/screen/widgets/signInPageLook.ts'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail === '' ? '' : `${detail} | `}${FIX}`}`)
}

if (!existsSync(DIST)) {
  console.log(`no bundle at ${DIST} — build first (bun run build.ts); this proof drives the artifact`)
  process.exit(1)
}
if (process.platform === 'win32') {
  console.log('  SKIP — the browser this proof hands the product is a POSIX shell script; the loopback rows of scripts/accounts/prove-sign-in-listeners-answer.ts cover Windows')
  process.exit(0)
}

for (const key of Object.keys(process.env)) if (/^MERCURY_COMPAT_/.test(key)) delete process.env[key]
for (const key of ['MERCURY_HOME', 'MERCURY_AUTH_SCOPE_DIR', 'MERCURY_CRITTER', 'MERCURY_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) delete process.env[key]
const scratch = mkdtempSync(join(tmpdir(), 'prove-auth-login-built-'))
process.env.MERCURY_CONFIG_DIR = join(scratch, 'proof-home')
const { FLAG_REGISTRY } = await import('../../src/platform/substrate/flagRegistry.ts')

const REFRESH = 'fixture-login-refresh-token'
const answered: string[] = []
const provider = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    const url = new URL(request.url)
    answered.push(`${request.method} ${url.pathname}`)
    if (request.method === 'GET' && url.pathname === '/oauth/authorize') {
      const back = new URL(url.searchParams.get('redirect_uri') ?? 'http://127.0.0.1:1/callback')
      back.searchParams.set('code', 'fixture-login-code')
      back.searchParams.set('state', url.searchParams.get('state') ?? '')
      return new Response(null, { status: 302, headers: { location: back.href } })
    }
    if (request.method === 'POST' && url.pathname === '/v1/oauth/token') {
      await request.text()
      return Response.json({ access_token: 'fixture-login-access-token', refresh_token: REFRESH, expires_in: 3600, scope: 'user:profile user:inference', account: { uuid: 'account-fixture', email_address: 'alex@example.com' }, organization: { uuid: 'organization-fixture' } })
    }
    if (request.method === 'GET' && url.pathname === '/api/oauth/profile') {
      return Response.json({ account: { uuid: 'account-fixture', email: 'alex@example.com', display_name: 'Alex', created_at: '2025-01-01T00:00:00Z' }, organization: { uuid: 'organization-fixture', organization_type: 'claude_max', rate_limit_tier: 'default_claude_max_5x', billing_type: 'stripe_subscription', subscription_created_at: '2025-01-01T00:00:00Z' } })
    }
    return Response.json({ error: 'not an address of this stand-in' }, { status: 404 })
  },
})
const origin = `http://127.0.0.1:${provider.port}`
const dead = 'http://127.0.0.1:1'
const BASE_ENV = /^(?:MERCURY_UPDATE_API_BASE_URL|MERCURY_[A-Z0-9_]+_BASE)$/
const deadBases = Object.fromEntries(['ANTHROPIC_BASE_URL', ...FLAG_REGISTRY.map(row => row.env).filter(name => BASE_ENV.test(name))].map(name => [name, dead]))

type Login = { tab: TabVisit; storedAtPage: string; status: number | null; stdout: string; stderr: string }
async function login(name: string, config: Record<string, unknown>): Promise<Login> {
  const home = join(scratch, name)
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, '.mercury.json'), JSON.stringify({ hasCompletedOnboarding: true, ...config }))
  const opened = join(scratch, `${name}.opened`)
  const browser = join(scratch, `${name}-browser.sh`)
  writeFileSync(browser, `#!/bin/sh\nprintf '%s' "$1" > '${opened}'\n`)
  chmodSync(browser, 0o755)
  const env: Record<string, string | undefined> = {
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    ...deadBases,
    MERCURY_CONFIG_DIR: home,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_ANTHROPIC_OAUTH_BASE: origin,
    MERCURY_BOOT_PREFLIGHT: '0',
    BROWSER: browser,
  }
  const child = spawn(nodeBinPath(), [DIST, 'auth', 'login'], { cwd: scratch, env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += String(chunk) })
  child.stderr.on('data', chunk => { stderr += String(chunk) })
  const ended = new Promise<number | null>(resolveEnd => child.once('close', status => resolveEnd(status)))
  const killer = setTimeout(() => child.kill('SIGTERM'), 60_000)
  const deadline = Date.now() + 45_000
  while (!(existsSync(opened) && readFileSync(opened, 'utf8') !== '') && Date.now() < deadline) await new Promise(resolveWait => setTimeout(resolveWait, 25))
  const address = existsSync(opened) ? readFileSync(opened, 'utf8') : ''
  const tab = address === '' ? { hops: [], url: '', status: 0, headers: new Headers(), body: '' } : await visitAsTab(address)
  const credentials = join(home, '.credentials.json')
  const store = existsSync(credentials) ? (JSON.parse(readFileSync(credentials, 'utf8')) as { claudeAiOauth?: { refreshToken?: unknown } }) : {}
  const storedAtPage = typeof store.claudeAiOauth?.refreshToken === 'string' ? store.claudeAiOauth.refreshToken : '(none)'
  const status = await ended
  clearTimeout(killer)
  return { tab, storedAtPage, status, stdout, stderr }
}

const titleOf = (visit: TabVisit): string => /<title>(.*?)<\/title>/.exec(visit.body)?.[1] ?? `(no page, status ${visit.status})`
const rowOf = (visit: TabVisit, label: string): string => textOf(new RegExp(`<dt>${label}</dt><dd>(.*?)</dd>`).exec(visit.body)?.[1] ?? '(no row)').replace(/\s+/g, ' ').trim()
const headOf = (visit: TabVisit, prefers: 'light' | 'dark'): string => {
  const vars = rootVars(visit.body, prefers)
  return [vars['--bg'], vars['--h-main'], vars['--terra'], vars['--claw']].join(' ')
}

try {
  console.log('`mercury auth login` on the built bundle, against a loopback stand-in for the provider')
  const configured = await login('configured', { theme: 'dark', defaultCritter: 'jellyfish' })
  check('the verb saves the credentials before the tab is told connected and saved, then says it is signed in', configured.status === 0 && configured.stdout.includes('Signed in') && configured.tab.status === 200 && titleOf(configured.tab) === 'Connected - Anthropic - Mercury' && rowOf(configured.tab, 'Credentials') === 'Saved locally for Mercury CLI' && configured.storedAtPage === REFRESH, `exit ${configured.status} | ${titleOf(configured.tab)} | Credentials: ${rowOf(configured.tab, 'Credentials')} | store when the page came: ${configured.storedAtPage} | ${configured.stderr.slice(-300)}`)
  check("with no screen running, the verb's page takes the configured theme and variant: the jellyfish band on the dark ground, whatever the browser prefers", headOf(configured.tab, 'light') === '#0D181B #EDE8DD #6FC7E8 #3F7E96' && headOf(configured.tab, 'dark') === headOf(configured.tab, 'light') && configured.tab.body.includes('<meta name="color-scheme" content="dark">'), `${headOf(configured.tab, 'light')} | ${headOf(configured.tab, 'dark')}`)
  const plain = await login('unconfigured', {})
  check("with no theme and no variant configured, the verb's page takes the default head on the dark ground", plain.status === 0 && headOf(plain.tab, 'light') === '#0D181B #EDE8DD #DD4444 #7B3232' && headOf(plain.tab, 'dark') === headOf(plain.tab, 'light'), `exit ${plain.status} | ${headOf(plain.tab, 'light')} | ${plain.stderr.slice(-300)}`)
} finally {
  provider.stop(true)
  removeScratch(scratch)
}

console.log(`\n ${checks} checks, ${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
