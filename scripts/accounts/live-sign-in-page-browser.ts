#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer, { type Browser } from 'puppeteer-core'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DIST = process.env.MERCURY_PROOF_DIST ?? join(ROOT, 'dist', 'mercury.mjs')
const argv = process.argv.slice(2)
const outAt = argv.indexOf('--out')
const out = outAt >= 0 && argv[outAt + 1] ? resolve(argv[outAt + 1]!) : mkdtempSync(join(tmpdir(), 'live-sign-in-page-'))
const USAGE = 'usage: MERCURY_BROWSER_PATH=<a Chrome or Chromium binary> bun scripts/accounts/live-sign-in-page-browser.ts [--out <folder for the screenshots>] — needs dist/mercury.mjs (bun run build.ts); it runs `mercury auth login` from the bundle against a loopback stand-in for the provider and opens each page in that real browser, which prefers light'
if (!existsSync(DIST) || argv.includes('--help') || process.platform === 'win32') {
  console.log(USAGE)
  process.exit(2)
}
const { resolveBrowser } = await import('../../src/integrations/browser/browserResolver.ts')
const chrome = resolveBrowser()
if (chrome.state !== 'ok') {
  console.log(`no browser to drive: ${chrome.note}\n${USAGE}`)
  process.exit(2)
}
const { FLAG_REGISTRY } = await import('../../src/platform/substrate/flagRegistry.ts')
mkdirSync(out, { recursive: true })
const scratch = mkdtempSync(join(tmpdir(), 'live-sign-in-page-run-'))

const stand = { authorize: 'ok' as 'ok' | 'refuse' | 'stray-once', token: 'ok' as 'ok' | 'refuse' | 'hold', asked: 0, release: () => {} }
const provider = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/oauth/authorize') {
      const back = new URL(url.searchParams.get('redirect_uri') ?? 'http://127.0.0.1:1/callback')
      const state = url.searchParams.get('state') ?? ''
      if (stand.authorize === 'refuse') {
        back.searchParams.set('error', 'access_denied')
        back.searchParams.set('error_description', 'The person declined at the provider.')
        back.searchParams.set('state', state)
      } else {
        back.searchParams.set('code', 'fixture-browser-code')
        back.searchParams.set('state', stand.authorize === 'stray-once' ? 'not-this-attempt' : state)
        if (stand.authorize === 'stray-once') stand.authorize = 'ok'
      }
      return new Response(null, { status: 302, headers: { location: back.href } })
    }
    if (request.method === 'POST' && url.pathname === '/v1/oauth/token') {
      await request.text()
      stand.asked++
      if (stand.token === 'hold') await new Promise<void>(resolveHold => { stand.release = resolveHold })
      if (stand.token === 'refuse') return Response.json({ error: 'invalid_grant', error_description: 'The code was already used.' }, { status: 400 })
      return Response.json({ access_token: 'fixture-browser-access', refresh_token: 'fixture-browser-refresh', expires_in: 3600, scope: 'user:profile user:inference', account: { uuid: 'account-fixture', email_address: 'alex@example.com' }, organization: { uuid: 'organization-fixture' } })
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

type Run = { address: string; ended: Promise<{ status: number | null; said: string }> }
async function login(name: string, config: Record<string, unknown>, beforeStart: (home: string) => void = () => {}): Promise<Run> {
  const home = join(scratch, name)
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, '.mercury.json'), JSON.stringify({ hasCompletedOnboarding: true, ...config }))
  beforeStart(home)
  const opened = join(scratch, `${name}.opened`)
  const browserScript = join(scratch, `${name}-browser.sh`)
  writeFileSync(browserScript, `#!/bin/sh\nprintf '%s' "$1" > '${opened}'\n`)
  chmodSync(browserScript, 0o755)
  const env = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, ...deadBases, MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_ANTHROPIC_OAUTH_BASE: origin, MERCURY_BOOT_PREFLIGHT: '0', BROWSER: browserScript }
  const child = spawn(nodeBinPath(), [DIST, 'auth', 'login'], { cwd: scratch, env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] })
  let said = ''
  child.stdout.on('data', chunk => { said += String(chunk) })
  child.stderr.on('data', chunk => { said += String(chunk) })
  const killer = setTimeout(() => child.kill('SIGTERM'), 60_000)
  const ended = new Promise<{ status: number | null; said: string }>(resolveEnd => child.once('close', status => { clearTimeout(killer); resolveEnd({ status, said }) }))
  const deadline = Date.now() + 45_000
  while (!(existsSync(opened) && readFileSync(opened, 'utf8') !== '') && Date.now() < deadline) await new Promise(resolveWait => setTimeout(resolveWait, 25))
  return { address: existsSync(opened) ? readFileSync(opened, 'utf8') : '', ended }
}

type Seen = { path: string; query: string; status: number; title: string; h1: string; ground: string; head: string; band: string; deep: string; shot: string }
async function open(browser: Browser, name: string, address: string): Promise<{ seen: Promise<Seen> }> {
  const page = await browser.newPage()
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }])
  const seen = page.goto(address, { waitUntil: 'load', timeout: 45_000 }).then(async response => {
    const shot = join(out, `${name}.png`)
    await page.screenshot({ path: shot, fullPage: true })
    const facts = await page.evaluate(() => {
      const fill = (selector: string): string => { const found = document.querySelector(selector); return found === null ? '' : getComputedStyle(found).fill }
      return { title: document.title, h1: document.querySelector('h1')?.textContent ?? '', ground: getComputedStyle(document.body).backgroundColor, head: fill('.h-main'), band: fill('.h-band'), deep: fill('.h-band-deep') }
    })
    const final = new URL(page.url())
    return { path: final.pathname, query: final.search, status: response?.status() ?? 0, ...facts, shot }
  }, (error: unknown) => ({ path: '', query: '', status: 0, title: `no page: ${error instanceof Error ? error.message : String(error)}`, h1: '', ground: '', head: '', band: '', deep: '', shot: '(none)' }))
  return { seen }
}

const rgb = (hex: string): string => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`
const DARK = { ground: rgb('#0D181B'), head: rgb('#EDE8DD') }
let failures = 0
function report(name: string, seen: Seen, want: Partial<Seen>, exit?: { status: number | null; said: string }, wantExit?: number): void {
  const wrong = Object.entries(want).filter(([key, value]) => seen[key as keyof Seen] !== value).map(([key, value]) => `${key} ${JSON.stringify(seen[key as keyof Seen])}, wanted ${JSON.stringify(value)}`)
  if (!/^\/done\/[0-9a-f]{16}$/.test(seen.path) || seen.query !== '') wrong.push(`the page is at ${seen.path}${seen.query}`)
  if (wantExit !== undefined && exit?.status !== wantExit) wrong.push(`mercury auth login ended ${exit?.status}, wanted ${wantExit}: ${(exit?.said ?? '').trim().split('\n').at(-1)}`)
  if (wrong.length > 0) failures++
  console.log(`\n${wrong.length === 0 ? 'PASS' : 'FAIL'} ${name}: ${seen.status} "${seen.title}" at ${seen.path}`)
  console.log(`  ground ${seen.ground} · head ${seen.head} · band ${seen.band} · deep ${seen.deep}`)
  console.log(`  h1 "${seen.h1}" · screenshot ${seen.shot}`)
  for (const line of wrong) console.log(`  ✗ ${line}`)
}

const browser = await puppeteer.launch({ executablePath: chrome.executablePath, headless: true, userDataDir: join(scratch, 'browser-profile'), args: ['--no-first-run', '--no-default-browser-check'] })
try {
  console.log(`${chrome.label} at ${chrome.executablePath}, preferring light; bundle ${DIST}; screenshots in ${out}`)

  const violet = await login('connected-violet', { theme: 'dark', defaultCritter: 'octopus' })
  report('connected, a dark Mercury with the octopus head', await (await open(browser, 'connected-violet', violet.address)).seen, { status: 200, title: 'Connected - Anthropic - Mercury', ...DARK, band: rgb('#B07BE0'), deep: rgb('#6E4BA0') }, await violet.ended, 0)

  const plain = await login('connected-default', {})
  report('connected, a Mercury with nothing configured', await (await open(browser, 'connected-default', plain.address)).seen, { status: 200, ...DARK, band: rgb('#DD4444'), deep: rgb('#7B3232') }, await plain.ended, 0)

  const mono = await login('connected-mono', { theme: 'mono' })
  report('connected, a black-and-white Mercury (the browser chooses)', await (await open(browser, 'connected-mono', mono.address)).seen, { status: 200, ground: rgb('#FFFFFF'), head: rgb('#142327'), band: rgb('#C53030'), deep: rgb('#7B2A2A') }, await mono.ended, 0)

  stand.authorize = 'refuse'
  const refused = await login('refused', { theme: 'dark', defaultCritter: 'octopus' })
  report('refused at the provider', await (await open(browser, 'refused', refused.address)).seen, { status: 400, title: 'Refused - Anthropic - Mercury', ...DARK }, await refused.ended, 1)
  stand.authorize = 'ok'

  stand.token = 'refuse'
  const failed = await login('exchange-failed', { theme: 'dark', defaultCritter: 'octopus' })
  report('the code refused at the exchange', await (await open(browser, 'exchange-failed', failed.address)).seen, { status: 400, h1: 'Anthropic refused the sign‑in code', ...DARK }, await failed.ended, 1)
  stand.token = 'ok'

  const unsaved = await login('not-saved', { theme: 'dark', defaultCritter: 'octopus' }, home => {
    writeFileSync(join(home, '.credentials.json'), '{}')
    chmodSync(join(home, '.credentials.json'), 0o000)
  })
  report('exchanged, and the store refused the credentials', await (await open(browser, 'not-saved', unsaved.address)).seen, { status: 500, h1: 'Anthropic sign‑in was not saved', ...DARK }, await unsaved.ended, 1)

  stand.authorize = 'stray-once'
  const strayed = await login('mismatch-then-connected', { theme: 'dark', defaultCritter: 'octopus' })
  report('a callback under another state', await (await open(browser, 'mismatch', strayed.address)).seen, { status: 400, title: 'State mismatch - Anthropic - Mercury', ...DARK })
  report('the same sign-in, finished afterwards', await (await open(browser, 'mismatch-then-connected', strayed.address)).seen, { status: 200, title: 'Connected - Anthropic - Mercury', ...DARK }, await strayed.ended, 0)

  stand.token = 'hold'
  const asked = stand.asked
  const held = await login('in-progress', { theme: 'dark', defaultCritter: 'octopus' })
  const first = await open(browser, 'in-progress-first-tab', held.address)
  while (stand.asked === asked) await new Promise(resolveWait => setTimeout(resolveWait, 25))
  const authorize = new URL(held.address)
  const callback = new URL(authorize.searchParams.get('redirect_uri') ?? '')
  callback.searchParams.set('code', 'fixture-browser-code-second-tab')
  callback.searchParams.set('state', authorize.searchParams.get('state') ?? '')
  report('a second tab while the exchange runs', await (await open(browser, 'in-progress', callback.href)).seen, { status: 409, title: 'In progress - Anthropic - Mercury', ...DARK })
  report('an address that holds no page', await (await open(browser, 'late', new URL('/done/0000000000000000', callback).href)).seen, { status: 410, title: 'Sign-in ended - Anthropic - Mercury', ...DARK })
  stand.token = 'ok'
  stand.release()
  report('the first tab, once the exchange is done', await first.seen, { status: 200, title: 'Connected - Anthropic - Mercury', ...DARK }, await held.ended, 0)
} finally {
  await browser.close()
  provider.stop(true)
  removeScratch(scratch)
}
console.log(failures === 0 ? `\nevery page read as expected in ${chrome.label}` : `\n${failures} page(s) not as expected`)
process.exit(failures === 0 ? 0 : 1)
