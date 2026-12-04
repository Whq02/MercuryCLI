#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const [mode = 'answers', starts] = process.argv.slice(2)
if (mode === 'lists') {
  let named = ''
  try {
    named = readFileSync(starts, 'utf8')
  } catch {
    process.exit(3)
  }
  await new Promise(resolve => process.stdout.write(named, resolve))
  process.exit(0)
}
if (starts) appendFileSync(starts, `${process.pid}\n`)
if (mode === 'exits') process.exit(3)

const texts = new Map()
const told = []
const unsettled = []
const held = new Map()
let asks = 0
let buffer = Buffer.alloc(0)

function send(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8')
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`)
  process.stdout.write(body)
}

function settle() {
  const events = new Map()
  for (const { uri, type } of unsettled.splice(0)) {
    const event = events.get(uri) ?? { made: false, changed: false, gone: false }
    if (type === 1 && event.gone) Object.assign(event, { gone: false, changed: true })
    else if (type === 1) event.made = true
    else if (type === 2) event.changed ||= !event.made
    else if (event.made) event.made = false
    else Object.assign(event, { changed: false, gone: true })
    events.set(uri, event)
  }
  for (const [uri, event] of events) if (event.changed || event.gone) held.delete(uri)
}

function declarationUnder(home) {
  const uri = `${home}/index.d.ts`
  if (!held.has(uri)) {
    try {
      held.set(uri, readFileSync(fileURLToPath(uri), 'utf8'))
    } catch {
      held.set(uri, null)
    }
  }
  return held.get(uri)
}

function onMessage(msg) {
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { positionEncoding: mode === 'utf8' ? 'utf-8' : 'utf-16', diagnosticProvider: {} }, serverInfo: { name: 'fake-ts7', version: '7.9.9' } } })
    return
  }
  if (msg.method === 'textDocument/didOpen') texts.set(msg.params.textDocument.uri, msg.params.textDocument.text)
  if (msg.method === 'textDocument/didChange') texts.set(msg.params.textDocument.uri, msg.params.contentChanges.at(-1).text)
  if (msg.method === 'textDocument/didClose') texts.delete(msg.params.textDocument.uri)
  if (msg.method === 'workspace/didChangeWatchedFiles') {
    told.push(msg.params.changes)
    unsettled.push(...msg.params.changes)
  }
  if (msg.method !== 'textDocument/diagnostic' || mode === 'silent') return
  settle()
  const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }
  const withheld = (process.env.FAKE_TS7_WITHHELD ?? '').split(',').filter(name => name !== '' && process.env[name] !== undefined)
  asks++
  const seen = { text: texts.get(msg.params.textDocument.uri) ?? null, marker: process.env.FAKE_TS7_MARKER ?? null, withheld, told, asks }
  const wanted = /from (['"])([^'"]+)\1/.exec(seen.text ?? '')
  const home = wanted && wanted[2] !== 'broken' ? told.flat().find(change => change.type === 1 && change.uri.endsWith(`/node_modules/${wanted[2]}`)) : undefined
  if (mode === 'missing' && home) seen.declaration = declarationUnder(home.uri)
  if (mode === 'missing' && wanted && !home) {
    const from = wanted.index + 5
    send({ jsonrpc: '2.0', id: msg.id, result: { kind: 'full', items: [{ range: { start: { line: 0, character: from }, end: { line: 0, character: from + wanted[2].length + 2 } }, severity: 1, code: 2307, source: 'fake', message: JSON.stringify(seen) }] } })
    return
  }
  send({
    jsonrpc: '2.0',
    id: msg.id,
    result: {
      kind: 'full',
      items: [
        { range, severity: 1, code: 7999, source: 'fake', message: JSON.stringify(seen) },
        { range, severity: 4, code: 6133, source: 'fake', message: 'a hint' },
      ],
    },
  })
}

process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk])
  for (;;) {
    const headerEnd = buffer.indexOf('\r\n\r\n')
    if (headerEnd === -1) return
    const length = Number(/content-length:\s*(\d+)/i.exec(buffer.subarray(0, headerEnd).toString('ascii'))?.[1] ?? '0')
    if (buffer.length < headerEnd + 4 + length) return
    const body = buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString('utf8')
    buffer = buffer.subarray(headerEnd + 4 + length)
    onMessage(JSON.parse(body))
  }
})
process.stdin.on('end', () => process.exit(0))
