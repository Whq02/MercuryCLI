import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cpuFloorWords } from '../../src/platform/native/cpuFloor.ts'
import { NATIVE_PACK_DIR_FLAG, nativeStandInPack } from '../lib/nativePackFixture.ts'

export function localFixture(dir: string, text = 'world', delayMs = 0): { env: Record<string, string>; calls: () => number; ledger: string; addon: string } {
  mkdirSync(dir, { recursive: true })
  const ledger = join(dir, 'decodes.log')
  const model = join(dir, 'ggml-fixture.en.bin')
  writeFileSync(model, 'fixture model')
  const addon = `const fs = require('node:fs')
module.exports = {
  packVersion: () => '0.0.0', engineVersion: () => 'fixture', systemInfo: () => 'fixture',
  cpuFloor: () => ({ met: true, missing: [] }), loadModel: () => 1, modelInfo: () => ({ multilingual: false, kind: 'fixture' }), unloadModel: () => {},
  transcribe: async (_handle, pcm) => {
    fs.appendFileSync(${JSON.stringify(ledger)}, 'decode ' + pcm.length + '\\n')
    await new Promise(done => setTimeout(done, ${delayMs}))
    return { text: ${JSON.stringify(text)}, ms: ${delayMs}, language: 'en', segments: 1, timedSegments: [{ text: ${JSON.stringify(text)}, startMs: 0, endMs: pcm.length / 32 }] }
  }
}
`
  const pack = join(dir, 'pack')
  nativeStandInPack({ whisper: addon }, pack, { whisper: { version: '0.0.0', engine: { name: 'whisper.cpp', version: 'fixture' }, cpuFloor: cpuFloorWords(), gpu: 'none' } })
  return {
    env: { [NATIVE_PACK_DIR_FLAG]: pack, MERCURY_WHISPER_MODEL: model },
    calls: () => existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).length : 0,
    ledger,
    addon: join(pack, 'whisper.cjs'),
  }
}
