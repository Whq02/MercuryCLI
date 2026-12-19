import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { createRequire } from 'node:module'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const [weights, clips, gold, device = 'gpu'] = process.argv.slice(2)
if (!weights || !clips) {
  process.stderr.write('node engines/whisper/compare.mjs MODEL CLIPS [REFERENCE.json] [gpu|cpu]\n')
  process.exit(1)
}
const target = ({darwin: 'macos', linux: 'linux', win32: 'windows'})[process.platform] + '-' + (process.arch === 'x64' ? 'x86-64' : process.arch)
const exe = process.platform === 'win32' ? '.exe' : ''
const scratch = mkdtempSync(join(tmpdir(), 'whisper-'))

function loadPack() {
  const vendor = join('vendor/native', target)
  const manifest = JSON.parse(readFileSync(join(vendor, '.vendor-manifest.json'), 'utf8'))
  const entry = manifest.files.find(f => f.packs.includes('whisper'))
  const archive = gunzipSync(readFileSync(join(vendor, 'addons.tgz')))
  for (let i = 0; i + 512 <= archive.length; ) {
    const field = (at, n) => archive.toString('utf8', i + at, i + at + n).split('\0')[0]
    const name = field(0, 100)
    if (!name) break
    const n = parseInt(field(124, 12), 8)
    i += 512
    if (name === entry.file) {
      const bytes = archive.subarray(i, i + n)
      if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256) throw Error('Whisper pack checksum mismatch')
      const path = join(scratch, 'whisper.node')
      writeFileSync(path, bytes)
      return createRequire(import.meta.url)(path).whisper
    }
    i += Math.ceil(n / 512) * 512
  }
  throw Error('Missing Whisper pack for ' + target)
}

const input = readdirSync(clips).filter(s => s.endsWith('.wav')).sort().map(name => {
  const wave = readFileSync(join(clips, name))
  if (wave.toString('ascii', 0, 4) !== 'RIFF' || wave.toString('ascii', 8, 12) !== 'WAVE') throw Error(name)
  let at = 12
  while (at + 8 <= wave.length) {
    const n = wave.readUInt32LE(at + 4)
    const kind = wave.toString('ascii', at, at + 4)
    if (kind === 'fmt ' && (wave.readUInt16LE(at + 8) !== 1 || wave.readUInt16LE(at + 10) !== 1 || wave.readUInt32LE(at + 12) !== 16000 || wave.readUInt16LE(at + 22) !== 16)) throw Error(name)
    if (kind === 'data') return {name, bytes: wave.subarray(at + 8, at + 8 + n)}
    at += 8 + n + n % 2
  }
  throw Error(name)
})

try {
  const quick = process.env.QUICK || resolve('.mercury', 'quick' + exe)
  const path = join(scratch, 'listen' + exe)
  const engine = resolve('mercury/integrations/voice/whisper')
  const sources = [join(import.meta.dirname, 'measure.qk'), ...readdirSync(engine).filter(f => f.endsWith('.qk')).sort().map(f => join(engine, f))]
  execFileSync(quick, [path, ...sources, 'library/graphMac.qk', 'library/computePlan.qk', 'library/computeMetal.qk', 'library/computeCL.qk', 'library/f32.qk', 'mercury/integrations/voice/wav.qk'], { stdio: 'inherit' })
  const before = performance.now()
  const output = execFileSync(path, [weights, ...input.map(f => join(clips, f.name))], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  const processMs = performance.now() - before
  const rows = output.trim().split('\n').map(row => JSON.parse(row))
  const references = gold ? new Map(JSON.parse(readFileSync(gold, 'utf8')).rows.map(row => [row.id, row.text])) : null
  const pack = loadPack()
  const began = performance.now()
  const model = await pack.loadModel(resolve(weights), device !== 'cpu')
  const loadMs = performance.now() - began
  const info = pack.modelInfo(model)
  const times = {}
  try {
    for (const [i, clip] of input.entries()) {
      const row = rows[i]
      const start = performance.now()
      const answer = await pack.transcribe(model, clip.bytes, { language: 'en' })
      row.packMs = performance.now() - start
      row.packText = answer.text
      row.reference = references ? references.get(row.id) : row.packText
      row.same = row.text === row.reference
      row.samePack = row.text === row.packText
      for (const [kernel, ns] of Object.entries(row.times)) times[kernel] = (times[kernel] || 0) + ns / 1e6
    }
  } finally {
    pack.unloadModel(model)
  }
  const sum = field => rows.reduce((n, row) => n + row[field], 0)
  const totals = { clips: input.length, exact: rows.filter(r => r.same).length, samePack: rows.filter(r => r.samePack).length, loadMs: rows[0].loadMs, packLoadMs: loadMs, decodeMs: sum('ms'), packDecodeMs: sum('packMs'), processMs, kernelMs: times }
  process.stdout.write(JSON.stringify({ target, device, info, totals, rows }, null, 2) + '\n')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
