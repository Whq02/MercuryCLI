#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import tty from 'node:tty'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checker } from '../engine-durability/harness.ts'
import { type CorpusTake, PLANTS, readCorpus, type SceneFile, writeCorpus } from './lib/engineCorpus.ts'
import type { SeatAnswer, Step } from './lib/frameCodec.ts'
import { SCENES } from './lib/frameScenes.ts'
import { PROFILES, QUIET_ENV, SNIFFED_ENV, type TerminalProfile } from './lib/terminalProfiles.ts'
import { askHarness, buildHarness, type HarnessTape, type Replayed, type Shown } from './lib/vtHarness.ts'

const SELF = fileURLToPath(import.meta.url)
const ROOT = resolve(dirname(SELF), '..', '..')
const CORPUS = join(dirname(SELF), 'fixtures', 'engine-corpus')
const MANIFEST = join(ROOT, 'native', 'Cargo.toml')
const LOCK = join(ROOT, 'native', 'Cargo.lock')
const ME = 'scripts/render-continuity/prove-engine-equivalence.ts'
const RECORD_AGAIN = `bun ${ME} --record`
const SHOWN = 4
const load = (): string => os.loadavg()[0]!.toFixed(2)
const seconds = (ms: number): string => (ms / 1000).toFixed(2)

const seatAt = process.argv.indexOf('--seat')
if (seatAt >= 0) {
  const [name, mode, out] = process.argv.slice(seatAt + 1) as [string, 'record' | 'check', string]
  const profile = PROFILES.find(candidate => candidate.name === name)!
  for (const key of SNIFFED_ENV) delete process.env[key]
  Object.assign(process.env, QUIET_ENV, profile.env, { MERCURY_CONFIG_DIR: join(process.cwd(), 'home') })
  Object.defineProperty(process, 'platform', { value: profile.platform, configurable: true, enumerable: true })
  ;(os as { release: () => string }).release = () => profile.release
  const isatty = tty.isatty
  ;(tty as { isatty: (fd: number) => boolean }).isatty = fd => fd <= 2 || isatty(fd)
  Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
  ;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
  const { runSeat } = await import('./lib/engineSeat.ts')
  await runSeat(name, mode, CORPUS, out)
  process.exit(0)
}

const t: ReturnType<typeof checker> = checker()
const record = process.argv.includes('--record')
const oracle = (existsSync(LOCK) && /name = "alacritty_terminal"\nversion = "([^"]+)"/.exec(readFileSync(LOCK, 'utf8'))?.[1]) || 'absent from native/Cargo.lock'
console.log(`engine equivalence: ${record ? 'record' : 'check'} · ${SCENES.length} scenes · ${PROFILES.length} terminal profiles · oracle alacritty_terminal ${oracle} · load ${load()}`)

const built = buildHarness(MANIFEST, ROOT)
if (built.state === 'absent') {
  console.log(`SKIPPED: cargo is not on this machine (${built.words || 'not found'}), so the headless VT harness native/crates/vt-harness cannot be built; install Rust with rustup (https://rustup.rs) and run this proof again`)
  process.exit(0)
}
if (built.state === 'failed') {
  t.check('the headless VT harness builds (cargo build --locked -p mercury_vt_harness)', false, `${built.words} — mend native/crates/vt-harness/src, or its member line in native/Cargo.toml and its packages in native/Cargo.lock`)
  t.finish('prove-engine-equivalence')
}
console.log(`  harness built in ${seconds(built.ms)} s (load ${load()})`)

const scratch = mkdtempSync(join(os.tmpdir(), 'engine-equivalence-'))

function seat(profile: TerminalProfile): Promise<SeatAnswer | string> {
  const out = join(scratch, `${profile.name}.json`)
  const room = join(scratch, profile.name)
  mkdirSync(room)
  const mode = record ? 'record' : 'check'
  return new Promise(done => {
    const child = spawn(process.execPath, [SELF, '--seat', profile.name, mode, out], { cwd: room, env: { ...process.env, NODE_ENV: QUIET_ENV.NODE_ENV }, stdio: ['ignore', 'ignore', 'pipe'] })
    let said = ''
    child.stderr.on('data', (chunk: Buffer) => (said += chunk.toString()))
    child.on('close', code => {
      try {
        done(code === 0 ? (JSON.parse(readFileSync(out, 'utf8')) as SeatAnswer) : `exit ${code}: ${said.trim().slice(-1500)}`)
      } catch (error) {
        done(`exit ${code}: ${String(error)} ${said.trim().slice(-600)}`)
      }
    })
  })
}

async function everySeat(): Promise<Array<SeatAnswer | string>> {
  const answers: Array<SeatAnswer | string> = []
  let next = 0
  const width = Math.max(1, Math.min(4, os.availableParallelism() - 2))
  const worker = async (): Promise<void> => {
    while (next < PROFILES.length) {
      const at = next++
      answers[at] = await seat(PROFILES[at]!)
    }
  }
  await Promise.all(Array.from({ length: width }, worker))
  return answers
}

const seatsStarted = performance.now()
const seated = await everySeat()
const seatsMs = performance.now() - seatsStarted
const answers: SeatAnswer[] = []
seated.forEach((answer, at) => {
  const name = PROFILES[at]!.name
  const words = typeof answer === 'string' ? `${answer} — the seat's own stack names the file; run it alone with NODE_ENV=production bun ${ME} --seat ${name} ${record ? 'record' : 'check'} <out.json>` : answer.faults.slice(0, 4).join('; ')
  t.check(`${name} (${PROFILES[at]!.says}): every scene plays in a seat of its own`, typeof answer !== 'string' && answer.faults.length === 0, words)
  if (typeof answer !== 'string') answers.push(answer)
})
console.log(`  ${PROFILES.length} seats in ${seconds(seatsMs)} s (load ${load()})`)

function finish(): never {
  rmSync(scratch, { recursive: true, force: true })
  t.finish('prove-engine-equivalence')
}

if (record) {
  const files: SceneFile[] = SCENES.map(scene => {
    const takes: CorpusTake[] = []
    for (const answer of answers) {
      const take = answer.takes[scene.name]
      if (take === undefined) continue
      const key = JSON.stringify(take)
      const same = takes.find(kept => JSON.stringify({ steps: kept.steps, chunks: kept.chunks, tables: kept.tables }) === key)
      if (same !== undefined) same.profiles.push(answer.profile)
      else takes.push({ profiles: [answer.profile], seals: [], ...take })
    }
    return { scene: scene.name, size: scene.size, takes }
  })
  const tapes: HarnessTape[] = files.flatMap(file => file.takes.map((take, at) => ({ name: `${file.scene}#${at}`, size: file.size, golden: take.steps })))
  const asked = askHarness(built.path, tapes, SHOWN)
  t.check('the harness reads every golden take', asked.answer !== null, asked.words)
  for (const tape of asked.answer ?? []) {
    const [scene, at] = tape.name.split('#')
    files.find(file => file.scene === scene)!.takes[Number(at)]!.seals = tape.seals
  }
  const held = (asked.answer ?? []).filter(tape => tape.open.length > 0).map(tape => `${tape.name} step ${tape.open.join(', ')}`)
  t.check('no golden step ends inside a synchronized update', held.length === 0, `${held.join('; ')} — a delivery is cut across two steps; see Deck.cut in scripts/render-continuity/lib/frameDeck.ts`)
  const leaks = [...new Set(JSON.stringify(files).match(/\/Users\/|\/private\/|\/home\/|[A-Za-z]:\\\\/g) ?? [])]
  t.check('the corpus holds no path of this machine', leaks.length === 0, `${leaks.join(', ')} — a scene draws a local path; give it a fixed one in scripts/render-continuity/lib/frameScenes.ts`)
  if (t.failures() === 0) {
    const bytes = writeCorpus(CORPUS, files)
    const takes = files.reduce((n, file) => n + file.takes.length, 0)
    const steps = files.reduce((n, file) => n + file.takes.reduce((m, take) => m + take.steps.length, 0), 0)
    console.log(`  recorded ${files.length} scenes, ${takes} takes for ${PROFILES.length} profiles, ${steps} golden steps, ${bytes} bytes in scripts/render-continuity/fixtures/engine-corpus (load ${load()})`)
  }
  finish()
}

const corpus = readCorpus(CORPUS)
const uncovered = SCENES.flatMap(scene => PROFILES.filter(profile => !corpus.some(file => file.scene === scene.name && file.takes.some(take => take.profiles.includes(profile.name)))).map(profile => `${scene.name} for ${profile.name}`))
t.check('the corpus holds a take of every scene for every terminal profile', uncovered.length === 0, `missing: ${uncovered.slice(0, 6).join(', ')} — record it with ${RECORD_AGAIN}`)

const tapes: HarnessTape[] = corpus.flatMap(file =>
  file.takes.map((take, at) => {
    const replays: Record<string, Step[]> = {}
    for (const answer of answers.filter(candidate => take.profiles.includes(candidate.profile))) {
      const rows = answer.rows[file.scene]
      if (rows !== undefined) Object.assign(replays, { [`${answer.profile} engine`]: rows.engine, [`${answer.profile} live`]: rows.live })
      for (const plant of answer.plants.filter(candidate => candidate.scene === file.scene)) replays[`${answer.profile} planted ${plant.what}`] = plant.steps
    }
    return { name: `${file.scene}#${at}`, size: file.size, golden: take.steps, seals: take.seals, replays }
  }),
)
const asked = askHarness(built.path, tapes, SHOWN)
if (asked.answer === null) {
  t.check('the harness answers the replay request', false, `${asked.words} — see native/crates/vt-harness/src/main.rs (USAGE)`)
  finish()
}

const drift = asked.answer.flatMap(tape => (tape.drift ?? []).map(step => `${tape.name} step ${step.step}`))
t.check('the golden bytes still read as their recorded seals', drift.length === 0, `${drift.slice(0, 6).join('; ')} — the harness now reads the golden bytes differently; if native/crates/vt-harness or alacritty_terminal in native/Cargo.lock changed on purpose, record again with ${RECORD_AGAIN}`)

const replays = new Map<string, Array<{ scene: string; replay: Replayed }>>()
for (const tape of asked.answer) {
  const scene = tape.name.split('#')[0]!
  for (const [label, replay] of Object.entries(tape.replays ?? {})) replays.set(label, [...(replays.get(label) ?? []), { scene, replay }])
}
const at = (shown: Shown): string => `step ${shown.step} row ${shown.row} col ${shown.col}`
const said = (scene: string, shown: Shown): string => `${scene} ${at(shown)} ${shown.what}: ${JSON.stringify(shown.golden)} became ${JSON.stringify(shown.now)} (golden row ${JSON.stringify(shown.goldenRow.trimEnd())}, now ${JSON.stringify(shown.nowRow.trimEnd())})`
const ROWS = [
  { row: 'engine', says: 'the engine redraws the recorded frames', hint: 'the frame writer (src/screen/renderer/frame-writer.ts, patch-stream.ts, terminal-session/frameDelivery.ts) draws the recorded frames differently' },
  { row: 'live', says: 'the scenes draw', hint: "the renderer (src/screen/renderer/**) or a scene's component in scripts/render-continuity/lib/frameScenes.ts draws differently from the corpus" },
]

let cells = 0
for (const profile of PROFILES) {
  for (const { row, says, hint } of ROWS) {
    const done = replays.get(`${profile.name} ${row}`) ?? []
    const counted = done.reduce((n, { replay }) => n + replay.cells, 0)
    cells += counted
    const differences = done.reduce((n, { replay }) => n + replay.differences, 0)
    const shown = done.flatMap(({ scene, replay }) => replay.shown.map(one => said(scene, one)))
    const open = done.filter(({ replay }) => replay.open.length > 0).map(({ scene, replay }) => `${scene} leaves a synchronized update open at step ${replay.open.join(', ')}`)
    t.check(`${profile.name}: ${says} in ${done.length} scenes, ${counted} cells, with 0 cell differences`, done.length === SCENES.length && differences === 0 && open.length === 0, `${differences} differences in ${done.length} scenes: ${[...open, ...shown].slice(0, 3).join('; ')} — ${hint}; if the new drawing is intended, record again with ${RECORD_AGAIN}`)
  }
  const answer = answers.find(candidate => candidate.profile === profile.name)
  for (const plant of PLANTS) {
    const expected = answer?.plants.find(candidate => candidate.scene === plant.scene && candidate.what === plant.what)
    const got = replays.get(`${profile.name} planted ${plant.what}`)?.[0]?.replay
    const first = got?.shown[0]
    const exact = expected !== undefined && first !== undefined && got!.differences === 1 && first.step === expected.step && first.row === expected.row && first.col === expected.col && first.what === plant.what
    const where = expected === undefined ? 'nowhere' : `step ${expected.step} row ${expected.row} col ${expected.col}`
    t.check(`${profile.name}: one ${plant.what} planted in ${plant.scene} at ${where} is the one difference reported, there`, exact, `the harness reported ${got?.differences ?? 'no'} differences: ${(got?.shown ?? []).map(one => `${at(one)} ${one.what}`).join('; ')} — the planted cell must be the only difference: mend the engine first when its row above is red, else native/crates/vt-harness/src/compare.rs`)
  }
}

const takes = corpus.reduce((n, file) => n + file.takes.length, 0)
const steps = corpus.reduce((n, file) => n + file.takes.reduce((m, take) => m + take.steps.length, 0), 0)
const bytes = corpus.reduce((n, file) => n + statSync(join(CORPUS, `${file.scene}.json`)).size, 0)
console.log(`  corpus: ${corpus.length} scenes, ${takes} takes for ${PROFILES.length} profiles, ${steps} golden steps, ${bytes} bytes on disk`)
console.log(`  replay: ${cells} cells compared in ${replays.size} replays by the harness in ${seconds(asked.ms)} s (load ${load()})`)
finish()
