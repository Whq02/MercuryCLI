const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')

async function main() {
  const [file, model, speech, mode] = process.argv.slice(2)
  const a = require(resolve(file)).whisper
  const wav = readFileSync(speech)
  const data = wav.indexOf('data')
  assert.ok(data >= 0)
  const pcm = wav.subarray(data + 8, data + 8 + wav.readUInt32LE(data + 4))
  const loading = a.loadModel(resolve(model))
  assert.ok(loading instanceof Promise)
  const h = await loading
  const opts = { language: 'en' }
  const long = Buffer.concat(Array(30).fill(pcm))
  if (mode === 'exit-during-decode') {
    const before = process.env.GGML_METAL_NO_RESIDENCY
    let done = false
    void a.transcribe(h, long, opts).then(() => { done = true })
    await sleep(15)
    assert.equal(done, false)
    assert.equal(process.env.GGML_METAL_NO_RESIDENCY, before)
    process.exit(0)
  }
  const s = await a.openStream(h, opts)
  assert.throws(() => a.unloadModel(h), /open ASR stream/)
  let batchDone = false
  const batch = a.transcribe(h, long, opts).then(() => { batchDone = true })
  a.feedStream(s, pcm)
  const recording = a.finishStream(s)
  assert.throws(() => a.feedStream(s, pcm), /no ASR stream/)
  assert.throws(() => a.finishStream(s), /no ASR stream/)
  const take = await recording
  assert.ok(take.text.trim())
  assert.equal(batchDone, false, 'dictation queued behind a long file transcribed on the same model')
  await batch
  assert.equal(take.text, (await a.transcribe(h, pcm.subarray(0, 2 * take.samples), opts)).text)
  const withPause = Buffer.concat([pcm, Buffer.alloc(48000)])
  if (a.modelInfo(h).engine === 'parakeet') {
    const two = await a.transcribe(h, Buffer.concat([withPause, pcm]), opts)
    assert.ok(two.timedSegments.length >= 2, 'Parakeet returned one whole-take timestamp for separated speech')
    assert.equal(two.timedSegments.map(s => s.text).join(' '), two.text)
    for (let i = 1; i < two.timedSegments.length; i++) assert.ok(two.timedSegments[i].startMs >= two.timedSegments[i - 1].endMs)
  }
  for (const resume of [false, true]) {
    const stream = await a.openStream(h, opts)
    a.feedStream(stream, withPause)
    await sleep(1500)
    if (resume) a.feedStream(stream, pcm)
    const out = await a.finishStream(stream)
    assert.equal(out.phrases, 0, 'committing inside the window can change punctuation and words')
    if (!resume) { assert.equal(out.tailReady, true); assert.equal(out.ms, 0) }
    const input = resume ? Buffer.concat([withPause, pcm]) : withPause
    if (resume) assert.ok(out.samples > withPause.length / 2, 'result omitted speech after a pause')
    assert.equal(out.text, (await a.transcribe(h, input.subarray(0, out.samples * 2), opts)).text)
  }
  const longTake = Buffer.concat(Array(16).fill(Buffer.concat([pcm, Buffer.alloc(32000)])))
  const longStream = await a.openStream(h, opts)
  for (let at = 0; at < longTake.length; at += 4096) a.feedStream(longStream, longTake.subarray(at, at + 4096))
  const joined = await a.finishStream(longStream)
  const reference = await a.transcribe(h, longTake.subarray(0, 2 * joined.samples), opts)
  assert.equal(joined.text, reference.text, 'long batch and stream must use the same speech boundaries')
  assert.deepEqual(joined.timedSegments, reference.timedSegments)
  assert.ok(joined.segments > 1)
  const cancelled = await a.openStream(h, opts)
  a.feedStream(cancelled, withPause)
  a.cancelStream(cancelled)
  assert.throws(() => a.feedStream(cancelled, pcm), /no ASR stream/)
  a.unloadModel(h)
  const exit = spawnSync(process.execPath, [__filename, file, model, speech, 'exit-during-decode'], { timeout: 30000, encoding: 'utf8' })
  assert.equal(exit.status, 0, exit.stderr || exit.error?.message || String(exit.signal))
  console.log('PASS: concurrent dictation, exact speculative prefix, superseded speech, terminal handles and in-flight process exit')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
