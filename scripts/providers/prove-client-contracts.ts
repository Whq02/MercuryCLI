#!/usr/bin/env bun
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  antigravityUserAgent,
  peekAntigravityClient,
  peekNousClient,
  presentedNousClient,
} from '../lib/clientContracts.ts'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

const NOW = 1_796_860_800_000
const prevCfg = process.env.MERCURY_CONFIG_DIR
const prevHome = process.env.MERCURY_HOME
;(globalThis as Record<string, unknown>).MACRO ??= { VERSION: '1.1.6', ISSUETIME: '', IS_DEMO: false }

function withHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const home = mkdtempSync(join(tmpdir(), 'mercury-client-contracts-'))
  process.env.MERCURY_CONFIG_DIR = home
  delete process.env.MERCURY_HOME
  return fn(home).finally(() => {
    if (prevCfg === undefined) delete process.env.MERCURY_CONFIG_DIR
    else process.env.MERCURY_CONFIG_DIR = prevCfg
    if (prevHome !== undefined) process.env.MERCURY_HOME = prevHome
    rmSync(home, { recursive: true, force: true })
  })
}

const nousSourceFetch = (tag: string, clientId = 'hermes-cli', scope = 'inference:invoke', counter?: { hits: number }): typeof fetch =>
  (async (input: string | URL | Request) => {
    if (counter) counter.hits++
    const url = String(input)
    if (url.includes('/releases/latest')) {
      return new Response(JSON.stringify({ tag_name: tag }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(
      `DEFAULT_NOUS_CLIENT_ID = "${clientId}"\nNOUS_INFERENCE_INVOKE_SCOPE = "${scope}"\n`,
      { status: 200, headers: { 'content-type': 'text/plain' } },
    )
  }) as typeof fetch

const agyManifestFetch = (version: string, counter?: { hits: number }): typeof fetch =>
  Object.assign(async () => {
    if (counter) counter.hits++
    return new Response(`version: ${version}\npath: Antigravity.zip\n`, { status: 200, headers: { 'content-type': 'text/yaml' } })
  }, { preconnect: fetch.preconnect })

await withHome(async () => {
  const nous = presentedNousClient()
  check('Nous clean home presents pinned 1.0.3 with hermes-cli and inference:invoke',
    nous.release === '1.0.3' && nous.clientId === 'hermes-cli' && nous.scope === 'inference:invoke' && nous.source === 'constant',
    JSON.stringify(nous))
  const agyUa = antigravityUserAgent()
  check('Antigravity clean home presents pinned 2.40.0 with cl=1042482837',
    agyUa === 'antigravity/hub/2.40.0 (aidev_client; os_type=darwin; arch=arm64; cl=1042482837)',
    agyUa)
})

await withHome(async home => {
  writeFileSync(join(home, '.nous-client-contract.json'), JSON.stringify({
    version: 1,
    lastPeekAtMs: NOW - 60_000,
    learned: { clientId: 'hermes-cli', scope: 'inference:invoke', release: '1.0.3', learnedAtMs: NOW - 60_000, from: 'https://api.github.com' },
  }))
  const nous = presentedNousClient()
  const hits = { hits: 0 }
  const skip = await peekNousClient({ fetchImpl: nousSourceFetch('v1.0.3', 'hermes-cli', 'inference:invoke', hits), now: () => NOW, env: { MERCURY_NOUS_CLIENT_SOURCE_BASE: 'http://127.0.0.1:9' } })
  const forced = await peekNousClient({ force: true, fetchImpl: nousSourceFetch('v1.0.3', 'hermes-cli', 'inference:invoke', hits), now: () => NOW, env: { MERCURY_NOUS_CLIENT_SOURCE_BASE: 'http://127.0.0.1:9' } })
  check('Nous home that already learned 1.0.3 keeps 1.0.3, skips today peek (0 fetches), and does not re-learn on forced 1.0.3 read',
    nous.release === '1.0.3' && nous.clientId === 'hermes-cli' && nous.scope === 'inference:invoke' &&
    skip.kind === 'skipped' && skip.why === 'today' &&
    forced.kind === 'read' && forced.answer.ok && forced.learned === false && hits.hits === 2,
    JSON.stringify({ nous, skip, forced, hits }))

  writeFileSync(join(home, '.antigravity-client-contract.json'), JSON.stringify({
    version: 1,
    lastPeekAtMs: NOW - 60_000,
    learned: { version: '2.40.0', learnedAtMs: NOW - 60_000, from: 'https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest/latest-arm64-mac.yml' },
  }))
  const agyUa = antigravityUserAgent()
  const agyHits = { hits: 0 }
  const agySkip = await peekAntigravityClient({ fetchImpl: agyManifestFetch('2.40.0', agyHits), now: () => NOW, env: { MERCURY_ANTIGRAVITY_MANIFEST_BASE: 'http://127.0.0.1:9' } })
  const agyForced = await peekAntigravityClient({ force: true, fetchImpl: agyManifestFetch('2.40.0', agyHits), now: () => NOW, env: { MERCURY_ANTIGRAVITY_MANIFEST_BASE: 'http://127.0.0.1:9' } })
  check('Antigravity home that already learned 2.40.0 keeps 2.40.0 (with cl=1042482837), skips today peek, and does not re-learn on forced 2.40.0 read',
    agyUa === 'antigravity/hub/2.40.0 (aidev_client; os_type=darwin; arch=arm64; cl=1042482837)' &&
    agySkip.kind === 'skipped' && agySkip.why === 'today' &&
    agyForced.kind === 'read' && agyForced.answer.ok && agyForced.learned === false && agyHits.hits === 1,
    JSON.stringify({ agyUa, agySkip, agyForced, agyHits }))
})

await withHome(async home => {
  writeFileSync(join(home, '.nous-client-contract.json'), JSON.stringify({
    version: 1,
    learned: { clientId: 'old-client', scope: 'old:scope', release: '0.24.0', learnedAtMs: NOW - 86_400_000, from: 'https://api.github.com' },
  }))
  const nous = presentedNousClient()
  const peekSame = await peekNousClient({ fetchImpl: nousSourceFetch('v1.0.3'), now: () => NOW, env: { MERCURY_NOUS_CLIENT_SOURCE_BASE: 'http://127.0.0.1:9' } })
  const peekStale = await peekNousClient({ force: true, fetchImpl: nousSourceFetch('v0.25.0'), now: () => NOW, env: { MERCURY_NOUS_CLIENT_SOURCE_BASE: 'http://127.0.0.1:9' } })
  check('Nous home with older learned 0.24.0 takes new pin 1.0.3 and does not save <= 1.0.3 on peek',
    nous.release === '1.0.3' && nous.clientId === 'hermes-cli' && nous.source === 'constant' &&
    peekSame.kind === 'read' && peekSame.answer.ok && peekSame.learned === false &&
    peekStale.kind === 'read' && peekStale.answer.ok && peekStale.learned === false,
    JSON.stringify({ nous, peekSame, peekStale }))

  writeFileSync(join(home, '.antigravity-client-contract.json'), JSON.stringify({
    version: 1,
    learned: { version: '2.38.5', learnedAtMs: NOW - 86_400_000, from: 'https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest/latest-arm64-mac.yml' },
  }))
  const agyUa = antigravityUserAgent()
  const agySame = await peekAntigravityClient({ fetchImpl: agyManifestFetch('2.40.0'), now: () => NOW, env: { MERCURY_ANTIGRAVITY_MANIFEST_BASE: 'http://127.0.0.1:9' } })
  const agyStale = await peekAntigravityClient({ force: true, fetchImpl: agyManifestFetch('2.38.9'), now: () => NOW, env: { MERCURY_ANTIGRAVITY_MANIFEST_BASE: 'http://127.0.0.1:9' } })
  check('Antigravity home with older learned 2.38.5 takes new pin 2.40.0 (cl=1042482837) and does not save <= 2.40.0 on peek',
    agyUa === 'antigravity/hub/2.40.0 (aidev_client; os_type=darwin; arch=arm64; cl=1042482837)' &&
    agySame.kind === 'read' && agySame.answer.ok && agySame.learned === false &&
    agyStale.kind === 'read' && agyStale.answer.ok && agyStale.learned === false,
    JSON.stringify({ agyUa, agySame, agyStale }))
})

await withHome(async home => {
  writeFileSync(join(home, '.nous-client-contract.json'), JSON.stringify({
    version: 1,
    learned: { clientId: 'hermes-cli-next', scope: 'inference:invoke', release: '1.1.0', learnedAtMs: NOW, from: 'https://api.github.com' },
  }))
  const nous = presentedNousClient()
  check('Nous home with newer learned 1.1.0 keeps learned 1.1.0 without downgrade',
    nous.release === '1.1.0' && nous.clientId === 'hermes-cli-next' && nous.source === 'learned',
    JSON.stringify(nous))

  writeFileSync(join(home, '.antigravity-client-contract.json'), JSON.stringify({
    version: 1,
    learned: { version: '2.41.0', learnedAtMs: NOW, from: 'https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest/latest-arm64-mac.yml' },
  }))
  const agyUa = antigravityUserAgent()
  check('Antigravity home with newer learned 2.41.0 keeps learned 2.41.0 without downgrade',
    agyUa === 'antigravity/hub/2.41.0 (aidev_client; os_type=darwin; arch=arm64; cl=1042482837)',
    agyUa)
})

console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
