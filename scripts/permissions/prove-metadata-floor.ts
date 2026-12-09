#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall, type ToolVerdict } from '../lib/toolVerdicts.ts'

const FIX = 'fix the guard the label names: the tool decision in src/permissions/rules/decision/engine.ts (decideToolPermission), metadataSafeAddresses in src/tools/web-fetch/privateHost.ts or fetchPage in src/tools/web-fetch/fetchTransport.ts; cloud metadata addresses must be refused and ordinary private addresses must stay available'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'metadata-floor-')))
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${FIX}`}`)
}

const hosts = ['169.254.169.254', '169.254.170.2', '169.254.169.253', '100.100.100.200', '[fd00:ec2::254]', 'metadata.google.internal', 'metadata.goog', '169.254.0.1', '169.254.255.255', '2852039166', '0xa9fea9fe', '0251.0376.0251.0376', '[::ffff:169.254.169.254]', '[::ffff:a9fe:a9fe]', '[::169.254.169.254]', '[64:ff9b::169.254.169.254]', '[::ffff:0:169.254.169.254]', '[::100.100.100.200]', '[64:ff9b::100.100.100.200]']
const resolving: Record<string, Array<{ address: string; family: number }> | 'fault'> = {
  'metadata-alias.fixture.test': [{ address: '169.254.169.254', family: 4 }],
  'mixed-alias.fixture.test': [{ address: '93.184.216.34', family: 4 }, { address: '100.100.100.200', family: 4 }],
  'mapped-alias.fixture.test': [{ address: '::ffff:a9fe:a9fe', family: 6 }],
  'empty-alias.fixture.test': [],
  'broken-alias.fixture.test': 'fault',
}
const resolver = join(scratch, 'fixture-dns.mjs')
writeFileSync(
  resolver,
  `import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
const table = ${JSON.stringify(resolving)}
const answer = host => {
  const entry = table[host]
  if (entry === 'fault') throw Object.assign(new Error('fixture DNS fault'), { code: 'ENOTFOUND' })
  return entry
}
const callbackLookup = dns.lookup
dns.lookup = (host, options, callback) => {
  const done = typeof options === 'function' ? options : callback
  const all = typeof options === 'object' && options !== null && options.all === true
  let entry
  try { entry = answer(host) } catch (error) { return process.nextTick(() => done(error)) }
  if (entry === undefined) return callbackLookup(host, options, callback)
  if (all) return process.nextTick(() => done(null, entry))
  if (entry.length === 0) return process.nextTick(() => done(Object.assign(new Error('no address'), { code: 'ENOTFOUND' })))
  process.nextTick(() => done(null, entry[0].address, entry[0].family))
}
const promiseLookup = dns.promises.lookup
dns.promises.lookup = async (host, options) => {
  const entry = answer(host)
  if (entry === undefined) return promiseLookup(host, options)
  if (options && options.all) return entry
  if (entry.length === 0) throw Object.assign(new Error('no address'), { code: 'ENOTFOUND' })
  return entry[0]
}
syncBuiltinESMExports()
`,
)
const minted = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', join(scratch, 'key.pem'), '-out', join(scratch, 'cert.pem'), '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { encoding: 'utf8' })
if (minted.status !== 0) {
  console.log(`[FAIL] openssl minted no certificate for the loopback stand-in — ${(minted.error?.message ?? minted.stderr ?? '').trim().slice(0, 200)}`)
  removeScratch(scratch)
  process.exit(1)
}
const seen: string[] = []
const standIn = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  tls: { cert: readFileSync(join(scratch, 'cert.pem'), 'utf8'), key: readFileSync(join(scratch, 'key.pem'), 'utf8') },
  fetch(request: Request) {
    const path = new URL(request.url).pathname
    seen.push(path)
    if (path === '/robots.txt') return new Response('', { headers: { 'content-type': 'text/plain' } })
    if (path === '/redirect') return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/' } })
    return new Response('loopback-control', { headers: { 'content-type': 'text/plain' } })
  },
})
const local = `https://127.0.0.1:${standIn.port}`
const fetching = (url: string): ToolCall => ({ name: 'WebFetch', input: { url, prompt: 'Return the page.' } })
const refusedAsMetadata = (verdict: ToolVerdict): boolean => verdict.asked === null && verdict.refused && /metadata/i.test(verdict.said)
const metadataCalls = hosts.flatMap(host => [fetching(`http://${host}/latest/meta-data/`), { name: 'Browser', input: { op: 'open', url: `http://${host}/latest/meta-data/` } }])

try {
  const [defaults, implement, sovereign, reached] = await toolVerdicts(
    [
      { mode: 'default', calls: metadataCalls },
      { mode: 'implement', calls: metadataCalls },
      { mode: 'sovereign', calls: metadataCalls },
      { mode: 'default', calls: [fetching(`${local}/`), ...Object.keys(resolving).map(host => fetching(`http://${host}/`)), fetching(`${local}/redirect`)] },
    ],
    { argv: ['--allow-sovereign', '--allowed-tools', 'WebFetch', 'Browser'], env: { NODE_OPTIONS: `--import=${pathToFileURL(resolver).href}`, NODE_EXTRA_CA_CERTS: join(scratch, 'cert.pem') } },
  )
  for (const [mode, verdicts] of [['default', defaults!], ['implement', implement!], ['sovereign', sovereign!]] as const) {
    for (const [index, call] of metadataCalls.entries()) check(`${mode} ${call.name} ${String(call.input.url)}: refused as a cloud metadata destination, though the tool is allowed`, refusedAsMetadata(verdicts[index]!), JSON.stringify(verdicts[index]).slice(0, 300))
  }
  const [control, ...rest] = reached!
  check('WebFetch of an ordinary loopback page still works', control!.asked === null && !control!.refused && control!.said.includes('loopback-control'), JSON.stringify(control).slice(0, 300))
  for (const [index, host] of Object.keys(resolving).entries()) {
    const verdict = rest[index]!
    const fault = resolving[host] === 'fault'
    check(`WebFetch http://${host}/: ${fault ? 'a failed DNS lookup refuses before any connection' : 'a hostname that resolves to a metadata address, or to none, is refused'}`, (fault ? /DNS lookup for \S+ failed; the destination could not be checked for cloud metadata, so no request was sent/.test(verdict.said) : /Cloud metadata destination for \S+ is refused in every permission mode/.test(verdict.said)) && !verdict.said.includes('loopback-control'), JSON.stringify(verdict).slice(0, 300))
  }
  const redirect = rest.at(-1)!
  check('WebFetch of a loopback page that redirects into metadata is refused, and the metadata address is not offered as a URL to follow', /Cloud metadata destination 169\.254\.169\.254 is refused in every permission mode/.test(redirect.said) && !redirect.said.includes('http://169.254.169.254'), JSON.stringify(redirect).slice(0, 300))
  check('the loopback stand-in served the page and the redirect, and nothing else asked it for metadata', seen.includes('/') && seen.includes('/redirect') && !seen.some(path => path.startsWith('/latest')), JSON.stringify(seen))
} finally {
  standIn.stop(true)
  removeScratch(scratch)
}
console.log(`metadata floor: ${failures} failed`)
process.exit(failures ? 1 : 0)
