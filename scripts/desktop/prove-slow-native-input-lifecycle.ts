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
  const helper = mkdtempSync(join(tmpdir(), 'desktop-pane-'))
  const reader = join(helper, 'reader.cjs')
  const built = await Bun.build({ entrypoints: [join(ROOT, 'src/integrations/desktop/companionProof.ts')], target: 'node', format: 'cjs' })
  if (!built.success) throw new AggregateError(built.logs, 'could not build the product mark reader')
  writeFileSync(reader, await built.outputs[0]!.text())
  const run = spawnSync(node, ['-e', String.raw`const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const desktop = require(process.argv[1]).desktop
const { version: v } = require(process.argv[2])
const { sampleMark, checkMark } = require(process.argv[3])
const permissions = desktop.permissions()
if (permissions.session !== 'desktop' || !['granted', 'not-required'].includes(permissions.screenCapture)) {
  console.log('no shared display: ' + permissions.session + ', capture ' + permissions.screenCapture)
  process.exit(77)
}
const driver = {
  displays: async () => ({ ok: true, value: desktop.displays() }),
  capture: async index => ({ ok: true, value: await desktop.capture(index) }),
}
const signal = AbortSignal.timeout(8000)
const front = desktop.frontmostApplication()
if (!front.pid || !front.identity || !front.windowId) throw Error('no real foreground application and key window for the appearance check')
let samples = 0, changed = false
function observe() {
  const current = desktop.frontmostApplication()
  samples++
  changed ||= current.pid !== front.pid || current.identity !== front.identity || current.windowId !== front.windowId
}
const idle = desktop.keyboardIdleMs()
if (!Number.isFinite(idle) || idle < 0) throw Error('no keyboard clock')
const timer = setInterval(observe, 12)
const child = spawn(process.execPath, ['-e', 'require(process.argv[1]).desktop.runCompanion()', process.argv[1]], { stdio: ['pipe','pipe','inherit'], windowsHide: true, signal })
const send = frame => child.stdin.write(JSON.stringify({ v, ...frame }) + '\n')
async function probe() {
  const exited = new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject) })
  let state = 'ready', before, fadeSamples
  send({ type: 'hello', edge: 'bottom', fraction: 0.5 })
  for await (const line of createInterface({ input: child.stdout })) {
    const frame = JSON.parse(line)
    observe()
    if (frame.v !== v) throw Error('wrong protocol')
    if (state === 'ready' && frame.type === 'ready') {
      before = await sampleMark(driver, { x: frame.x, y: frame.y }, signal)
      if (!before) throw Error('no reference capture')
      state = 'public'
      send({ type: 'mark' })
    } else if (state === 'fade' && frame.type === 'visible') {
      if (samples <= fadeSamples + 1) throw Error('no focus reading during fade')
      const after = await checkMark(driver, before, 'gone', signal)
      if (after.reading !== 'gone') throw Error('the painted bar was not excluded')
      observe()
      state = 'done'
      child.stdin.end()
    } else if (frame.type === 'probe' && (state === 'public' || state === 'private')) {
      if (frame.protected !== (state === 'private') || frame.x !== before.at.x || frame.y !== before.at.y) throw Error('probe order or position changed')
      const wanted = frame.protected ? 'gone' : 'seen'
      const answer = await checkMark(driver, before, wanted, signal)
      if (answer.reading !== wanted) throw Error(state + ' was ' + answer.reading)
      if (state === 'public') {
        const rgb = answer.sample.pixels
        console.log('public probe pair differences: ' + rgb.flatMap((value, i) => i % 6 < 3 ? [value - rgb[i + 3]] : []).join(','))
        state = 'private'
        send({ type: 'protect' })
      } else {
        console.log('protected: original pixels restored')
        state = 'fade'
        fadeSamples = samples
        send({ type: 'show' })
      }
    } else throw Error('unexpected ' + frame.type + ' while ' + state)
  }
  if (await exited !== 0 || state !== 'done') throw Error('pane stopped at ' + state)
  observe()
  if (changed) throw Error('foreground application or key window changed')
  console.log('focus unchanged through check, fade and exit: ' + samples + ' samples; keyboard clock before and after: ' + idle + ', ' + desktop.keyboardIdleMs())
}
probe().catch(error => { child.kill(); console.error(error); process.exitCode = 1 }).finally(() => clearInterval(timer))`, addon, contract, reader], { cwd: ROOT, encoding: 'utf8', timeout: 12000 })
  rmSync(helper, { recursive: true, force: true })
  if (run.status === 77) noteProofSkip('native-input-lifecycle: companion pane', run.stdout.trim())
  else {
    process.stdout.write(run.stdout ?? '')
    const why = run.error?.message ?? run.stderr
    check('the built pane shows an opaque probe and returns the original pixels on the same capture', run.stdout.includes('protected: original pixels restored'), why)
    check('the same real application and key window stay in front before, during and after the first fade, through EOF', run.status === 0 && run.stdout.includes('focus unchanged'), why)
  }
}
console.log(`native input lifecycle: ${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
