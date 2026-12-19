const { createInterface } = require('node:readline')
const [model] = process.argv.slice(1)
const floor = addon.cpuFloor()
if (!floor.met) throw new Error(floor.missing.join(', '))
const id = addon.loadModel(model)
const { dimension } = addon.modelInfo(id)
const input = createInterface({ input: process.stdin })
const close = () => {
  addon.unloadModel(id)
  process.exit(0)
}
input.once('close', close)
let idle = setTimeout(close, 300000)
input.on('line', line => {
  clearTimeout(idle)
  try {
    const { texts, query } = JSON.parse(line)
    const rows = texts.length === 0 ? [] : query ? texts.map(text => addon.embed(id, text, true)) : addon.embedBatch(id, texts, false)
    process.stdout.write(JSON.stringify({ dimension, rows }) + '\n')
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: error.message }) + '\n')
  }
  idle = setTimeout(close, 300000)
})
