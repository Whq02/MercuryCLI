#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { noteProofSkip, skipProof } from '../lib/captureDriver.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const lib = readFileSync(join(ROOT, 'native/desktop/src/lib.rs'), 'utf8')
const compiler = Bun.which('rustc')
let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
  if (!ok) failures++
}

if (compiler === null) {
  skipProof('native-input-lifecycle', 'rustc is absent; the desktop pack build requires the same toolchain')
}
const scratch = mkdtempSync(join(tmpdir(), 'desktop-native-input-'))
try {
  const span = (start: string, end: string): string => {
    const first = lib.indexOf(start)
    const last = lib.indexOf(end, first + start.length)
    if (first < 0 || last <= first) throw new Error(`native input source boundary missing: ${start} / ${end}`)
    return lib.slice(first, last).replaceAll('#[export]\n', '').replaceAll('#[export(object)]\n', '')
  }
  const body = [
    span('pub const DRAG_STEPS', '#[export(object)]'),
    span('pub struct HeldAnswer', 'fn reason('),
    span('pub fn click(', 'pub struct DragTask'),
    span('pub struct DragTask', '#[export(ts_return_type = "Promise<void>")]\npub fn drag'),
    span('fn chord_of(', 'pub struct TypeTask'),
    span('fn held_answer(', '#[cfg(any(target_os = "macos", windows))]\npub struct OcrTask'),
  ].join('\n')
  const source = join(scratch, 'input.rs')
  const binary = join(scratch, process.platform === 'win32' ? 'input.exe' : 'input')
  writeFileSync(source, `${readFileSync(join(import.meta.dir, 'nativeInputFixture.rs'), 'utf8')}\n${body}`)
  writeFileSync(join(scratch, 'keys.rs'), readFileSync(join(ROOT, 'native/desktop/src/keys.rs')))
  const build = spawnSync(compiler, ['--edition=2024', '--test', source, '-o', binary], { encoding: 'utf8', timeout: 90_000, env: process.env })
  process.stdout.write(`${build.stdout ?? ''}${build.stderr ?? ''}`)
  check('the real native input control flow compiles against the recording backend', build.status === 0, 'the rustc errors are printed above; the compiled spans come from native/desktop/src/lib.rs, joined with scripts/desktop/nativeInputFixture.rs and native/desktop/src/keys.rs')
  if (build.status === 0) {
    const result = spawnSync(binary, ['--test-threads=1', '--nocapture'], { encoding: 'utf8', timeout: 30_000, env: process.env })
    process.stdout.write(`${result.stdout ?? ''}${result.stderr ?? ''}`)
    check('native input lifecycle and cancellation tests pass without OS input', result.status === 0, 'a Rust test failed, its output is printed above; the drag, click, chord and held-answer code it runs is in native/desktop/src/lib.rs')
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
if (process.platform === 'darwin' || process.platform === 'win32') {
  const flag = process.argv.indexOf('--dist')
  const bundle = flag < 0 ? join(ROOT, 'dist') : dirname(resolve(process.argv[flag + 1]!))
  const platform = process.platform + '-' + process.arch
  const node = join(bundle, 'vendor', 'node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
  const addon = join(bundle, 'vendor', 'native', platform, 'mercury_native_desktop.' + platform + '.node')
  const contract = join(ROOT, 'src', 'integrations', 'desktop', 'companionWire.json')
  const run = spawnSync(node, ['-e', String.raw`const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const sharp = require('sharp')
const desktop = require(process.argv[1]).desktop
const { version: v, mark } = require(process.argv[2])
const permissions = desktop.permissions()
if (permissions.session !== 'desktop' || !['granted', 'not-required'].includes(permissions.screenCapture)) {
  console.log('no shared display: ' + permissions.session + ', capture ' + permissions.screenCapture)
  process.exit(77)
}
const displays = desktop.displays().displays
const front = desktop.frontmostApplication().pid
const child = spawn(process.execPath, ['-e', 'require(process.argv[1]).desktop.runCompanion()', process.argv[1]], { stdio: ['pipe','pipe','inherit'], timeout: 8000 })
const send = frame => child.stdin.write(JSON.stringify({ v, ...frame }) + '\n')
const position = { edge: 'bottom', fraction: 0.5 }
let scores = []
async function matches(x, y, hidden) {
  const { cell, columns, rows } = mark
  const region = { x, y, width: cell * columns, height: cell * rows }
  const display = displays.find(d => x >= d.originX && y >= d.originY && x < d.originX + d.width && y < d.originY + d.height)
  if (!display) throw Error('no display under the mark')
  const shot = desktop.captureRegion ? await desktop.captureRegion(display.index, region) : await desktop.capture(display.index)
  const scale = shot.scale
  const pixels = await sharp(shot.png).extract({ left: Math.round((x - shot.originX) * scale), top: Math.round((y - shot.originY) * scale), width: Math.round(region.width * scale), height: Math.round(region.height * scale) }).removeAlpha().raw().toBuffer()
  scores = []
  for (let row = 0; row < rows; row++) for (let col = 0; col < columns; col++) {
    const pixel = (Math.floor((row + .5) * cell * scale) * Math.round(region.width * scale) + Math.floor((col + .5) * cell * scale)) * 3
    const red = pixels[pixel], green = pixels[pixel + 1], blue = pixels[pixel + 2]
    const dominance = (row + col) % 2 === 0 ? Math.min(red, blue) - green : green - Math.max(red, blue)
    scores.push(dominance)
  }
  const count = scores.filter(value => value >= mark.minimum).length
  return hidden ? count <= 1 : count === rows * columns
}
async function probe() {
  let state = 'ready'
  let first
  const exited = new Promise(resolve => child.once('close', resolve))
  send({ type: 'hello', ...position })
  for await (const line of createInterface({ input: child.stdout })) {
    const frame = JSON.parse(line)
    if (frame.v !== v || frame.type !== (state === 'ready' ? 'ready' : 'probe')) throw Error('unexpected: ' + line)
    if (state === 'ready') { state = 'public'; continue }
    if (frame.protected !== (state === 'private')) throw Error('out of order: ' + line)
    const { x, y } = frame
    if (first && (first.x !== x || first.y !== y)) throw Error('checker moved between captures')
    const limit = performance.now() + 2000
    while (!await matches(x, y, frame.protected)) {
      if (performance.now() >= limit) throw Error('wrong pixels for ' + state + ' pane: ' + scores.join(','))
    }
    if (desktop.frontmostApplication().pid !== front) throw Error('focus changed')
    if (state === 'public') { console.log('public checker scores: ' + scores.join(',')); first = { x, y }; state = 'private'; send({ type: 'protect' }) }
    else { state = 'done'; child.stdin.end() }
  }
  if (await exited !== 0 || state !== 'done') throw Error('pane stopped at ' + state)
}
probe().catch(error => { child.kill(); console.error(error); process.exitCode = 1 })`, addon, contract], { cwd: ROOT, encoding: 'utf8', timeout: 12000 })
  if (run.status === 77) noteProofSkip('native-input-lifecycle: companion pane', run.stdout.trim())
  else {
    process.stdout.write(run.stdout ?? '')
    check('The built pane shows a public checker, masks it on the same capture, keeps focus and exits on EOF', run.status === 0, run.error?.message ?? run.stderr)
  }
}
console.log(`native input lifecycle: ${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
