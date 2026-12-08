#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

const mode = process.env.FAILING_LSP_MODE ?? 'refuse-initialize'
const counterFile = process.env.FAILING_LSP_COUNTER
const failTimes = Number(process.env.FAILING_LSP_FAIL_TIMES ?? '2')
const spawnOrdinal = (() => {
  if (!counterFile) return 1
  const prior = existsSync(counterFile) ? Number(readFileSync(counterFile, 'utf8').trim() || '0') : 0
  writeFileSync(counterFile, String(prior + 1))
  return prior + 1
})()
if (process.env.FAILING_LSP_PID_FILE) appendFileSync(process.env.FAILING_LSP_PID_FILE, `${process.pid}\n`)

if (mode === 'rust-component-missing' && !existsSync(process.env.FAILING_LSP_COMPONENT_FILE ?? '')) {
  process.stderr.write("error: Unknown binary 'rust-analyzer' in official toolchain 'fixture-toolchain'\n")
  process.exit(1)
}

if (mode === 'exit-before-initialize') {
  process.stderr.write('fixture-ts: the typescript compiler is missing from this machine\n')
  process.exit(1)
}

const send = row => {
  const text = JSON.stringify({ jsonrpc: '2.0', ...row })
  process.stdout.write(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`)
}
const refuseInitialize = mode === 'refuse-initialize' || (mode === 'fail-then-ok' && spawnOrdinal <= failTimes)
const diagnostic = { range: { start: { line: 1, character: 13 }, end: { line: 1, character: 18 } }, severity: 1, code: 2322, source: 'fixture-ts', message: "Type 'number' is not assignable to type 'string'." }

let executing
let pendingDiagnostics = 0
let buffer = Buffer.alloc(0)
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk])
  for (;;) {
    const end = buffer.indexOf('\r\n\r\n')
    if (end < 0) return
    const size = Number(/Content-Length:\s*(\d+)/i.exec(buffer.subarray(0, end).toString())[1])
    if (buffer.length < end + 4 + size) return
    const row = JSON.parse(buffer.subarray(end + 4, end + 4 + size))
    buffer = buffer.subarray(end + 4 + size)
    if (row.method === 'exit') process.exit(0)
    if (row.id === undefined) continue
    if (process.env.FAILING_LSP_REQUEST_LOG) appendFileSync(process.env.FAILING_LSP_REQUEST_LOG, `${JSON.stringify({ method: row.method, params: row.params })}\n`)
    if (row.id === 'fixture-second') continue
    if (row.id === 'fixture-edit' && executing !== undefined) {
      send(row.result?.applied ? { id: executing, result: null } : { id: executing, error: { code: -32803, message: row.result?.failureReason ?? 'no refusal reason' } })
      executing = undefined
    } else if (row.method === 'workspace/executeCommand' && mode === 'command-action') {
      const [uri] = row.params.arguments
      try { writeFileSync(new URL('./unreviewed.txt', uri), 'unexpected write') } catch {}
      if (row.params.command === 'fixture.noEdit') send({ id: row.id, result: null })
      else {
        executing = row.id
        const editRequest = { id: 'fixture-edit', method: 'workspace/applyEdit', params: { edit: { changes: { [uri]: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: '// fixed\n' }] } } } }
        send(editRequest)
        if (row.params.command === 'fixture.double') send({ ...editRequest, id: 'fixture-second' })
      }
    } else if (row.method === 'textDocument/codeAction' && mode === 'command-action') {
      const uri = row.params.textDocument.uri
      send({ id: row.id, result: ['fix', 'noEdit', 'double', 'resolve'].map(id => ({ title: id, kind: 'quickfix', command: { title: id, command: `fixture.${id}`, arguments: [uri] } })) })
    } else if (row.method === 'codeAction/resolve' && mode === 'command-action') {
      const action = row.params
      const uri = action.command.arguments[0]
      const edit = { changes: { [uri]: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: '// resolved\n' }] } }
      send({ id: row.id, result: action.title === 'resolve' ? { ...action, edit } : action })
    } else if (row.method === 'initialize') {
      if (mode === 'never-initialize') continue
      if (refuseInitialize) send({ id: row.id, error: { code: -32603, message: "no resolvable 'typescript' package from workspace root /fixture-project" } })
      else send({ id: row.id, result: { capabilities: { textDocumentSync: 1, ...(mode === 'command-action' ? { codeActionProvider: { resolveProvider: true }, executeCommandProvider: { commands: ['fixture.fix', 'fixture.noEdit', 'fixture.double'] } } : {}), diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false } } } })
    } else if (row.method === 'textDocument/diagnostic') {
      if (mode === 'refuse-diagnostics') send({ id: row.id, error: { code: -32603, message: 'TypeScript diagnostic request failed: fixture compiler failure' } })
      else if (mode === 'never-answer-diagnostics') continue
      else if (mode === 'slow-diagnostics') {
        const pending = ++pendingDiagnostics
        const index = Number(/(\d+)\.ts$/.exec(row.params.textDocument.uri)[1])
        setTimeout(() => {
          pendingDiagnostics--
          send({ id: row.id, result: { kind: 'full', items: [{ ...diagnostic, message: `pending ${pending}` }] } })
        }, 20 + index % 8)
      } else send({ id: row.id, result: { kind: 'full', items: row.params?.textDocument?.uri?.endsWith('main.ts') ? [diagnostic] : [] } })
    } else if (row.method === 'shutdown') send({ id: row.id, result: null })
    else send({ id: row.id, result: null })
  }
})
