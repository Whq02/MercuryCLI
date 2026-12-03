#!/usr/bin/env bun
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import '../lib/hermetic.ts'
import puppeteer, { type Browser } from 'puppeteer-core'
import { builtAuthLogin, startAnthropicStandIn } from '../lib/builtProduct.ts'
import { removeScratch } from '../lib/removeScratch.ts'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

const argv = process.argv.slice(2)
const outAt = argv.indexOf('--out')
const out = outAt >= 0 && argv[outAt + 1] ? resolve(argv[outAt + 1]!) : mkdtempSync(join(tmpdir(), 'live-sign-in-page-'))
const USAGE = 'usage: MERCURY_BROWSER_PATH=<a Chrome or Chromium binary> bun scripts/accounts/live-sign-in-page-browser.ts [--out <folder for the screenshots>] — needs dist/mercury.mjs built from this tree (bun run build.ts); it runs `mercury auth login` from the bundle against a loopback stand-in for the provider and opens each page in that real browser, which prefers light'
if (argv.includes('--help') || process.platform === 'win32') {
  console.log(USAGE)
  process.exit(2)
}
const { resolveBrowser } = await import('../../src/integrations/browser/browserResolver.ts')
const chrome = resolveBrowser()
if (chrome.state !== 'ok') {
  console.log(`no browser to drive: ${chrome.note}\n${USAGE}`)
  process.exit(2)
}
mkdirSync(out, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'live-sign-in-page-browser-'))
const standIn = startAnthropicStandIn()

type Ended = { status: number | null; stdout: string; stderr: string }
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
function report(name: string, seen: Seen, want: Partial<Seen>, exit?: Ended, wantExit?: number): void {
  const wrong = Object.entries(want).filter(([key, value]) => seen[key as keyof Seen] !== value).map(([key, value]) => `${key} ${JSON.stringify(seen[key as keyof Seen])}, wanted ${JSON.stringify(value)}`)
  if (!/^\/done\/[0-9a-f]{16}$/.test(seen.path) || seen.query !== '') wrong.push(`the page is at ${seen.path}${seen.query}`)
  if (wantExit !== undefined && exit?.status !== wantExit) wrong.push(`mercury auth login ended ${exit?.status}, wanted ${wantExit}: ${`${exit?.stdout ?? ''}${exit?.stderr ?? ''}`.trim().split('\n').at(-1)}`)
  if (wrong.length > 0) failures++
  console.log(`\n${wrong.length === 0 ? 'PASS' : 'FAIL'} ${name}: ${seen.status} "${seen.title}" at ${seen.path}`)
  console.log(`  ground ${seen.ground} · head ${seen.head} · band ${seen.band} · deep ${seen.deep}`)
  console.log(`  h1 "${seen.h1}" · screenshot ${seen.shot}`)
  for (const line of wrong) console.log(`  ✗ ${line}`)
}

const octopus = { theme: 'dark', defaultCritter: 'octopus' }
const browser = await puppeteer.launch({ executablePath: chrome.executablePath, headless: true, userDataDir: join(profile, 'browser-profile'), args: ['--no-first-run', '--no-default-browser-check'] })
try {
  console.log(`${chrome.label} at ${chrome.executablePath}, preferring light; screenshots in ${out}`)

  const violet = await builtAuthLogin(standIn, { config: octopus })
  report('connected, a dark Mercury with the octopus head', await (await open(browser, 'connected-violet', violet.address)).seen, { status: 200, title: 'Connected - Anthropic - Mercury', ...DARK, band: rgb('#B07BE0'), deep: rgb('#6E4BA0') }, await violet.ended, 0)

  const plain = await builtAuthLogin(standIn)
  report('connected, a Mercury with nothing configured', await (await open(browser, 'connected-default', plain.address)).seen, { status: 200, ...DARK, band: rgb('#DD4444'), deep: rgb('#7B3232') }, await plain.ended, 0)

  const mono = await builtAuthLogin(standIn, { config: { theme: 'mono' } })
  report('connected, a black-and-white Mercury (the browser chooses)', await (await open(browser, 'connected-mono', mono.address)).seen, { status: 200, ground: rgb('#FFFFFF'), head: rgb('#142327'), band: rgb('#C53030'), deep: rgb('#7B2A2A') }, await mono.ended, 0)

  standIn.modes.authorize = 'refuse'
  const refused = await builtAuthLogin(standIn, { config: octopus })
  report('refused at the provider', await (await open(browser, 'refused', refused.address)).seen, { status: 400, title: 'Refused - Anthropic - Mercury', ...DARK }, await refused.ended, 1)
  standIn.modes.authorize = 'ok'

  standIn.modes.token = 'refuse'
  const failed = await builtAuthLogin(standIn, { config: octopus })
  report('the code refused at the exchange', await (await open(browser, 'exchange-failed', failed.address)).seen, { status: 400, h1: 'Anthropic refused the sign‑in code', ...DARK }, await failed.ended, 1)
  standIn.modes.token = 'ok'

  const unsaved = await builtAuthLogin(standIn, {
    config: octopus,
    prepare: configDir => {
      writeFileSync(join(configDir, '.credentials.json'), '{}')
      chmodSync(join(configDir, '.credentials.json'), 0o000)
    },
  })
  report('exchanged, and the store refused the credentials', await (await open(browser, 'not-saved', unsaved.address)).seen, { status: 500, h1: 'Anthropic sign‑in was not saved', ...DARK }, await unsaved.ended, 1)

  standIn.modes.authorize = 'stray-once'
  const strayed = await builtAuthLogin(standIn, { config: octopus })
  report('a callback under another state', await (await open(browser, 'mismatch', strayed.address)).seen, { status: 400, title: 'State mismatch - Anthropic - Mercury', ...DARK })
  report('the same sign-in, finished afterwards', await (await open(browser, 'mismatch-then-connected', strayed.address)).seen, { status: 200, title: 'Connected - Anthropic - Mercury', ...DARK }, await strayed.ended, 0)

  standIn.modes.token = 'hold'
  const asked = standIn.asked.token
  const held = await builtAuthLogin(standIn, { config: octopus })
  const first = await open(browser, 'in-progress-first-tab', held.address)
  while (standIn.asked.token === asked) await new Promise(resume => setTimeout(resume, 25))
  const authorize = new URL(held.address)
  const callback = new URL(authorize.searchParams.get('redirect_uri') ?? '')
  callback.searchParams.set('code', 'fixture-browser-code-second-tab')
  callback.searchParams.set('state', authorize.searchParams.get('state') ?? '')
  report('a second tab while the exchange runs', await (await open(browser, 'in-progress', callback.href)).seen, { status: 409, title: 'In progress - Anthropic - Mercury', ...DARK })
  report('an address that holds no page', await (await open(browser, 'late', new URL('/done/0000000000000000', callback).href)).seen, { status: 410, title: 'Sign-in ended - Anthropic - Mercury', ...DARK })
  standIn.modes.token = 'ok'
  standIn.release()
  report('the first tab, once the exchange is done', await first.seen, { status: 200, title: 'Connected - Anthropic - Mercury', ...DARK }, await held.ended, 0)
} catch (error) {
  failures++
  console.log(`\nFAIL the built bundle could not be driven: ${error instanceof Error ? error.message : String(error)}`)
} finally {
  await browser.close()
  standIn.stop()
  removeScratch(profile)
}
console.log(failures === 0 ? `\nevery page read as expected in ${chrome.label}` : `\n${failures} page(s) not as expected`)
process.exit(failures === 0 ? 0 : 1)
