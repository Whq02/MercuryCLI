#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir, totalmem } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { encodeWav, readWav, VOICE_SAMPLE_RATE } from '../../src/integrations/voice/wav.ts'
import { checkWhisperModel, WHISPER_MODELS, WHISPER_MODELS_LOCK_PATH, whisperDefaultModel, whisperModelByName, whisperModelsDir } from '../../src/integrations/voice/whisperModels.ts'
import { nativeBuildCommandFor, nativePackDirFor, nativePlatform, readNativeManifest } from '../../src/platform/native/pack.ts'
import { nodePackPlatform, runtimeBinaryFor } from '../../src/platform/update-channel/vendoredRuntime.ts'
import type { CorpusPlan, CorpusReport, TakePlan, TakeRecord, TakesReport } from './bench-voice-take.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const FIXTURES = join(ROOT, 'scripts', 'voice', 'fixtures')
const TAKE_ENTRY = join(ROOT, 'scripts', 'voice', 'bench-voice-take.ts')
const MACRO_JSON = JSON.stringify({ VERSION: '1.0.0' })
const RUNTIMES = ['node', 'bun'] as const
type Runtime = (typeof RUNTIMES)[number]
const ROADS = ['batch', 'stream'] as const
type Road = (typeof ROADS)[number]

interface SpeechIndex {
  source: string
  license: string
  attribution: string
  clips: Array<{ file: string; utterance: string; reference: string }>
}

interface Options {
  model: string | null
  runs: number
  warm: number
  runtime: Runtime
  modelsDir: string
  packDir: string | null
  json: string | null
  label: string
  corpus: string | null
  road: Road
  clips: string[]
  releaseGapMs: number
}

function fail(message: string): never {
  console.error(`bench-voice: ${message}`)
  process.exit(1)
}

function parseOptions(argv: string[]): Options {
  const options: Options = { model: null, runs: 5, warm: 3, runtime: 'node', modelsDir: join(ROOT, 'vendor', 'whisper-models'), packDir: null, json: null, label: '', corpus: null, road: 'batch', clips: [], releaseGapMs: 0 }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i] as string
    const value = (): string => {
      const next = argv[++i]
      if (next === undefined) fail(`${flag} needs a value`)
      return next
    }
    if (flag === '--model') options.model = value()
    else if (flag === '--runs') options.runs = Number(value())
    else if (flag === '--warm') options.warm = Number(value())
    else if (flag === '--runtime') {
      const wanted = value()
      const runtime = RUNTIMES.find(known => known === wanted)
      if (runtime === undefined) fail(`--runtime takes ${RUNTIMES.join(' or ')}, not ${wanted}`)
      options.runtime = runtime
    } else if (flag === '--models-dir') options.modelsDir = resolve(value())
    else if (flag === '--pack-dir') options.packDir = resolve(value())
    else if (flag === '--json') options.json = resolve(value())
    else if (flag === '--label') options.label = value()
    else if (flag === '--corpus') options.corpus = resolve(value())
    else if (flag === '--road') {
      const wanted = value()
      const road = ROADS.find(known => known === wanted)
      if (road === undefined) fail(`--road takes ${ROADS.join(' or ')}, not ${wanted}`)
      options.road = road
    }
    else if (flag === '--clip') options.clips.push(value())
    else if (flag === '--release-gap') options.releaseGapMs = Number(value())
    else fail(`unknown flag ${flag} — flags: --model <row> --runs <n> --warm <n> --runtime node|bun --models-dir <dir> --pack-dir <dir> --json <file> --label <words> --corpus <dir of .wav + .txt> --road batch|stream --clip <file> --release-gap <ms of silence recorded before the key is seen released>`)
  }
  if (!Number.isInteger(options.runs) || options.runs < 1) fail('--runs takes a whole number of at least 1')
  if (!Number.isInteger(options.warm) || options.warm < 0) fail('--warm takes a whole number of at least 0')
  if (!Number.isInteger(options.releaseGapMs) || options.releaseGapMs < 0) fail('--release-gap takes a whole number of milliseconds, 0 or more')
  return options
}

const megabytes = (bytes: number): number => Math.round(bytes / 1_048_576)
const round1 = (value: number): number => Math.round(value * 10) / 10

function stat(values: number[]): { median: number; min: number; max: number } {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = ((sorted[Math.floor((sorted.length - 1) / 2)] as number) + (sorted[Math.floor(sorted.length / 2)] as number)) / 2
  return { median: round1(middle), min: sorted[0] as number, max: sorted.at(-1) as number }
}

const spread = (values: number[]): string => {
  const s = stat(values)
  return `${s.median} [${s.min}–${s.max}]`
}

async function takeCommand(runtime: Runtime, scratch: string): Promise<string[]> {
  if (runtime === 'bun') return [process.execPath, '--define', `MACRO=${MACRO_JSON}`, TAKE_ENTRY]
  const platform = nodePackPlatform(process.platform, process.arch)
  if (platform === null) fail(`no Node is vendored for ${process.platform}-${process.arch} — pass --runtime bun`)
  const node = join(ROOT, 'vendor', 'node', 'extracted', platform, runtimeBinaryFor(platform))
  if (!existsSync(node)) fail(`the vendored Node is absent at ${node} — bun run scripts/vendor/fetch-node.ts fetches it, or pass --runtime bun`)
  const outdir = join(scratch, 'bundle')
  mkdirSync(outdir, { recursive: true })
  symlinkSync(join(ROOT, 'node_modules'), join(outdir, 'node_modules'), 'junction')
  const built = await Bun.build({ entrypoints: [TAKE_ENTRY], target: 'node', format: 'esm', external: ['jsonc-parser'], outdir, naming: 'bench-voice-take.mjs', define: { MACRO: MACRO_JSON } })
  if (!built.success) fail(`the Node bundle of ${TAKE_ENTRY} did not build: ${built.logs.map(String).join('\n')}`)
  return [node, join(outdir, 'bench-voice-take.mjs')]
}

function runTake<T>(command: string[], plan: TakePlan | CorpusPlan, env: NodeJS.ProcessEnv): Promise<{ report: T; peakFootprintMb: number | null }> {
  const footprint = process.platform === 'darwin' && existsSync('/usr/bin/time')
  const argv = [...(footprint ? ['/usr/bin/time', '-l'] : []), ...command, JSON.stringify(plan)]
  return new Promise((done, refuse) => {
    const child = spawn(argv[0] as string, argv.slice(1), { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let said = ''
    child.stdout.on('data', chunk => { said += String(chunk) })
    child.stderr.on('data', chunk => { said += String(chunk) })
    child.on('error', refuse)
    child.on('close', code => {
      if (code !== 0 || !existsSync(plan.out)) {
        refuse(new Error(`the take process ended ${String(code)} without a result: ${said.trim().split('\n').slice(-6).join(' | ')}`))
        return
      }
      const peak = /(\d+)\s+peak memory footprint/.exec(said)
      done({ report: JSON.parse(readFileSync(plan.out, 'utf8')) as T, peakFootprintMb: peak ? megabytes(Number(peak[1])) : null })
    })
  })
}

function linkOrCopy(from: string, to: string): void {
  try {
    symlinkSync(from, to)
  } catch {
    copyFileSync(from, to)
  }
}

const options = parseOptions(process.argv.slice(2))
const row = options.model === null ? whisperDefaultModel() : whisperModelByName(options.model)
if (row === null) fail(`--model ${String(options.model)} names no row of ${WHISPER_MODELS_LOCK_PATH} (${WHISPER_MODELS.map(r => r.name).join(' · ')})`)
const cached = checkWhisperModel({ kind: 'catalogue', row, pinned: true }, { dir: options.modelsDir, digest: true })
if (cached.state !== 'present') fail(`${row.file} is not whole under ${options.modelsDir}: ${cached.note} — bun run scripts/vendor/fetch-whisper-models.ts --model ${row.name} fetches it, or pass --models-dir`)
const packDir = options.packDir ?? nativePackDirFor(ROOT)
const manifest = readNativeManifest(packDir)
if (manifest === null) fail(`${packDir} holds no native pack — ${nativeBuildCommandFor('whisper')} builds it, or pass --pack-dir`)
const addonFile = manifest.files.find(file => file.packs.includes('whisper'))
if (addonFile === undefined) fail(`the native pack at ${packDir} was built without the on-device transcriber — ${nativeBuildCommandFor('whisper')}`)

const scratch = mkdtempSync(join(tmpdir(), 'voice-bench-'))
const command = await takeCommand(options.runtime, scratch)
const stageHome = (): string => {
  const home = mkdtempSync(join(scratch, 'home-'))
  const dir = whisperModelsDir(home)
  mkdirSync(dir, { recursive: true })
  linkOrCopy(join(options.modelsDir, row.file), join(dir, row.file))
  return home
}
const heldClip = (wav: string): string => {
  if (options.releaseGapMs === 0) return wav
  const read = readWav(readFileSync(wav))
  if (!read.ok) fail(`${wav} is not a PCM WAV: ${read.reason}`)
  const held = join(scratch, `held-${basename(wav)}`)
  writeFileSync(held, encodeWav(Buffer.concat([read.pcm, Buffer.alloc(Math.round((options.releaseGapMs / 1000) * VOICE_SAMPLE_RATE) * 2)])))
  return held
}
let results = 0
const resultFile = (): string => join(scratch, `result-${++results}.json`)
const takeEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, MERCURY_CONFIG_DIR: stageHome(), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_WHISPER_MODEL: row.name, MERCURY_NATIVE_PACK_DIR: packDir, ...extra }
  for (const key of ['MERCURY_HOME', 'MERCURY_VOICE_DEBUG_WAV_DIR', 'MERCURY_VOICE_BOUND_MS', 'NODE_ENV']) delete env[key]
  return env
}
const git = (...args: string[]): string => spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).stdout.trim()
const host = { platform: nativePlatform(), cpu: cpus()[0]?.model ?? 'unknown', cores: cpus().length, memoryGb: Math.round(totalmem() / 1_073_741_824) }
const provenance = {
  label: options.label, head: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain') !== '', host,
  model: { name: row.name, file: row.file, bytes: row.bytes, sha256: row.sha256 },
  addon: { file: addonFile.file, sha256: addonFile.sha256, pack: manifest.packs.whisper ?? null, dir: packDir },
}
const writeJson = (body: Record<string, unknown>): void => {
  if (options.json === null) return
  mkdirSync(dirname(options.json), { recursive: true })
  writeFileSync(options.json, `${JSON.stringify({ ...provenance, ...body }, null, 2)}\n`)
  console.log(`raw: ${options.json}`)
}

try {
  if (options.corpus !== null) {
    const { report, peakFootprintMb } = await runTake<CorpusReport>(command, { mode: 'corpus', out: resultFile(), dir: options.corpus, road: options.road }, takeEnv({}))
    const errors = report.rows.reduce((sum, r) => sum + r.errors, 0)
    const total = report.rows.reduce((sum, r) => sum + r.words, 0)
    const audioMs = report.rows.reduce((sum, r) => sum + r.audioMs, 0)
    const wallMs = Math.round(report.rows.reduce((sum, r) => sum + r.wallMs, 0))
    const streamed = report.rows.filter(r => r.wholeTakeText !== null)
    const unlikeSameSamples = streamed.filter(r => r.sameSamplesText === null || r.sameSamplesText !== r.text).map(r => r.file)
    const unlikeWholeTake = streamed.filter(r => r.wholeTakeText !== r.text).map(r => r.file)
    const summary = { road: options.road, clips: report.rows.length, audioSeconds: round1(audioMs / 1000), words: total, errors, werPercent: round1((errors / total) * 100), wallMs, timesRealTime: round1(audioMs / wallMs), loadMs: report.loadMs, maxRssMb: report.maxRssMb, peakFootprintMb, startedAt: report.startedAt, loadAverage: report.loadAverage,
      ...(options.road === 'stream' ? { unlikeSameSamples, unlikeWholeTake } : {}) }
    console.log(`voice corpus — ${host.platform} · ${host.cpu} · ${host.cores} cores · ${host.memoryGb} GB · ${report.runtime} · whisper.cpp ${report.engine} · ${row.name} · ${options.road} road${options.label ? ` · ${options.label}` : ''}`)
    console.log(`${summary.clips} clips · ${summary.audioSeconds} s of speech · WER ${summary.werPercent} % (${errors} of ${total} words) · ${wallMs} ms from the first clip handed over to the last text, ${summary.timesRealTime}× real time · load ${report.loadMs} ms · max RSS ${report.maxRssMb} MB${peakFootprintMb === null ? '' : ` · peak footprint ${peakFootprintMb} MB`} · load average ${report.loadAverage} at ${report.startedAt}`)
    if (options.road === 'stream') console.log(`streamed text against one decode of the same samples: ${unlikeSameSamples.length} of ${streamed.length} differ${unlikeSameSamples.length === 0 ? '' : ` (${unlikeSameSamples.join(' · ')})`} · against one decode of the whole take: ${unlikeWholeTake.length} of ${streamed.length} differ${unlikeWholeTake.length === 0 ? '' : ` (${unlikeWholeTake.join(' · ')})`}`)
    writeJson({ corpus: options.corpus, summary, rows: report.rows })
  } else {
    const index = JSON.parse(readFileSync(join(FIXTURES, 'speech.json'), 'utf8')) as SpeechIndex
    const clips = options.clips.length === 0 ? index.clips : index.clips.filter(clip => options.clips.includes(clip.file))
    if (clips.length === 0) fail(`--clip names none of ${index.clips.map(clip => clip.file).join(' · ')}`)
    const runs: Array<{ clip: string; run: number; peakFootprintMb: number | null; report: TakesReport }> = []
    for (const clip of clips) {
      const wav = heldClip(join(FIXTURES, clip.file))
      for (let run = 1; run <= options.runs; run++) {
        const got = await runTake<TakesReport>(command, { mode: 'takes', out: resultFile(), clip: wav, reference: clip.reference, warm: options.warm }, takeEnv({ MERCURY_VOICE_BACKEND: 'fixture', MERCURY_VOICE_FIXTURE_WAV: wav }))
        runs.push({ clip: clip.file, run, ...got })
        const cold = got.report.takes[0] as TakeRecord
        console.error(`  ${clip.file} run ${run}/${options.runs}: cold stall ${cold.stallMs} ms (${cold.stallPhase}), loadModel ${cold.loadModel.wallMs} ms, release→text ${cold.releaseToTextMs} ms`)
      }
    }
    const first = runs[0]?.report
    console.log(`voice bench — ${host.platform} · ${host.cpu} · ${host.cores} cores · ${host.memoryGb} GB · ${first?.runtime ?? ''} · whisper.cpp ${first?.engine ?? ''} · ${row.name} · ${options.runs} cold + ${options.runs * options.warm} warm takes per clip · the key seen released ${options.releaseGapMs} ms after the last sample${options.label ? ` · ${options.label}` : ''}`)
    console.log('every cell: median [min–max]; ms unless named')
    const summary: Record<string, unknown>[] = []
    for (const clip of clips) {
      const mine = runs.filter(run => run.clip === clip.file)
      for (const kind of ['cold', 'warm'] as const) {
        const takes = mine.flatMap(run => run.report.takes.filter(take => take.kind === kind))
        if (takes.length === 0) continue
        const streamed = takes.some(t => t.phrasesBeforeRelease !== null)
        summary.push({
          clip: clip.file, take: kind, n: takes.length, audioMs: takes[0]?.audioMs,
          loadAverage: stat(takes.map(t => t.loadAverage)),
          stallMs: stat(takes.map(t => t.stallMs)),
          stallPhases: [...new Set(takes.map(t => t.stallPhase))].join('+'),
          loopDelayMaxMs: stat(takes.map(t => t.loopDelayMaxMs)),
          loadModelMs: stat(takes.map(t => t.loadModel.wallMs)),
          loadModelOnJsThreadMs: stat(takes.map(t => t.loadModel.syncMs)),
          decodeMs: stat(takes.map(t => t.decodeMs)),
          releaseToTextMs: stat(takes.map(t => t.releaseToTextMs)),
          phrasesBeforeRelease: streamed ? stat(takes.map(t => t.phrasesBeforeRelease ?? 0)) : null,
          tailReadyTakes: streamed ? takes.filter(t => t.tailReady === true).length : null,
          werPercent: stat(takes.map(t => t.wer)),
        })
        console.log(`${clip.file.padEnd(14)} ${kind}  n=${String(takes.length).padEnd(3)} longest loop block ${spread(takes.map(t => t.stallMs))} (while ${[...new Set(takes.map(t => t.stallPhase))].join('+')}) · loadModel ${spread(takes.map(t => t.loadModel.wallMs))}, on the JS thread ${spread(takes.map(t => t.loadModel.syncMs))} · decode ${spread(takes.map(t => t.decodeMs))} · release→text ${spread(takes.map(t => t.releaseToTextMs))}${streamed ? ` · text ready at release in ${takes.filter(t => t.tailReady === true).length} of ${takes.length}` : ''} · WER ${spread(takes.map(t => t.wer))} %`)
      }
      const footprints = mine.map(run => run.peakFootprintMb).filter((mb): mb is number => mb !== null)
      summary.push({ clip: clip.file, rssFloorMb: stat(mine.map(run => run.report.rssFloorMb)), maxRssMb: stat(mine.map(run => run.report.maxRssMb)), peakFootprintMb: footprints.length === 0 ? null : stat(footprints) })
      console.log(`${clip.file.padEnd(14)} memory      RSS before the first take ${spread(mine.map(run => run.report.rssFloorMb))} MB · max RSS ${spread(mine.map(run => run.report.maxRssMb))} MB${footprints.length === 0 ? '' : ` · peak footprint ${spread(footprints)} MB`}`)
    }
    writeJson({ speech: { source: index.source, license: index.license }, runsPerClip: options.runs, warmTakesPerRun: options.warm, releaseGapMs: options.releaseGapMs, summary, runs })
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
