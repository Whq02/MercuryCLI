const { strict: assert } = require('node:assert')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')

async function main() {
  const [fixturePack, asrPack, model, fixture] = process.argv.slice(2)
  const voice = require(resolve(fixturePack)).voice
  const whisper = require(resolve(asrPack)).whisper
  const wav = readFileSync(fixture)
  const data = wav.indexOf('data')
  assert.ok(data >= 0)
  const speech = wav.subarray(data + 8, data + 8 + wav.readUInt32LE(data + 4))
  const stereo96 = Buffer.alloc(speech.length * 12)
  for (let i = 0; i < speech.length; i += 2) {
    for (let repeat = 0; repeat < 12; repeat++) stereo96.writeInt16LE(speech.readInt16LE(i), 12 * i + 2 * repeat)
  }
  const h = await whisper.loadModel(resolve(model))
  const take = async blocked => {
    const chunks = []
    const done = Promise.withResolvers()
    const deadline = setTimeout(() => done.reject(Error('capture never delivered the last sample')), 15000)
    let length = 0
    const recording = await voice.startFixtureCapture(stereo96, 96000, 2, part => {
      chunks.push(part)
      if (blocked && chunks.length === 16) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000)
      length += part.length
      if (length >= speech.length) done.resolve()
    })
    try {
      await done.promise
      const pcm = await voice.stopCapture(recording)
      assert.equal(pcm.length, speech.length)
      assert.deepEqual(Buffer.concat(chunks), pcm)
      const { text } = await whisper.transcribe(h, pcm, { language: 'en' })
      assert.ok(text.length > 0)
      console.log(JSON.stringify({ blockedMs: blocked ? 2000 : 0, bytes: pcm.length, chunks: chunks.length, text }))
      return { pcm, text }
    } finally { clearTimeout(deadline) }
  }
  try { assert.deepEqual(await take(true), await take(false)) } finally { whisper.unloadModel(h) }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
