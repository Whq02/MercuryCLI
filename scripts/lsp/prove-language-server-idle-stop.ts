#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { removeScratch } from '../lib/removeScratch.ts'

const FIX =
  'builtinTsServer in src/integrations/lsp/builtinServers.ts gives the built-in TypeScript server its idle stop, and armIdleTimer in src/integrations/lsp/LSPServerInstance.ts waits out what is left of the idle time after the last request, not the whole time again'
const TEN_MINUTES_MS = 600_000
const IDLE_MS = 1_500
const repo = resolve(import.meta.dir, '../..')
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'lsp-idle-stop-')))
const home = join(scratch, 'home')
const project = join(scratch, 'project')
const lives = join(scratch, 'lives.log')
const standIn = join(scratch, 'stand-in-server.cjs')
const file = join(project, 'a.zz')
let fail = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  ${cond ? '✓' : '✗'} ${label}${cond ? '' : ` — ${detail} — ${FIX}`}`)
  if (!cond) fail = 1
}
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const msUntil = async (from: number, seen: () => boolean, boundMs: number): Promise<number | null> => {
  while (performance.now() - from < boundMs) {
    if (seen()) return Math.round(performance.now() - from)
    await sleep(10)
  }
  return null
}
const pidsThat = (word: string): number[] =>
  (existsSync(lives) ? readFileSync(lives, 'utf8') : '')
    .split('\n')
    .filter(line => line.startsWith(`${word} `))
    .map(line => Number(line.slice(word.length + 1)))
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

for (const dir of [home, project]) mkdirSync(dir, { recursive: true })
writeFileSync(
  standIn,
  [
    "const fs = require('fs')",
    'const lives = process.argv[2]',
    'const texts = new Map()',
    'let buf = Buffer.alloc(0)',
    "const send = msg => { const body = JSON.stringify(msg); process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body) }",
    "const flagged = uri => (texts.get(uri) || '').includes('FLAG') ? [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } }, severity: 1, source: 'stand-in', message: 'this line is flagged' }] : []",
    "fs.appendFileSync(lives, 'born ' + process.pid + '\\n')",
    "process.stdin.on('end', () => process.exit(0))",
    "process.stdin.on('data', chunk => {",
    '  buf = Buffer.concat([buf, chunk])',
    '  for (;;) {',
    "    const head = buf.indexOf('\\r\\n\\r\\n')",
    '    if (head < 0) return',
    '    const len = Number(/Content-Length: (\\d+)/i.exec(buf.slice(0, head).toString())[1])',
    '    if (buf.length < head + 4 + len) return',
    '    const msg = JSON.parse(buf.slice(head + 4, head + 4 + len).toString())',
    '    buf = buf.slice(head + 4 + len)',
    "    if (msg.method === 'textDocument/didOpen') { texts.set(msg.params.textDocument.uri, msg.params.textDocument.text); fs.appendFileSync(lives, 'opened ' + process.pid + '\\n') }",
    "    if (msg.method === 'textDocument/didChange') texts.set(msg.params.textDocument.uri, msg.params.contentChanges[msg.params.contentChanges.length - 1].text)",
    "    if (msg.method === 'exit') process.exit(0)",
    '    if (msg.id === undefined) continue',
    "    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { textDocumentSync: 1, diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } } } })",
    "    else if (msg.method === 'textDocument/diagnostic') send({ jsonrpc: '2.0', id: msg.id, result: { kind: 'full', items: flagged(msg.params.textDocument.uri) } })",
    "    else send({ jsonrpc: '2.0', id: msg.id, result: null })",
    '  }',
    '})',
    '',
  ].join('\n'),
)
writeFileSync(file, 'FLAG one\n')

process.env.HOME = scratch
process.env.USERPROFILE = scratch
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_LSP_SIDECAR_ENTRY = join(repo, 'src/integrations/lsp/ts-sidecar/entry.ts')
process.env.MERCURY_LSP_SERVERS = JSON.stringify({
  'stand-in': { command: process.execPath, args: [standIn, lives], extensionToLanguage: { '.zz': 'zz' }, idleTimeoutMs: IDLE_MS },
})
for (const lane of ['MERCURY_LSP_CPP', 'MERCURY_LSP_PYTHON', 'MERCURY_LSP_RUFF', 'MERCURY_LSP_WEB']) process.env[lane] = '0'
for (const name of ['MERCURY_LSP', 'MERCURY_BARE']) delete process.env[name]
process.chdir(project)

const { createLSPServerManager } = await import('../../src/integrations/lsp/LSPServerManager.ts')
const manager = createLSPServerManager()
try {
  await manager.initialize()
  const servers = manager.getAllServers()
  const builtIn = servers.get('mercury-ts')
  check(
    'the built-in TypeScript server is given an idle stop of ten minutes',
    builtIn?.config.idleTimeoutMs === TEN_MINUTES_MS,
    JSON.stringify({ configured: [...servers.keys()], idleTimeoutMs: builtIn?.config.idleTimeoutMs ?? null }),
  )

  const server = servers.get('env:stand-in')
  if (server === undefined) throw new Error(`the stand-in server is not among the configured ones: ${[...servers.keys()].join(', ')}`)
  const uri = pathToFileURL(file).href
  const flagsFound = async (): Promise<number | null> =>
    (await manager.sendRequest<{ items?: unknown[] }>(file, 'textDocument/diagnostic', { textDocument: { uri } }))?.items?.length ?? null

  await manager.openFile(file, 'FLAG one\n')
  const firstAnswer = await flagsFound()
  const [first] = pidsThat('born')
  check(
    'a server with an idle stop starts at its first use and answers',
    server.state === 'running' && pidsThat('born').length === 1 && first !== undefined && alive(first) && firstAnswer === 1,
    JSON.stringify({ state: server.state, born: pidsThat('born'), firstAnswer }),
  )

  await sleep(IDLE_MS * 0.3)
  const lastRequest = performance.now()
  await flagsFound()
  const leftRunning = await msUntil(lastRequest, () => server.state !== 'running', IDLE_MS * 3)
  check(
    `it stops one idle time (${IDLE_MS} ms) after its last request: not sooner, though the timer was set before that request, and not a second idle time after the start`,
    leftRunning !== null && leftRunning >= IDLE_MS - 50 && leftRunning <= IDLE_MS * 1.35,
    JSON.stringify({ msFromLastRequestToTheStop: leftRunning, wanted: [IDLE_MS - 50, IDLE_MS * 1.35] }),
  )
  const stopped = await msUntil(lastRequest, () => server.state === 'stopped', IDLE_MS * 4)
  check('once it has stopped its process is gone', stopped !== null && first !== undefined && !alive(first), JSON.stringify({ state: server.state, pid: first ?? null, alive: first !== undefined && alive(first) }))

  await manager.changeAndSaveFile(file, 'plain two\n')
  const secondAnswer = await flagsFound()
  const second = pidsThat('born')[1]
  check(
    'the next write starts a new process, opens the file in it and is answered from the new text',
    server.state === 'running' && pidsThat('born').length === 2 && second !== undefined && second !== first && alive(second) && pidsThat('opened').includes(second) && secondAnswer === 0,
    JSON.stringify({ state: server.state, born: pidsThat('born'), opened: pidsThat('opened'), secondAnswer }),
  )
} finally {
  await manager.shutdown()
  process.chdir(tmpdir())
  removeScratch(scratch)
}

process.exit(fail)
