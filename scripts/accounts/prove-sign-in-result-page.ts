#!/usr/bin/env bun
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { markupOf, outsideLook, ownerRuleFaults, pageFaults, rootVars, SIGN_IN_PAGE_HEADERS, textOf } from '../lib/signInTab.ts'

const FIX = "change renderSignInPage in src/platform/network/signInPage.ts (the words, the rows, the escaping, the clamps) or the style and the art in src/platform/network/signInPageArt.ts; the page as the owner picked it is scripts/accounts/fixtures/sign-in-page/<state>.html"
let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail === '' ? '' : `${detail} | `}${FIX}`}`)
}
function section(title: string): void {
  console.log(`\n${'─'.repeat(76)}\n${title}\n${'─'.repeat(76)}`)
}

type Page = typeof import('../../src/platform/network/signInPage.ts')
type Input = Parameters<Page['renderSignInPage']>[0]
type Outcome = Input['outcome']

let page: Page | undefined
try {
  page = await import('../../src/platform/network/signInPage.ts')
} catch (error) {
  check('the one module that writes the sign-in result page exists', false, error instanceof Error ? error.message.split('\n')[0]! : String(error))
}

const SAMPLES: ReadonlyArray<readonly [Outcome, number, Input]> = [
  ['connected', 200, { look: null, roadKind: 'sign-in', providerName: 'Anthropic', accountLabel: 'alex@example.com', planBadge: 'Max', outcome: 'connected' }],
  [
    'refused',
    400,
    {
      look: null,
      roadKind: 'sign-in',
      providerName: 'Google Gemini',
      authorityName: 'Google',
      outcome: 'refused',
      reasonCode: 'access_denied',
      reasonDetail: 'This Google account is not listed under Test users for your OAuth client.',
      nextStep: { beforeCommand: 'Add this account under Test users in Google Cloud Console, then run', command: '/logins', afterCommand: 'in Mercury.' },
    },
  ],
  ['mismatch', 400, { look: null, roadKind: 'mcp-oauth', providerName: 'Linear', planBadge: 'mcp.linear.app', outcome: 'mismatch' }],
  ['exchange-failed', 400, { look: null, roadKind: 'sign-in', providerName: 'OpenAI', outcome: 'exchange-failed', reasonCode: 'invalid_grant', reasonDetail: 'The authorization code expired or was already used (HTTP 400).' }],
  ['late', 410, { look: null, roadKind: 'sign-in', providerName: 'Devin', outcome: 'late' }],
  ['in-progress', 409, { look: null, roadKind: 'sign-in', providerName: 'OpenRouter', outcome: 'in-progress', terminalStatus: 'Finishing key exchange' }],
]

function firstDifference(got: string, want: string): string {
  const mine = got.split('\n')
  const theirs = want.split('\n')
  for (let line = 0; line < Math.max(mine.length, theirs.length); line++) {
    if (mine[line] !== theirs[line]) return `line ${line + 1}: wrote ${JSON.stringify((mine[line] ?? '').slice(0, 160))}, the owner's page has ${JSON.stringify((theirs[line] ?? '').slice(0, 160))}`
  }
  return 'the same lines, another length'
}

if (page !== undefined) {
  const render = page.renderSignInPage

  section('§1 each state, given the sample values of the page the owner picked, is that page byte for byte')
  for (const [state, status, input] of SAMPLES) {
    const want = readFileSync(join(import.meta.dir, 'fixtures', 'sign-in-page', `${state}.html`), 'utf8')
    const got = render(input)
    check(`${state}: the page written is the owner's page`, got.body === want, got.body === want ? '' : firstDifference(got.body, want))
    check(`${state}: answered ${status}`, got.status === status, `status ${got.status}`)
    const headers = Object.fromEntries(Object.entries(got.headers).map(([name, value]) => [name.toLowerCase(), value]))
    check(`${state}: carries the eight page headers and no other`, JSON.stringify(Object.entries(headers).sort()) === JSON.stringify(Object.entries(SIGN_IN_PAGE_HEADERS).sort()), JSON.stringify(headers))
    const title = /<title>(.*?)<\/title>/.exec(got.body)?.[1] ?? ''
    check(`${state}: the tab title joins its parts with hyphens`, / - .+ - Mercury$/.test(title) && !/[·•⋅∙]/.test(title), title)
  }

  section('§2 every state on both kinds of sign-in, bare and with every optional value, keeps the rules the owner set')
  const OUTCOMES: Outcome[] = ['connected', 'refused', 'mismatch', 'exchange-failed', 'unsaved', 'late', 'in-progress']
  const full: Partial<Input> = {
    authorityName: 'Google',
    accountLabel: 'alex@example.com',
    planBadge: 'Max',
    reasonCode: 'invalid_grant',
    reasonDetail: 'The token endpoint answered HTTP 502.',
    effect: 'Credentials were saved by this request',
    terminalStatus: 'Cancelled in terminal after exchange started; credentials were saved',
    upstream: true,
    nextStep: { beforeCommand: 'Close this tab and run', command: '/logins', afterCommand: 'in Mercury to verify or sign out.' },
  }
  for (const roadKind of ['sign-in', 'mcp-oauth'] as const) {
    for (const outcome of OUTCOMES) {
      for (const [shape, extra] of [['bare', {}], ['full', full]] as const) {
        const got = render({ look: null, roadKind, providerName: 'Linear', outcome, ...extra })
        const faults = [...pageFaults(got.body), ...ownerRuleFaults(got.body)]
        check(`${roadKind} ${outcome} (${shape}): one self-contained page inside the owner's twenty rules`, faults.length === 0, faults.join('; '))
      }
    }
  }
  const bareConnected = render({ look: null, roadKind: 'sign-in', providerName: 'OpenRouter', outcome: 'connected' })
  check('with no account known the connected page has no Account row and still says where the credentials are', !bareConnected.body.includes('<dt>Account</dt>') && bareConnected.body.includes('<dt>Credentials</dt><dd>Saved locally for Mercury CLI</dd>'))
  const unsaved = render({ look: null, roadKind: 'sign-in', providerName: 'Anthropic', outcome: 'connected', accountLabel: 'alex@example.com', credentialsSaved: false })
  check('a sign-in that stored nothing does not say credentials were saved', !unsaved.body.includes('Saved locally'))
  const upstream = render({ look: null, roadKind: 'sign-in', providerName: 'OpenAI', outcome: 'exchange-failed', upstream: true })
  check('an exchange the provider failed to answer is 502, any other failed exchange 400', upstream.status === 502 && render({ look: null, roadKind: 'sign-in', providerName: 'OpenAI', outcome: 'exchange-failed' }).status === 400, `status ${upstream.status}`)
  const mcp = render({ look: null, roadKind: 'mcp-oauth', providerName: 'Linear', planBadge: 'mcp.linear.app', outcome: 'late' })
  check('an MCP sign-in names the server and its host and points at /mcp', mcp.body.includes('<dt>MCP server</dt>') && mcp.body.includes('<span class="meta">mcp.linear.app</span>') && mcp.body.includes('<code>/mcp</code>') && !mcp.body.includes('/logins'))
  const notSaved = render({ look: null, roadKind: 'sign-in', providerName: 'Anthropic', outcome: 'unsaved', reasonCode: 'invalid_grant', reasonDetail: 'The authorization code expired or was already used (HTTP 400).' })
  const unsavedWords = textOf(notSaved.body.replace(/<style>.*?<\/style>/s, '').replace(/<svg\b.*?<\/svg>/gs, '')).replace(/\s+/g, ' ').replaceAll('\u2011', '-')
  check('a sign-in that was exchanged and could not be saved has a page of its own, 500, that says so and borrows no word of a refused code', notSaved.status === 500 && notSaved.body.includes('<title>Sign-in failed - Anthropic - Mercury</title>') && unsavedWords.includes('Anthropic sign-in was not saved') && unsavedWords.includes('Mercury received the redirect and the token exchange succeeded.') && notSaved.body.includes('<dt>Reason</dt><dd>The credentials could not be saved.</dd>') && unsavedWords.includes('Sign-in ended; no credentials saved') && !/refused|invalid_grant|expired|token exchange failed/.test(unsavedWords), unsavedWords.slice(0, 400))
  const success = OUTCOMES.filter(outcome => render({ look: null, roadKind: 'sign-in', providerName: 'OpenAI', outcome }).status < 300)
  check('only the connected state answers 2xx', success.join(' ') === 'connected', success.join(' '))
  const sayingConnected = OUTCOMES.filter(outcome => /Connected|is connected/.test(textOf(render({ look: null, roadKind: 'sign-in', providerName: 'OpenAI', outcome, ...full }).body.replace(/<style>.*?<\/style>/s, ''))))
  check('only the connected state says connected', sayingConnected.join(' ') === 'connected', sayingConnected.join(' '))

  section('§3 hostile values change the words on the page and nothing else')
  const hostile = `<script>alert(1)</script>"'><img src=x onerror=alert(1)>\r\n\t\u0000\u001b[31m see https://evil.example/steal?code=abc&state=def javascript://x `
  const long = `${'x'.repeat(1990)} <b>tail</b>`
  const benign = (outcome: Outcome): Input => ({
    look: null,
    roadKind: 'sign-in',
    providerName: 'P',
    authorityName: 'A',
    accountLabel: 'a',
    planBadge: 'b',
    outcome,
    reasonCode: 'word',
    reasonDetail: 'd',
    effect: 'e',
    terminalStatus: 't',
    nextStep: { beforeCommand: 'n', command: '/logins', afterCommand: 'm' },
  })
  for (const outcome of OUTCOMES) {
    const calm = render(benign(outcome)).body
    for (const [name, value] of [['markup and control characters', hostile], ['a 2,000 character value', long]] as const) {
      const got = render({
        ...benign(outcome),
        providerName: value,
        authorityName: value,
        accountLabel: value,
        planBadge: value,
        reasonDetail: value,
        effect: value,
        terminalStatus: value,
        nextStep: { beforeCommand: value, command: '/logins', afterCommand: value },
      }).body
      check(`${outcome}: ${name} in every text value leaves the page's markup as it was`, markupOf(got) === markupOf(calm), firstDifference(markupOf(got), markupOf(calm)))
      const controls = got.replace(/\n/g, '').match(/[\u0000-\u001f\u007f]/g) ?? []
      check(`${outcome}: ${name} leaves no control character and no extra line`, controls.length === 0 && got.split('\n').length === calm.split('\n').length, `${controls.length} control characters, ${got.split('\n').length} lines against ${calm.split('\n').length}`)
      check(`${outcome}: ${name} names no outside address and stays under 16,384 bytes`, pageFaults(got).filter(fault => fault.includes('outside address') || fault.includes('bytes')).length === 0 && !got.includes('evil.example') && !got.includes('javascript:'), pageFaults(got).join('; '))
    }
  }
  const clamped = render({ ...benign('refused'), providerName: 'p'.repeat(500), accountLabel: 'a'.repeat(500), reasonDetail: 'd'.repeat(2000) }).body
  const longest = Math.max(...textOf(clamped.replace(/<style>.*?<\/style>/s, '').replace(/<svg\b.*?<\/svg>/gs, '')).split(/\s+/).map(word => word.length))
  check('a provider name is cut at 80 characters and a reason at 240', longest === 240 && clamped.includes(`<h1>${'p'.repeat(80)} refused`), `longest word ${longest}`)
  const word = (raw: string): string => /<span class="code">(.*?)<\/span>/.exec(render({ ...benign('refused'), reasonCode: raw }).body)?.[1] ?? '(no code)'
  check("the provider's error word is shown as sent when it is one short word, and as the word error when it is not", word('access_denied') === 'access_denied' && word('<b>x</b>') === 'error' && word('two words') === 'error' && word('w'.repeat(65)) === 'error', `${word('access_denied')} / ${word('<b>x</b>')} / ${word('two words')}`)
  const command = render({ ...benign('refused'), nextStep: { beforeCommand: 'run', command: '<script>alert(1)</script>' as never, afterCommand: 'now' } }).body
  check('a next step can name /logins or /mcp and no other command', !command.includes('<code>') && markupOf(command) === markupOf(render({ ...benign('refused'), nextStep: { beforeCommand: 'run' } }).body))

  section('§4 the head of the Mercury that started the sign-in')
  const octopus = { band: '#B07BE0', bandDeep: '#6E4BA0' }
  const crab = { band: '#DD4444', bandDeep: '#7B3232' }
  const seen = (body: string, prefers: 'light' | 'dark'): string => {
    const vars = rootVars(body, prefers)
    return [vars['--bg'], vars['--h-main'], vars['--h-shade'], vars['--terra'], vars['--claw'], vars['color-scheme']].join(' ')
  }
  for (const [state, , input] of SAMPLES) {
    const want = readFileSync(join(import.meta.dir, 'fixtures', 'sign-in-page', `${state}.html`), 'utf8')
    const own = render({ ...input, look: octopus }).body
    const faults = [...pageFaults(own), ...ownerRuleFaults(own)]
    check(`${state}: a Mercury whose head has a violet band gets that band and the ivory head on the dark ground, whatever the browser prefers`, seen(own, 'light') === '#0D181B #EDE8DD #A89880 #B07BE0 #6E4BA0 dark' && seen(own, 'dark') === seen(own, 'light') && own.includes('<meta name="color-scheme" content="dark">'), `${seen(own, 'light')} | ${seen(own, 'dark')}`)
    check(`${state}: everything else on the page is the owner's page, and it keeps the owner's rules`, outsideLook(own) === outsideLook(want) && faults.length === 0, faults.join('; '))
  }
  const plain = render(SAMPLES[0]![2]).body
  const defaulted = render({ ...SAMPLES[0]![2], look: crab }).body
  check("a Mercury with the default head gets the default band on the dark ground; with nothing known the page is the owner's page and the browser chooses", seen(defaulted, 'light') === '#0D181B #EDE8DD #A89880 #DD4444 #7B3232 dark' && seen(plain, 'light') === '#FFFFFF #142327 #5B6E73 #C53030 #7B2A2A light' && seen(plain, 'dark') === '#0D181B #EDE8DD #A89880 #DD4444 #7B3232 dark', `${seen(defaulted, 'light')} | ${seen(plain, 'light')} | ${seen(plain, 'dark')}`)
  const hostileLook = render({ ...SAMPLES[0]![2], look: { band: '#B07BE0;}</style><script>alert(1)</script>', bandDeep: 'url(https://evil.example/x.png)' } }).body
  const short = render({ ...SAMPLES[0]![2], look: { band: '#B7E', bandDeep: 'violet' } }).body
  check('a band value that is not #rrggbb never reaches the page: the band falls back to the default and the markup is unchanged', seen(hostileLook, 'light') === '#0D181B #EDE8DD #A89880 #DD4444 #7B3232 dark' && seen(short, 'light') === seen(hostileLook, 'light') && outsideLook(hostileLook) === outsideLook(plain) && markupOf(hostileLook) === markupOf(defaulted) && !hostileLook.includes('<script') && !hostileLook.includes('evil.example') && pageFaults(hostileLook).length === 0, `${seen(hostileLook, 'light')} | ${seen(short, 'light')} | ${pageFaults(hostileLook).join('; ')}`)
}

console.log(`\n ${checks} checks, ${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
