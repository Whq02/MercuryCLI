const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')

async function main() {
  const [file, model, expected] = process.argv.slice(2)
  const addon = require(resolve(file)).whisper
  const wav = readFileSync(resolve(__dirname, 'speech.wav'))
  const data = wav.indexOf('data')
  assert.ok(data >= 0)
  const handle = await addon.loadModel(resolve(model), true)
  try {
    const info = addon.modelInfo(handle)
    if (expected !== undefined) assert.equal(info.backend, expected)
    const pcm = wav.subarray(data + 8, data + 8 + wav.readUInt32LE(data + 4))
    const first = await addon.transcribe(handle, pcm, { language: 'en' })
    assert.ok(first.text.trim(), 'the speech fixture produced no transcript')
    const warm = await addon.transcribe(handle, pcm, { language: 'en' })
    console.log(JSON.stringify({ engineVersion: addon.engineVersion(), ...info, text: first.text, firstMs: first.ms, warmMs: warm.ms }))
  } finally { addon.unloadModel(handle) }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
