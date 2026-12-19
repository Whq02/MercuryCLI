const [path, language, useGpu, mode] = process.argv.slice(1)
async function decode() {
  const model = await addon.loadModel(path, useGpu === 'true')
  try {
    const { engine } = addon.modelInfo(model)
    if (mode === 'stream') {
      const stream = await addon.openStream(model, { language })
      try {
        let tail
        for await (const chunk of process.stdin) {
          const pcm = tail ? Buffer.concat([tail, chunk]) : chunk
          const length = pcm.length - pcm.length % 2
          if (length) addon.feedStream(stream, pcm.subarray(0, length))
          tail = length === pcm.length ? null : pcm.subarray(length)
        }
        return { engine, ...await addon.finishStream(stream) }
      } catch (error) {
        addon.cancelStream(stream)
        throw error
      }
    }
    const pcm = require('node:fs').readFileSync(0)
    const heard = await addon.transcribe(model, pcm, { language })
    return mode === 'clip' ? { text: heard.text } : { engine, ...heard }
  } finally {
    addon.unloadModel(model)
  }
}
decode().then(
  answer => process.stdout.write(JSON.stringify(answer), () => process.exit(0)),
  error => process.stderr.write(String(error?.message || error).split('\n')[0], () => process.exit(2)),
)
