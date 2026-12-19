const [path, language, useGpu, mode] = process.argv.slice(1)
async function decode() {
  const model = await addon.loadModel(path, useGpu === 'true')
  try {
    const { engine } = addon.modelInfo(model)
    if (mode === 'stream') {
      const stream = await addon.openStream(model, { language })
      try {
        for await (const pcm of process.stdin) addon.feedStream(stream, pcm)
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
