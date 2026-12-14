import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { scratchHome } from '../lib/runnerHost.ts'
import { toolVerdicts, type ToolCall } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')
const world = scratchHome('refactor-reports-')
const root = realpathSync(world.cwd)
const program = join(world.home, 'server.cjs')
const events = join(world.home, 'events')
const cases = ['cleared', 'real', 'stays', 'replaced']
const declaration = 'var Receipt = 1'

try {
  writeFileSync(program, String.raw`const { appendFileSync, writeSync } = require('node:fs')
const { fileURLToPath, pathToFileURL } = require('node:url')
const { join, basename, dirname } = require('node:path')
const versions = new Map()
const send = message => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }))
  writeSync(1, 'Content-Length: ' + body.length + '\r\n\r\n')
  writeSync(1, body)
}
const start = { line: 1, character: 0 }
const end = { line: 2, character: 0 }
function publish(uri, text) {
  const diagnostics = text ? [{ range: { start, end }, severity: 1, message: text, source: 'compiler' }] : []
  send({ method:'textDocument/publishDiagnostics', params:{uri, version:versions.get(uri), diagnostics} })
}
let buffer = Buffer.alloc(0)
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer,chunk])
  for (;;) {
    const header = buffer.indexOf('\r\n\r\n')
    if (header === -1) return
    const stop = header + 4 + Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0,header).toString())[1])
    if (buffer.length < stop) return
    const {id,method,params} = JSON.parse(buffer.subarray(header+4,stop).toString())
    buffer = buffer.subarray(stop)
    if (method === 'exit') process.exit(0)
    if (method === 'initialize') { send({id,result:{capabilities:{textDocumentSync:1,renameProvider:true}}}); continue }
    const doc = params?.textDocument
    if (!doc) { if (id !== undefined) send({id,result:null}); continue }
    const file = fileURLToPath(doc.uri), folder = dirname(file), name = basename(folder)
    const target = pathToFileURL(join(folder,'sum.go')).href
    const source = pathToFileURL(join(folder,'money.go')).href
    if (method === 'textDocument/rename') {
      const changes = { [target]: [{range:{start,end:start},newText:'var Receipt = 1\n'}], [source]: [{range:{start,end},newText:''}] }
      send({id,result:{changes}})
    } else if (method === 'textDocument/didOpen') {
      versions.set(doc.uri,doc.version); publish(doc.uri,'')
    } else if (method === 'textDocument/didChange' || method === 'textDocument/didSave') {
      appendFileSync(process.argv[2], name+' '+method.slice('textDocument/'.length)+' '+basename(file)+'\n')
      if (doc.version) versions.set(doc.uri,doc.version)
      if (method === 'textDocument/didSave' && doc.uri === source) {
        const duplicate='Receipt redeclared in this block'
        publish(target,name==='real'?'':duplicate)
        publish(source,'')
        if (name !== 'stays') setTimeout(() => publish(target,name==='cleared'?'':name==='real'?duplicate:'undefined: Total'),60)
      }
    } else if (id !== undefined) send({id,result:null})
  }
})
`)
  const servers = { reports: { command: nodeBinPath(), args: [program, events], extensionToLanguage: { '.go': 'go' } } }
  const rename = (filePath: string, plan?: string): ToolCall => ({ name: 'LspRename', input: { filePath, line: 2, character: 5, newName: 'Total', ...(plan ? { apply: true, plan } : {}) } })
  const rounds: Parameters<typeof toolVerdicts>[0] = [{ calls: [{ name: 'ToolSearch', input: { query: 'select:LspRename' } }] }]
  for (const name of cases) {
    const folder = join(root, name)
    mkdirSync(folder)
    const file = join(folder, 'money.go')
    writeFileSync(file, 'package shop\n' + declaration + '\n')
    writeFileSync(join(folder, 'sum.go'), 'package shop\n')
    rounds.push({ calls: [rename(file)] }, { calls: earlier => {
      const preview = earlier.at(-1)?.[0]?.said ?? ''
      const plan = /plan: "(lsp-[0-9a-f]+)"/.exec(preview)?.[1]
      assert.ok(plan, preview)
      return [rename(file, plan)]
    } })
  }
  const result = await toolVerdicts(rounds, { cwd: root, world, argv: ['--sovereign'], env: { MERCURY_LSP_SERVERS: JSON.stringify(servers) } })
  const log = readFileSync(events, 'utf8').trim().split('\n')
  let failures = 0
  for (const [i, name] of cases.entries()) {
    const response = result[2 * i + 2]![0]!.said
    const operations = log.filter(row => row.startsWith(name + ' ')).slice(-4).map(row => row.slice(name.length + 1))
    assert.equal(readFileSync(join(root, name, 'sum.go'), 'utf8'), 'package shop\n' + declaration + '\n')
    assert.equal(readFileSync(join(root, name, 'money.go'), 'utf8'), 'package shop\n')
    const order = operations.join(',') === 'didChange sum.go,didChange money.go,didSave sum.go,didSave money.go'
    const duplicate = response.includes('Receipt redeclared')
    const expected = name === 'cleared' ? !duplicate && response.includes('Post-apply diagnostics: 0 error(s)') :
      response.includes('Post-apply diagnostics: 1 error(s)') && (name === 'replaced' ? !duplicate && response.includes('undefined: Total') : duplicate)
    if (!order || !expected || response.includes('Not fully checked')) failures++
    console.log((order && expected && !response.includes('Not fully checked') ? '[PASS] ' : '[FAIL] ') + name + ': ' + operations.join(', ') + '\n' + response)
  }
  assert.equal(failures, 0)
} finally {
  removeScratch(world.home)
  removeScratch(world.cwd)
}
