#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { doorComputer, type DoorProfile } from '../lib/doorComputer.ts'
import { largestNoisePng, type Picture, pictureBlock, picturesAsked } from '../lib/doorMedia.ts'
import { chatsOf, type DoorPhone, hangUpEveryPhone } from '../lib/doorPhone.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const WAIT_MS = 60_000
const SETTLE_MS = 1_200
const DEVICE = 'pocket-phone'
const LARGEST_WITHOUT_BOUNDS = 690_000
const SMALL_BYTES = 100_000
const PROBE = `const fs = require('node:fs')
const v8 = require('node:v8')
const { PerformanceObserver, constants } = require('node:perf_hooks')
const path = require('node:path')
const out = path.join(process.env.MEDIA_PROBE_DIR, process.pid + '.jsonl')
const asked = path.join(process.env.MEDIA_PROBE_DIR, 'collect')
v8.setFlagsFromString('--expose-gc')
const collect = require('node:vm').runInNewContext('gc')
let collected = 0
const gc = { minor: 0, minorMs: 0, major: 0, majorMs: 0 }
new PerformanceObserver(list => {
  for (const entry of list.getEntries()) {
    const minor = entry.detail.kind === constants.NODE_PERFORMANCE_GC_MINOR
    gc[minor ? 'minor' : 'major'] += 1
    gc[minor ? 'minorMs' : 'majorMs'] += entry.duration
  }
}).observe({ entryTypes: ['gc'] })
const sample = () => {
  const round = fs.existsSync(asked) ? Number(fs.readFileSync(asked, 'utf8')) : 0
  const fresh = round > collected
  if (fresh) {
    collected = round
    collect()
  }
  const used = process.memoryUsage()
  fs.appendFileSync(out, JSON.stringify({ at: Date.now(), rss: used.rss, heap: used.heapUsed, outside: used.external, allocated: v8.getHeapStatistics().total_allocated_bytes, cpuMs: Math.round((process.cpuUsage().user + process.cpuUsage().system) / 1000), collected: fresh ? round : 0, ...gc }) + '\\n')
}
fs.writeFileSync(out, JSON.stringify({ argv: process.argv.slice(1) }) + '\\n')
setInterval(sample, 100).unref()
process.on('exit', sample)
`

type Frame = DoorPhone['frames'][number]
type Sample = { at: number; rss: number; heap: number; outside: number; allocated: number; cpuMs: number; collected: number; minor: number; minorMs: number; major: number; majorMs: number }
type Spent = { process: string; allocatedMb: number; minor: number; minorMs: number; major: number; majorMs: number; cpuMs: number; outsidePeakMb: number; rssBeforeMb: number; rssPeakMb: number; keptHeapMb: number | null; keptOutsideMb: number | null; keptRssMb: number | null }
type Round = { frameBytes: number; receiptMs: number; askedMs: number; echoedBytes: number; requestBytes: number; picturesInRequest: number }

const rounds = Number(process.argv[2] ?? '4')
const mb = (bytes: number): number => Math.round((bytes / (1 << 20)) * 10) / 10
const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'door-media-measure-')))
const probeDir = join(scratch, 'probe')
const probe = join(scratch, 'probe.cjs')
mkdirSync(probeDir)
writeFileSync(probe, PROBE)
const SPEECH_MODEL = join(import.meta.dir, '..', '..', 'vendor', 'whisper-models', 'ggml-tiny.en-q5_1.bin')
const SPEECH = join(import.meta.dir, '..', '..', 'native', 'whisper', 'tests', 'speech.wav')
const CLIPS = 10
const turns = (): ScriptedTurn[] => Array.from({ length: 400 }, (): ScriptedTurn => ({ kind: 'text', text: 'ok' }))
const probed = { MEDIA_PROBE_DIR: probeDir, NODE_OPTIONS: `--require=${JSON.stringify(probe)}` }

const probedPids = (): string[] => readdirSync(probeDir).filter(file => file.endsWith('.jsonl')).map(file => file.slice(0, -'.jsonl'.length))

function samplesOf(pid: string): { argv: string[]; samples: Sample[] } {
  const [head, ...lines] = readFileSync(join(probeDir, `${pid}.jsonl`), 'utf8').split('\n').filter(line => line !== '')
  return { argv: (JSON.parse(head ?? '{}') as { argv?: string[] }).argv ?? [], samples: lines.map(line => JSON.parse(line) as Sample) }
}

function spentBetween(from: number, to: number, round: number, named: (pid: string, argv: readonly string[]) => string | null): Spent[] {
  return probedPids().flatMap(pid => {
    const { argv, samples } = samplesOf(pid)
    const process = named(pid, argv)
    const before = samples.findLast(sample => sample.at <= from)
    const within = samples.filter(sample => sample.at > from && sample.at <= to)
    const after = within.at(-1)
    if (process === null || before === undefined || after === undefined) return []
    const kept = samples.find(sample => sample.collected === round)
    return [{ process, allocatedMb: mb(after.allocated - before.allocated), minor: after.minor - before.minor, minorMs: Math.round(after.minorMs - before.minorMs), major: after.major - before.major, majorMs: Math.round(after.majorMs - before.majorMs), cpuMs: after.cpuMs - before.cpuMs, outsidePeakMb: mb(Math.max(...within.map(sample => sample.outside))), rssBeforeMb: mb(before.rss), rssPeakMb: mb(Math.max(...within.map(sample => sample.rss))), keptHeapMb: kept === undefined ? null : mb(kept.heap), keptOutsideMb: kept === undefined ? null : mb(kept.outside), keptRssMb: kept === undefined ? null : mb(kept.rss) }]
  })
}

const told = (spent: Spent): string =>
  `  ${spent.process}: allocated ${spent.allocatedMb} MB, ${spent.minor} minor collections (${spent.minorMs} ms), ${spent.major} major (${spent.majorMs} ms), CPU ${spent.cpuMs} ms; outside the heap ${spent.outsidePeakMb} MB at most; RSS ${spent.rssBeforeMb} MB before, ${spent.rssPeakMb} MB at most; after a forced collection the heap holds ${spent.keptHeapMb} MB, ${spent.keptOutsideMb} MB outside it, RSS ${spent.keptRssMb} MB`

function sizeUnder(root: string): number {
  if (!existsSync(root)) return 0
  return readdirSync(root, { withFileTypes: true }).reduce((sum, entry) => sum + (entry.isDirectory() ? sizeUnder(join(root, entry.name)) : entry.isFile() ? statSync(join(root, entry.name)).size : 0), 0)
}

const computer = await doorComputer(join(scratch, 'computer'), DEVICE, [{ turns: turns(), env: existsSync(SPEECH_MODEL) ? { ...probed, MERCURY_WHISPER_MODEL: SPEECH_MODEL } : probed }, { turns: turns(), env: probed }])
try {
  const [keeper, sibling] = computer.profiles as [DoorProfile, DoorProfile]
  const glass = computer.phone('says')
  const directoryOf = () => glass.frames.findLast((frame): frame is Extract<Frame, { kind: 'directory' }> => frame.kind === 'directory')?.directory
  const welcome = glass.frames.find((frame): frame is Extract<Frame, { kind: 'welcome' }> => frame.kind === 'welcome') ?? (await untilAsync(() => glass.frames.some(frame => frame.kind === 'welcome'), WAIT_MS, 25), glass.frames.find((frame): frame is Extract<Frame, { kind: 'welcome' }> => frame.kind === 'welcome'))
  const bounds = welcome?.features?.images
  const largest = bounds?.bytes ?? LARGEST_WITHOUT_BOUNDS
  const side = bounds?.side ?? 2000
  const daemons = new Map<string, string>([[String(keeper.pid()), 'the daemon that keeps the door'], [String(sibling.pid()), 'the daemon of the chat’s profile']])
  console.log(`measure-phone-door-media: ${process.platform} ${process.arch}, ${cpus().length} cores, ${rounds} rounds a case; the welcome ${bounds === undefined ? `names no bounds for pictures, so the largest picture is ${LARGEST_WITHOUT_BOUNDS} bytes, what a door without them delivers` : `names ${JSON.stringify(bounds)}`}`)

  const cases: ReadonlyArray<readonly [string, (round: number) => Picture[]]> = [
    ['words only', () => []],
    [`one picture of ${SMALL_BYTES} bytes`, round => [largestNoisePng(SMALL_BYTES, side, 1000 + round)]],
    [`one picture of ${LARGEST_WITHOUT_BOUNDS} bytes`, round => [largestNoisePng(LARGEST_WITHOUT_BOUNDS, side, 2000 + round)]],
    ...(bounds === undefined ? [] : [[`one picture of ${largest} bytes`, (round: number) => [largestNoisePng(largest, side, 2500 + round)]] as const]),
    ...(bounds === undefined ? [] : [[`${bounds.count} pictures of ${largest} bytes in one line`, (round: number) => Array.from({ length: bounds.count }, (_, n) => largestNoisePng(largest, side, 3000 + round * 100 + n))] as const]),
  ]
  for (const [n, [name, picturesOf]] of cases.entries()) {
    const begun = await sibling.line(`The first line of case ${n + 1}.`, sibling.folders[n % sibling.folders.length]!)
    const found = () => chatsOf(directoryOf()).find(chat => begun.sessionId !== undefined && chat.id.endsWith(`.${begun.sessionId}`))
    await untilAsync(() => found() !== undefined, WAIT_MS, 25)
    const chat = found()
    if (chat === undefined) throw new Error(`the chat of case ${n + 1} was never listed`)
    const reader = computer.phone(`reads-${n}`)
    reader.say({ kind: 'watch', chat: chat.id, after: 0 })
    await Bun.sleep(SETTLE_MS)
    const diskBefore = [keeper, sibling].map(profile => sizeUnder(profile.home))
    const from = Date.now()
    const measured: Round[] = []
    for (let round = 0; round < rounds; round++) {
      const pictures = picturesOf(round)
      const id = randomUUID()
      const frame = { kind: 'say', op: `say-${id}`, chat: chat.id, prompt: { type: 'prompt', id, content: [...pictures.map(pictureBlock), { type: 'text', text: `Round ${round + 1} of case ${n + 1}.` }], sent_at: new Date().toISOString() } }
      const requestsBefore = sibling.fixture.messageRequests().length
      const at = performance.now()
      glass.say(frame)
      const told = (): boolean => glass.frames.some(heard => heard.kind === 'receipt' && heard.op === frame.op)
      await untilAsync(told, WAIT_MS, 5)
      const receiptMs = Math.round(performance.now() - at)
      const receipt = glass.frames.find((heard): heard is Extract<Frame, { kind: 'receipt' }> => heard.kind === 'receipt' && heard.op === frame.op)?.receipt
      if (receipt?.to !== 'say' || !receipt.result.accepted) throw new Error(`round ${round + 1} of case ${n + 1} was not accepted: ${JSON.stringify(receipt ?? null)}`)
      const carrying = () => sibling.fixture.messageRequests().slice(requestsBefore).find(request => request.raw.includes(`Round ${round + 1} of case ${n + 1}.`))
      await untilAsync(() => carrying() !== undefined, WAIT_MS, 5)
      const askedMs = Math.round(performance.now() - at)
      await untilAsync(() => reader.entries().some(heard => heard.chat === chat.id && heard.entry.is === 'row' && heard.entry.row.type === 'outcome' && reader.entries().some(taken => taken.entry.is === 'prompt' && taken.entry.prompt.id === id && taken.n < heard.n)), WAIT_MS, 10)
      const request = carrying()
      measured.push({
        frameBytes: JSON.stringify(frame).length,
        receiptMs,
        askedMs,
        echoedBytes: reader.entries().filter(heard => (heard.entry.is === 'prompt' || heard.entry.is === 'queued') && heard.entry.prompt.id === id).reduce((sum, heard) => sum + JSON.stringify(heard).length, 0),
        requestBytes: request?.raw.length ?? 0,
        picturesInRequest: request === undefined ? 0 : picturesAsked([request]).length,
      })
    }
    await Bun.sleep(SETTLE_MS)
    const to = Date.now()
    writeFileSync(join(probeDir, 'collect'), String(n + 1))
    await Bun.sleep(SETTLE_MS)
    const diskAfter = [keeper, sibling].map(profile => sizeUnder(profile.home))
    console.log(`\n${name}`)
    console.log(`  frame ${measured[0]!.frameBytes} bytes; receipt after ${median(measured.map(round => round.receiptMs))} ms, the model asked after ${median(measured.map(round => round.askedMs))} ms (medians); the log sent ${median(measured.map(round => round.echoedBytes))} bytes of the line back`)
    console.log(`  the model’s request, round by round: ${measured.map(round => `${round.requestBytes} bytes with ${round.picturesInRequest} pictures`).join(' · ')}`)
    console.log(`  on disk over the ${rounds} rounds: the keeper’s home grew ${diskAfter[0]! - diskBefore[0]!} bytes, the chat’s profile’s home ${diskAfter[1]! - diskBefore[1]!} bytes`)
    const waits = probedPids().find(pid => samplesOf(pid).argv[1] === 'runner' && !samplesOf(pid).argv.includes('--session-id'))
    const named = (pid: string, argv: readonly string[]): string | null => daemons.get(pid) ?? (argv[1] === 'runner' && argv.includes(begun.sessionId ?? '') ? 'the chat’s runner' : pid === waits ? 'a runner that waits for a chat, over the same time' : null)
    for (const spent of spentBetween(from, to, n + 1, named).sort((a, b) => a.process.localeCompare(b.process))) console.log(told(spent))
  }
  if (welcome?.features?.voice !== undefined) {
    const clip = readFileSync(SPEECH).toString('base64')
    await Bun.sleep(SETTLE_MS)
    const from = Date.now()
    const took: number[] = []
    for (let n = 0; n < CLIPS; n++) {
      const receiptOf = (op: string) => glass.frames.find((heard): heard is Extract<Frame, { kind: 'receipt' }> => heard.kind === 'receipt' && heard.op === op)?.receipt
      const at = performance.now()
      let receipt = undefined as ReturnType<typeof receiptOf>
      await untilAsync(async () => {
        const op = `clip-${randomUUID()}`
        glass.say({ kind: 'transcribe', op, audio: { media_type: 'audio/wav', data: clip } })
        await untilAsync(() => receiptOf(op) !== undefined, WAIT_MS, 5)
        receipt = receiptOf(op)
        return receipt?.to !== 'not_transcribed' || receipt.why !== 'busy'
      }, WAIT_MS, 20)
      if (receipt?.to !== 'transcribed') throw new Error(`clip ${n + 1} was not transcribed: ${JSON.stringify(receipt ?? null)}`)
      took.push(Math.round(performance.now() - at))
    }
    await Bun.sleep(SETTLE_MS)
    const to = Date.now()
    writeFileSync(join(probeDir, 'collect'), String(cases.length + 1))
    await Bun.sleep(SETTLE_MS)
    const born = probedPids().map(samplesOf).filter(seen => seen.samples.length > 0 && seen.samples[0]!.at > from && seen.samples[0]!.at <= to && !(seen.argv[0] ?? '').endsWith('tailscale.cjs') && seen.argv[1] !== 'runner')
    console.log(`\n${CLIPS} clips of speech of ${Buffer.from(clip, 'base64').length} bytes, one after another`)
    console.log(`  answered after ${took[0]} ms the first time, ${median(took.slice(1))} ms after that (median), ${Math.max(...took.slice(1))} ms at most`)
    console.log(`  ${born.length} processes were born for them and lived long enough to be sampled; the largest held ${mb(Math.max(0, ...born.flatMap(seen => seen.samples.map(sample => sample.rss))))} MB`)
    for (const spent of spentBetween(from, to, cases.length + 1, pid => daemons.get(pid) ?? null)) console.log(told(spent))
  }
} finally {
  hangUpEveryPhone()
  await computer.close()
  removeScratch(scratch)
}
process.exit(0)
