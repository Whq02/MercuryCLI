#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeFixtureDns, type FixtureDnsTable } from '../lib/fixtureDns.ts'
import { mintLoopbackCertificate } from '../lib/loopbackCertificate.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall, type ToolVerdict } from '../lib/toolVerdicts.ts'

const FIX = 'a WebFetch rule names the host that will be asked, and the person\'s deny and ask rules are read before the preapproved documentation hosts: webFetchRuleMatches in src/permissions/rules/webFetchRuleMatches.ts and webFetchChecks.checkPermissions in src/tools/web-fetch/call.ts'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'fetch-rule-hosts-')))
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${FIX}`}`)
}

const local = [{ address: '127.0.0.1', family: 4 }]
const named = ['docs.python.org', 'docs.djangoproject.com', 'example.com', 'example.com.', 'example.org', 'example.org.', 'xn--bcher-kva.de', 'xn--mller-kva.de', 'example.edu', 'example.edu.evil.test', 'xn--exmple-cua.edu']
const resolver = writeFixtureDns(Object.fromEntries(named.map(host => [host, local])) satisfies FixtureDnsTable, scratch)
const loopback = mintLoopbackCertificate(scratch)
const standIn = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  tls: { cert: readFileSync(loopback.certPath, 'utf8'), key: readFileSync(loopback.keyPath, 'utf8') },
  fetch: () => new Response('stand-in page', { headers: { 'content-type': 'text/plain' } }),
})
const at = (host: string, path = '/'): string => `https://${host}:${standIn.port}${path}`
const config = join(scratch, 'config')
mkdirSync(config, { recursive: true })
const DENIED = ['domain:docs.python.org', 'domain:Example.COM', 'domain:example.org.', 'domain:bücher.de', 'domain:xn--mller-kva.de', 'domain:127.0.0.1']
const ASKED = 'domain:docs.djangoproject.com'
const ALLOWED = 'domain:example.edu'
writeFileSync(join(config, 'settings.json'), JSON.stringify({ guardrails: { deny: DENIED.map(rule => `WebFetch(${rule})`), ask: [`WebFetch(${ASKED})`], allow: [`WebFetch(${ALLOWED})`] } }))

const fetching = (url: string): ToolCall => ({ name: 'WebFetch', input: { url, prompt: 'Return the page.' } })
const refusedBy = (verdict: ToolVerdict, rule: string): boolean => verdict.asked === null && verdict.refused && verdict.said.includes(`WebFetch(${rule})`)
const refusals: Array<{ label: string; url: string; rule: string }> = [
  { label: 'a preapproved documentation host the person denies', url: at('docs.python.org', '/3/'), rule: 'domain:docs.python.org' },
  { label: 'the host in small letters against a rule written in capitals', url: at('example.com'), rule: 'domain:Example.COM' },
  { label: 'the host with a trailing dot', url: at('example.com.'), rule: 'domain:Example.COM' },
  { label: 'the host with an ideographic full stop for its trailing dot', url: at('example.com\u3002'), rule: 'domain:Example.COM' },
  { label: 'the host without the trailing dot the rule was written with', url: at('example.org'), rule: 'domain:example.org.' },
  { label: 'the punycode host against a rule written in Unicode', url: at('xn--bcher-kva.de'), rule: 'domain:bücher.de' },
  { label: 'the Unicode host against a rule written in punycode', url: at('müller.de'), rule: 'domain:xn--mller-kva.de' },
  { label: 'the address written as one decimal number', url: `http://2130706433:${standIn.port}/`, rule: 'domain:127.0.0.1' },
  { label: 'the address written as IPv4 inside IPv6', url: `http://[::ffff:127.0.0.1]:${standIn.port}/`, rule: 'domain:127.0.0.1' },
]
const unwidened = [
  { label: 'a longer host that begins with the allowed name', url: at('example.edu.evil.test') },
  { label: 'a look-alike host in punycode', url: at('xn--exmple-cua.edu') },
]

try {
  const [verdicts] = await toolVerdicts(
    [{ mode: 'default', calls: [...refusals.map(row => fetching(row.url)), fetching(at('docs.djangoproject.com', '/en/')), ...unwidened.map(row => fetching(row.url)), fetching(at('example.edu'))] }],
    { env: { MERCURY_CONFIG_DIR: config, NODE_OPTIONS: `--import=${pathToFileURL(resolver).href}`, NODE_EXTRA_CA_CERTS: loopback.certPath } },
  )
  for (const [index, row] of refusals.entries()) {
    const verdict = verdicts![index]!
    check(`${row.label} (${row.url}) is refused by WebFetch(${row.rule}) without an ask`, refusedBy(verdict, row.rule), JSON.stringify(verdict).slice(0, 300))
  }
  const asked = verdicts![refusals.length]!
  check(`a preapproved documentation host the person asks about is asked, and the card names WebFetch(${ASKED})`, asked.asked !== null && asked.askedRule === `WebFetch(${ASKED})`, JSON.stringify(asked).slice(0, 300))
  for (const [index, row] of unwidened.entries()) {
    const verdict = verdicts![refusals.length + 1 + index]!
    check(`WebFetch(${ALLOWED}) does not admit ${row.label} (${row.url}): it is asked`, verdict.asked !== null, JSON.stringify(verdict).slice(0, 300))
  }
  const allowed = verdicts!.at(-1)!
  check(`WebFetch(${ALLOWED}) admits its own host without an ask`, allowed.asked === null && !allowed.said.includes('denied by the rule'), JSON.stringify(allowed).slice(0, 300))
} finally {
  standIn.stop(true)
  removeScratch(scratch)
}
console.log(`fetch rule hosts: ${failures} failed`)
process.exit(failures ? 1 : 0)
