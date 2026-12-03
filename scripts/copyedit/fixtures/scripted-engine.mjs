#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'

const args = process.argv.slice(2)
const after = name => {
  const at = args.indexOf(name)
  return at < 0 ? undefined : args[at + 1]
}
const old = args.includes('--old-build')
if (args.includes('--version')) {
  console.error(old ? 'version: 0.5.0 (build 11146, commit 7fe450e19)' : 'version: 0.7.0-dev (build 1, commit 184f653)')
  process.exit(0)
}
const capture = after('--capture')
const script = after('--script')
const port = Number(after('--port'))
appendFileSync(capture, JSON.stringify({ started: args, pid: process.pid }) + '\n')
if (old) {
  console.error("llama_model_load: error loading model: error loading model architecture: unknown model architecture: 'gemma4'")
  process.exit(1)
}
let served = 0
let scripted = ''
const server = createServer((req, res) => {
  res.setHeader('content-type', 'application/json')
  if (req.url === '/health') {
    res.end('{"status":"ok"}')
    return
  }
  if (req.url === '/props') {
    res.end(JSON.stringify({ model_path: args.includes('--other-model') ? '/another/model.gguf' : after('-m') }))
    return
  }
  let body = ''
  req.on('data', chunk => {
    body += chunk
  })
  req.on('end', () => {
    const asked = JSON.parse(body)
    appendFileSync(capture, JSON.stringify({ path: req.url, body: asked }) + '\n')
    if (req.url === '/tokenize') {
      res.end(JSON.stringify({ tokens: String(asked.content ?? '').split(/\s+/).filter(Boolean).map((_, at) => at) }))
      return
    }
    const text = readFileSync(script, 'utf8')
    if (text !== scripted) served = 0
    scripted = text
    const replies = JSON.parse(text)
    const sent = String(asked.prompt ?? '')
    const reply = args.includes('--echo') ? sent.slice(sent.indexOf('unchanged.\n\n') + 'unchanged.\n\n'.length, sent.lastIndexOf('\n\n### Rewritten:')) : replies[Math.min(served, replies.length - 1)]
    served++
    res.end(JSON.stringify(typeof reply === 'string' ? { content: reply, stop_type: 'eos' } : reply))
  })
})
server.listen(port, '127.0.0.1')
process.on('SIGTERM', () => {
  appendFileSync(capture, JSON.stringify({ stopped: true }) + '\n')
  setTimeout(() => process.exit(0), Number(after('--slow-stop') ?? 200))
})
