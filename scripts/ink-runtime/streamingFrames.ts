#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import type { SceneReading } from './streamingFramesStage.tsx'

const SELF = 'scripts/ink-runtime/streamingFrames.ts'
const STAGE = 'scripts/ink-runtime/streamingFramesStage.tsx'
const ROOT = resolve(import.meta.dirname, '../..')
const RECORDING = join(import.meta.dirname, 'recordings', 'streaming-frames.txt')

const stageResolves: import('bun').BunPlugin = {
  name: 'stage-resolves',
  setup(build) {
    build.onResolve({ filter: /\.node$/ }, args => ({ path: args.path, external: true }))
    build.onResolve({ filter: /^jsonc-parser$/ }, () => ({ path: join(ROOT, 'node_modules', 'jsonc-parser', 'lib', 'esm', 'main.js') }))
  },
}

async function bundle(scratch: string, root: string, name: string): Promise<string> {
  const outdir = join(scratch, name)
  const built = await Bun.build({
    entrypoints: [join(root, STAGE)],
    outdir,
    target: 'node',
    format: 'esm',
    define: { 'process.env.NODE_ENV': JSON.stringify('production'), MACRO: JSON.stringify({ VERSION: '0.0.0' }) },
    plugins: [stageResolves],
  })
  if (!built.success) throw new Error(`${SELF}: the stage of ${root} did not bundle for Node: ${built.logs.join('\n')}`)
  return join(outdir, 'streamingFramesStage.js')
}

function play(scratch: string, stage: string, rounds: number): SceneReading[] {
  const out = `${stage}.readings.json`
  const node = nodeBinPath()
  const ran = spawnSync(node, ['--expose-gc', '--max-semi-space-size=64', stage, '--play', String(rounds), '--out', out], {
    env: { PATH: process.env.PATH ?? '', HOME: scratch, MERCURY_CONFIG_DIR: join(scratch, 'home'), FORCE_COLOR: '3', TERM: 'xterm-256color', COLORTERM: 'truecolor' },
    encoding: 'utf8',
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  if (ran.status !== 0 || !existsSync(out)) throw new Error(`${SELF}: ${node} ${stage} ended with ${ran.status ?? ran.signal}: ${(ran.stderr ?? '').trim().slice(-600)}`)
  return JSON.parse(readFileSync(out, 'utf8')) as SceneReading[]
}

function treeAt(scratch: string, ref: string): string {
  const tree = join(scratch, 'against')
  mkdirSync(join(tree, 'scripts', 'ink-runtime'), { recursive: true })
  const archive = execFileSync('git', ['-C', ROOT, 'archive', ref, 'src'], { maxBuffer: 1 << 30 })
  execFileSync('tar', ['-x', '-C', tree], { input: archive })
  symlinkSync(join(ROOT, 'node_modules'), join(tree, 'node_modules'), 'dir')
  copyFileSync(join(ROOT, STAGE), join(tree, STAGE))
  return tree
}

const recordedLine = (reading: SceneReading): string => `${reading.name} frames=${reading.frames} commits=${reading.commits} cells=${reading.cells} bytes=${reading.bytes} wire=${reading.wire}`
const kib = (bytes: number): string => `${(bytes / 1024).toFixed(0)} KiB`
const shown = (reading: SceneReading): string => `${reading.name.padEnd(14)} ${reading.msPerFrame.toFixed(3)} ms/frame · p95 ${reading.p95Ms.toFixed(2)} ms · ${kib(reading.heapPerFrame)} allocated/frame · ${reading.frames} frames, ${reading.commits} commits, ${reading.wire} bytes to the terminal`

export async function streamingFrameFaults(rounds = 1): Promise<{ readings: SceneReading[]; faults: string[] }> {
  const scratch = mkdtempSync(join(tmpdir(), 'streaming-frames-'))
  try {
    const readings = play(scratch, await bundle(scratch, ROOT, 'now'), rounds)
    if (!existsSync(RECORDING)) return { readings, faults: [`${RECORDING} is missing; restore it from git, or record it with bun ${SELF} --write`] }
    const stored = readFileSync(RECORDING, 'utf8').trimEnd().split('\n')
    const fresh = readings.map(recordedLine)
    const faults: string[] = []
    for (let at = 0; at < Math.max(stored.length, fresh.length); at++) {
      if (stored[at] === fresh[at]) continue
      faults.push(`${(fresh[at] ?? stored[at] ?? '').split(' ')[0]}: the recording holds "${stored[at] ?? '(no line)'}" and the frames now give "${fresh[at] ?? '(no line)'}"; cells= digests each frame's glyph, width, link and style codes, bytes= digests the terminal stream. A change under src/screen/renderer or src/screen/virtual-message-list moved what reaches the screen: mend it there, or if the new frames are meant, re-record with bun ${SELF} --write`)
    }
    return { readings, faults }
  } finally {
    removeScratch(scratch)
  }
}

if (import.meta.main) {
  const againstAt = process.argv.indexOf('--against')
  const against = againstAt === -1 ? undefined : process.argv[againstAt + 1]
  const roundsAt = process.argv.indexOf('--rounds')
  const rounds = roundsAt === -1 ? (against === undefined ? 1 : 7) : Number(process.argv[roundsAt + 1])
  const scratch = mkdtempSync(join(tmpdir(), 'streaming-frames-'))
  process.on('exit', () => removeScratch(scratch))
  let failures = 0
  const check = (label: string, cond: boolean, detail = ''): void => {
    console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
    if (!cond) failures++
  }
  console.log(`streaming frames — the product's ScreenInstance, a virtual transcript and a streaming answer, played under Node (${nodeBinPath()})`)
  if (process.argv.includes('--write')) {
    const readings = play(scratch, await bundle(scratch, ROOT, 'now'), rounds)
    for (const reading of readings) console.log(`  ${shown(reading)}`)
    writeFileSync(RECORDING, `${readings.map(recordedLine).join('\n')}\n`)
    console.log(`  wrote ${RECORDING}`)
  } else {
    const { readings, faults } = await streamingFrameFaults(rounds)
    for (const reading of readings) console.log(`  ${shown(reading)}`)
    check('every cell of every frame, and every byte written, equal the recording', faults.length === 0, faults.join(' · '))
    if (against !== undefined) {
      const before = play(scratch, await bundle(scratch, treeAt(scratch, against), 'before'), rounds)
      console.log(`\nbefore (${against}) → now, best of ${rounds} rounds`)
      for (const reading of readings) {
        const was = before.find(other => other.name === reading.name)
        if (was === undefined) {
          check(`${reading.name} was played at ${against}`, false)
          continue
        }
        console.log(`  ${reading.name.padEnd(14)} ${was.msPerFrame.toFixed(3)} → ${reading.msPerFrame.toFixed(3)} ms/frame (${(was.msPerFrame / reading.msPerFrame).toFixed(2)}×) · p95 ${was.p95Ms.toFixed(2)} → ${reading.p95Ms.toFixed(2)} ms · ${kib(was.heapPerFrame)} → ${kib(reading.heapPerFrame)} allocated/frame (${(was.heapPerFrame / reading.heapPerFrame).toFixed(2)}×)`)
        check(`${reading.name}: the same cells in every frame as ${against}`, was.cells === reading.cells, `${was.cells} then, ${reading.cells} now`)
        check(`${reading.name}: the same bytes to the terminal as ${against}`, was.bytes === reading.bytes && was.wire === reading.wire, `${was.bytes}/${was.wire} then, ${reading.bytes}/${reading.wire} now`)
      }
    }
  }
  if (failures > 0) {
    console.log(`\nRED: streaming frames (${failures} failure${failures === 1 ? '' : 's'})`)
    process.exit(1)
  }
  console.log('\ngreen: streaming frames')
}
