#!/usr/bin/env bun

import { spawn, spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createFrameReader, createFrameWriter, type JsonRpcMessage } from '../../src/integrations/lsp/sidecarFraming.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { resolveExecutionProfile } from '../lib/executionProfile.ts'
import { readDistCliChunks } from '../lib/copyDistChunks.ts'

const ROOT = join(import.meta.dir, '..', '..')
const ESC = String.fromCharCode(27)

let failures = 0
function check(label: string, ok: boolean, detail = '', fixHint = ''): void {
  if (!ok) failures++
  const failText = [detail, fixHint].filter(Boolean).join(' — ')
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && failText ? ` — ${failText}` : ''}`)
}

const stage = mkdtempSync(join(tmpdir(), 'vista artifact '))
process.once('exit', () => removeScratch(stage))
cpSync(join(ROOT, 'dist'), join(stage, 'dist'), { recursive: true })
const bundle = join(stage, 'dist', 'mercury.mjs')

{
  const r = spawnSync('node', [bundle, '--version'], { encoding: 'utf8', timeout: 60_000 })
  check('isolated: --version answers', r.status === 0 && r.stdout.includes('Mercury'), r.stderr.slice(0, 120), 'the copy of dist/mercury.mjs in the staged folder must start and print its version on its own; rebuild with bun run build.ts and read the stderr shown here')
}

{
  const png = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63fcffff3f0300050201f92457350000000049454e44ae426082',
    'hex',
  )
  const fixture = join(stage, 'pixel.png')
  writeFileSync(fixture, png)
  const r = spawnSync('node', [bundle, 'image', fixture, '--protocol', 'iterm'], {
    encoding: 'utf8',
    timeout: 60_000,
  })
  check('isolated: image/iterm renders WITHOUT sharp', r.status === 0 && r.stdout.startsWith(`${ESC}]1337;File=`), r.stderr.slice(0, 160), 'the image verb of the built bundle (node dist/mercury.mjs image <png> --protocol iterm) must print the iTerm file escape from the pure-JavaScript road when sharp is absent; read the stderr shown here')
}

{
  const child = spawn('node', [bundle, '--lsp-web-sidecar'], { stdio: ['pipe', 'pipe', 'pipe'] })
  const uri = pathToFileURL(join(stage, 'a.css')).href
  const send = createFrameWriter(child.stdin)
  let initialized: JsonRpcMessage | undefined
  let diagnostic: JsonRpcMessage | undefined
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += String(chunk) })
  const reason = await new Promise<string>(done => {
    const timer = setTimeout(() => finish('no answer in ten seconds'), 10_000)
    function finish(detail: string): void {
      clearTimeout(timer)
      done(detail)
    }
    child.once('error', err => finish(err.message))
    child.once('close', code => finish(`sidecar closed with ${code}`))
    child.stdout.on('data', createFrameReader(message => {
      if (message.id === 1) {
        initialized = message
        if (message.error) return finish(message.error.message)
        send({ jsonrpc: '2.0', method: 'initialized', params: {} })
        send({ jsonrpc: '2.0', method: 'textDocument/didOpen', params: { textDocument: { uri, version: 1, text: 'body { colr: red; }\n' } } })
        send({ jsonrpc: '2.0', id: 2, method: 'textDocument/diagnostic', params: { textDocument: { uri } } })
      } else if (message.id === 2) {
        diagnostic = message
        finish(message.error?.message ?? '')
      }
    }, err => finish(err.message)))
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
  })
  child.kill()
  const server = initialized?.result as { serverInfo?: { name?: string } } | undefined
  const reply = diagnostic?.result as { items?: unknown[] } | undefined
  const detail = (message?: JsonRpcMessage): string => `${reason} ${stderr} ${JSON.stringify(message)}`.trim().slice(0, 400)
  check('isolated: web sidecar initializes', server?.serverInfo?.name === 'mercury-web', detail(initialized), 'node dist/mercury.mjs --lsp-web-sidecar must answer the initialize request with serverInfo naming mercury-web within ten seconds when run from the staged copy of dist')
  check('isolated: css diagnostic answers', Array.isArray(reply?.items) && JSON.stringify(reply.items).includes('colr'), detail(diagnostic), 'the web sidecar (--lsp-web-sidecar of the built bundle) must answer textDocument/diagnostic for the css fixture with items that name the unknown property colr')
}

{
  const vendor = JSON.parse(readFileSync(join(stage, 'dist', 'vendor', 'treesitter', 'vendor.json'), 'utf8')) as {
    grammars: string[]
  }
  check('isolated: 57 grammar wasms shipped', vendor.grammars.length === 57, String(vendor.grammars.length), 'dist/vendor/treesitter/vendor.json, written by build.ts, must list exactly 57 grammar wasms; run bun run setup then bun run build.ts, or update the count here if the pack was changed on purpose')
  const probe = `
    const path = require('path');
    const fs = require('fs');
    const zlib = require('zlib');
    const dir = ${JSON.stringify(join(stage, 'dist', 'vendor', 'treesitter'))};
    const ts = require(path.join(dir, 'tree-sitter.js'));
    const mod = ts.Parser ? ts : (ts.default ?? ts);
    mod.Parser.init({ locateFile: f => path.join(dir, f) }).then(async () => {
      const file = path.join(dir, 'tree-sitter-toml.wasm');
      const lang = await mod.Language.load(fs.existsSync(file) ? file : zlib.zstdDecompressSync(fs.readFileSync(file + '.zst')));
      const p = new mod.Parser(); p.setLanguage(lang);
      const tree = p.parse('[a]\\nb = "c"\\n');
      console.log('PARSED', tree.rootNode.type, tree.rootNode.hasError);
    }).catch(e => { console.error('ENGINE FAIL', e.message); process.exit(1) });
  `
  const r = spawnSync('node', ['-e', probe], { encoding: 'utf8', timeout: 60_000 })
  check('isolated: the S2 pack grammar PARSES under stock node', r.status === 0 && r.stdout.includes('PARSED') && r.stdout.includes('false'), (r.stderr || r.stdout).slice(0, 160), 'the vendored engine and tree-sitter-toml.wasm (or tree-sitter-toml.wasm.zst) in dist/vendor/treesitter must load and parse under stock node with no parse error; rebuild the vendored grammar pack with bun run setup')
}

{
  const chunks = ['mercury.mjs', ...readDistCliChunks(dirname(bundle))]
  const hasDriver = chunks.some(file => readFileSync(join(dirname(bundle), file)).includes('puppeteer-core'))
  check('isolated: the puppeteer driver is IN the bundle', hasDriver, '', 'build.ts must bundle the puppeteer-core driver into dist/mercury.mjs')
  const manifest = JSON.parse(readFileSync(join(stage, 'dist', 'manifest.json'), 'utf8')) as Record<string, unknown>
  check('manifest: selfContained', manifest.selfContained === true, '', 'build.ts must write selfContained true into dist/manifest.json')
  const hosted = resolveExecutionProfile(ROOT).kind === 'hosted-gate'
  const desktop = manifest.desktopDriver as { vendored?: boolean } | undefined
  const embedder = manifest.semanticEmbedder as { vendored?: boolean } | undefined
  const runtime = manifest.nodeRuntime as { vendored?: boolean } | undefined
  const shell = manifest.shellEngine as { vendored?: boolean } | undefined
  const allowedAbsences = new Set<unknown>([
    'voice-input',
    'on-device-transcriber',
    ...(desktop?.vendored === false ? ['desktop-driver'] : []),
    ...(embedder?.vendored === false ? ['semantic-embedder'] : []),
    ...(runtime?.vendored === false || hosted ? ['runtime'] : []),
    ...(shell?.vendored === false ? ['shell-engine'] : []),
  ])
  const degraded = Array.isArray(manifest.degraded) ? (manifest.degraded as unknown[]) : null
  check(
    hosted
      ? 'manifest: degraded[] EMPTY (or only the built packs the build says it lacks and, under the hosted profile, the runtime pack — the allowed absences)'
      : 'manifest: degraded[] EMPTY (or only the built packs the build says it lacks — the voice capture, on-device transcriber, desktop driver and semantic embedder packs, the allowed absences)',
    degraded !== null && degraded.every(d => allowedAbsences.has(d)) && new Set(degraded).size === degraded.length,
    JSON.stringify(manifest.degraded),
    'dist/manifest.json lists a degraded pack the build does not allow here; run bun run setup to fetch the missing pack, then bun run build.ts',
  )
  const ip = manifest.imageProcessing as { vendored?: boolean; degradesTo?: string; remedy?: string } | undefined
  check(
    'manifest: imageProcessing honesty recorded',
    !!ip && typeof ip.vendored === 'boolean' && (ip.vendored ? /pure-JavaScript image road/.test(ip.degradesTo ?? '') : /pure-JavaScript image road/.test(ip.remedy ?? '')),
    JSON.stringify(ip ?? null),
    'build.ts must record imageProcessing in dist/manifest.json with a boolean vendored and the pure-JavaScript image road named in degradesTo or remedy',
  )
  const tsit = manifest.treeSitter as { grammarPack?: { vendored?: boolean } } | undefined
  check('manifest: grammarPack vendored', tsit?.grammarPack?.vendored === true, '', 'build.ts must record treeSitter.grammarPack.vendored true in dist/manifest.json; run bun run setup so the grammar pack is vendored, then rebuild')
}

if (failures > 0) {
  console.error(`\nvista artifact: ${failures} FAILURES`)
  process.exit(1)
}
console.log('\nvista artifact: green')
