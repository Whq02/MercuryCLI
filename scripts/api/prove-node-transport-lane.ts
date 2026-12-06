#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const repo = resolve(import.meta.dir, '..', '..')
const outDir = join(repo, 'node_modules', '.cache', 'mercury-node-transport-lane')
mkdirSync(outDir, { recursive: true })

const entry = join(outDir, 'entry.ts')
writeFileSync(
  entry,
  [
    `export * from ${JSON.stringify(join(repo, 'src/platform/network/proxy.ts'))}`,
    `export { getMTLSAgent, clearMTLSCache } from ${JSON.stringify(join(repo, 'src/platform/network/mtls.ts'))}`,
    `export { localFetchOptions } from ${JSON.stringify(join(repo, 'src/models/roads/local/localFetch.ts'))}`,
    `export { deepestErrorDetail, isStaleSocketCode, transportCutOf } from ${JSON.stringify(join(repo, 'src/engine/request-parts/transportEvidence.ts'))}`,
    '',
  ].join('\n'),
)

const build = await Bun.build({
  entrypoints: [entry],
  target: 'node',
  format: 'esm',
  outdir: outDir,
  naming: 'proxy.node.mjs',
  external: ['undici', 'axios', 'https-proxy-agent'],
  plugins: [
    {
      name: 'jsonc-parser-esm-as-dist',
      setup(b) {
        b.onResolve({ filter: /^jsonc-parser$/ }, () => ({ path: join(repo, 'node_modules', 'jsonc-parser', 'lib', 'esm', 'main.js') }))
      },
    },
  ],
})
if (!build.success) {
  console.error('❌ NODE TRANSPORT LANE — bundle failed — the bundle is built from src/platform/network/proxy.ts and src/platform/network/mtls.ts; fix the import or syntax error in the log below, or the external and resolver lists in the Bun.build options of this script if a new dependency needs marking external')
  for (const log of build.logs) console.error(String(log))
  process.exit(1)
}
const bundle = build.outputs[0]?.path
if (!bundle) {
  console.error('❌ NODE TRANSPORT LANE — no bundle output — Bun.build in this script returned no file; check outdir and naming in its options')
  process.exit(1)
}

const pinned = readFileSync(join(repo, '.node-version'), 'utf8').trim()
const nodeBin = process.env.MERCURY_NODE_BIN ?? 'node'
const version = spawnSync(nodeBin, ['--version'], { encoding: 'utf8' })
console.log(`node lane: ${nodeBin} ${version.stdout?.trim() ?? '(unknown)'} (pinned ${pinned}) · bundle ${bundle}`)

const result = spawnSync(nodeBin, [join(repo, 'scripts/api/node-transport-lane.mjs'), bundle], {
  cwd: repo,
  stdio: 'inherit',
  env: { ...process.env },
})
if (result.status !== 0) console.error(`❌ NODE TRANSPORT LANE — scripts/api/node-transport-lane.mjs exited ${result.status ?? 'without a status'} on ${nodeBin}; read its failed checks above, they exercise src/platform/network/proxy.ts and src/platform/network/mtls.ts under real Node`)

const tlsDir = mkdtempSync(join(tmpdir(), 'http2-lane-'))
const minted = spawnSync(
  'openssl',
  ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', join(tlsDir, 'key.pem'), '-out', join(tlsDir, 'cert.pem'), '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'],
  { encoding: 'utf8' },
)
if (minted.status !== 0 || !existsSync(join(tlsDir, 'cert.pem'))) {
  console.error(`❌ HTTP2 LANE — openssl minted no certificate: ${(minted.error?.message ?? minted.stderr ?? '').trim().slice(0, 200)}`)
  process.exit(1)
}
console.log(`http2 lane: ${nodeBin} · the same bundle`)
const http2Result = spawnSync(nodeBin, [join(repo, 'scripts/api/http2-lane.mjs'), bundle, tlsDir], {
  cwd: repo,
  stdio: 'inherit',
  env: { ...process.env },
})
rmSync(tlsDir, { recursive: true, force: true })
if (http2Result.status !== 0) console.error('❌ HTTP2 LANE — scripts/api/http2-lane.mjs exited non-zero: read its failing lines above; the code it exercises is bundled from src/platform/network/proxy.ts and src/engine/request-parts/transportEvidence.ts, and the node binary printed on the first line must be the pinned version')

console.log(`transport storm lane: ${nodeBin} · the same bundle`)
const stormResult = spawnSync(nodeBin, [join(repo, 'scripts/api/transport-storm-lane.mjs'), bundle], {
  cwd: repo,
  stdio: 'inherit',
  env: { ...process.env },
})
if (stormResult.status !== 0) console.error(`❌ TRANSPORT STORM — scripts/api/transport-storm-lane.mjs exited ${stormResult.status ?? 'without a status'}; read its failed checks above, they exercise src/platform/network/proxy.ts and src/engine/request-parts/transportEvidence.ts under real Node`)
process.exit([result, http2Result, stormResult].every(lane => lane.status === 0) ? 0 : 1)
