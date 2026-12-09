#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureCli, withLiveRunner } from '../lib/builtProduct.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { cueListener, fireCue } from '../lib/faultCue.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const SCRATCH = mkdtempSync(join(tmpdir(), 'quit-no-crash-'))

let failures = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${!ok && detail ? ` — ${detail}` : ''}`)
  if (!ok) failures++
}
const section = (title: string): void => console.log(`\n${title}`)

function crashRecords(home: string): string[] {
  try {
    return readdirSync(join(home, 'crashes')).filter(f => f.startsWith('crash-'))
  } catch {
    return []
  }
}
const homeOf = (name: string): string => {
  const home = join(SCRATCH, `${name}-home`)
  mkdirSync(home, { recursive: true })
  return home
}
const preload = (name: string, body: string): string => {
  const path = join(SCRATCH, `${name}.cjs`)
  writeFileSync(path, body)
  return `--require ${path}`
}

const PEER_GONE = `Object.assign(new Error('write EPIPE'), { code: 'EPIPE', errno: -32, syscall: 'write' })`
const ORDINARY = `new Error('boom-in-cleanup')`
const atQuit = (name: string, rejection: string): string => preload(name, `process.on('SIGTERM', () => { void Promise.reject(${rejection}) })\n`)
const LIVE_EPIPE = preload('live-epipe', cueListener(SCRATCH, `() => { void Promise.reject(${PEER_GONE}) }`))

async function quitWith(home: string, nodeOptions: string): Promise<number | null> {
  return withLiveRunner(
    async runner => {
      process.kill(runner.child.pid!, 'SIGTERM')
      return Promise.race([runner.exited, new Promise<null>(resume => setTimeout(() => resume(null), 20_000))])
    },
    { env: { MERCURY_CONFIG_DIR: home, NODE_OPTIONS: nodeOptions } },
  )
}

const SERVER = join(SCRATCH, 'closes-its-stdin.cjs')
writeFileSync(SERVER, [
  "const fs = require('fs')",
  'const marker = process.argv[2]',
  'let buf = Buffer.alloc(0)',
  "const send = msg => { const body = Buffer.from(JSON.stringify(msg)); fs.writeSync(1, 'Content-Length: ' + body.length + '\\r\\n\\r\\n'); fs.writeSync(1, body) }",
  "process.stdin.on('data', chunk => {",
  '  buf = Buffer.concat([buf, chunk])',
  '  for (;;) {',
  "    const head = buf.indexOf('\\r\\n\\r\\n')",
  '    if (head < 0) return',
  '    const len = Number(/Content-Length: (\\d+)/i.exec(buf.slice(0, head).toString())[1])',
  '    if (buf.length < head + 4 + len) return',
  '    const msg = JSON.parse(buf.slice(head + 4, head + 4 + len).toString())',
  '    buf = buf.slice(head + 4 + len)',
  '    if (msg.id === undefined) continue',
  "    if (msg.method === 'initialize') { send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { textDocumentSync: 1, documentSymbolProvider: true } } }); continue }",
  "    send({ jsonrpc: '2.0', id: msg.id, result: msg.method === 'textDocument/documentSymbol' ? [] : null })",
  "    if (msg.method === 'textDocument/documentSymbol') { process.stdin.destroy(); fs.closeSync(0); fs.writeFileSync(marker, 'closed') }",
  '  }',
  '})',
  'setInterval(() => {}, 1000)',
  '',
].join('\n'))

try {
  const quitEpipeHome = homeOf('quit-epipe')
  const quitFaultHome = homeOf('quit-fault')
  const liveHome = homeOf('live-epipe')
  const fieldHome = homeOf('field')
  const work = join(SCRATCH, 'work')
  mkdirSync(work)
  const source = join(work, 'notes.zz')
  writeFileSync(source, 'a file only the stand-in language server reads\n')
  const marker = join(SCRATCH, 'server-closed-its-stdin')
  const servers = { 'closes-its-stdin': { command: nodeBinPath(), args: [SERVER, marker], extensionToLanguage: { '.zz': 'zz' } } }

  const quitBySignal = process.platform !== 'win32'
  if (!quitBySignal) noteProofSkip('quit-files-no-crash (§1 quit roads)', 'POSIX SIGTERM delivery (the shutdown road, exit 143) does not exist for process.kill on Windows')
  const [quitEpipe, quitFault, live, field] = await Promise.all([
    quitBySignal ? quitWith(quitEpipeHome, atQuit('quit-epipe', PEER_GONE)) : null,
    quitBySignal ? quitWith(quitFaultHome, atQuit('quit-fault', ORDINARY)) : null,
    withLiveRunner(
      async runner => {
        await fireCue(SCRATCH, runner.child.pid!)
        for (const deadline = Date.now() + 10_000; crashRecords(liveHome).length === 0 && Date.now() < deadline; ) await new Promise(resume => setTimeout(resume, 50))
        return runner.child.exitCode
      },
      { env: { MERCURY_CONFIG_DIR: liveHome, NODE_OPTIONS: LIVE_EPIPE } },
    ),
    fixtureCli(
      [{ kind: 'tool_use', id: 'toolu_symbols', name: 'LspRead', input: { operation: 'documentSymbol', filePath: source } }, { kind: 'text', text: 'The symbols were read.' }],
      ['run', '--sovereign', 'list the symbols of notes.zz'],
      { env: { MERCURY_CONFIG_DIR: fieldHome, MERCURY_LSP_SERVERS: JSON.stringify(servers) } },
    ),
  ])

  section('§1 a peer that closed its pipe during a requested shutdown is not a crash')
  if (quitBySignal) {
    check('a session told to quit ends through the shutdown road', quitEpipe === 143, `status=${String(quitEpipe)} — gracefulShutdown in src/platform/processes/gracefulShutdown.ts must finish and exit 143 on SIGTERM when a broken-pipe rejection lands during it`)
    const epipeRecords = crashRecords(quitEpipeHome)
    check('a broken-pipe rejection raised during that shutdown files NO crash record', epipeRecords.length === 0, epipeRecords.join(', ') + ' — the unhandled-rejection handler in setupGracefulShutdown (src/platform/processes/gracefulShutdown.ts, the isShuttingDown and isPeerGoneWriteError branch) must skip the crash report for a peer-gone write error during shutdown')
    check('control: a session told to quit with an ordinary rejection in flight also ends through the shutdown road', quitFault === 143, `status=${String(quitFault)} — gracefulShutdown in src/platform/processes/gracefulShutdown.ts must exit 143 on SIGTERM even when an ordinary rejection lands during it`)
    const faultRecords = crashRecords(quitFaultHome)
    check('control: an ordinary rejection during shutdown still files its record (forensics kept)', faultRecords.length === 1 && faultRecords[0]!.includes('unhandled-rejection'), faultRecords.join(', ') + ' — the unhandled-rejection handler in setupGracefulShutdown (src/platform/processes/gracefulShutdown.ts) must still persist one crash report for a rejection that is not a peer-gone write error, even during shutdown')
    check('control: …carrying the real error', faultRecords[0] !== undefined && readFileSync(join(quitFaultHome, 'crashes', faultRecords[0]), 'utf8').includes('boom-in-cleanup'), 'the crash report persisted by the unhandled-rejection handler in src/platform/processes/gracefulShutdown.ts must carry the rejected error text')
  }
  const liveRecords = crashRecords(liveHome)
  check('control: the same broken pipe OUTSIDE a shutdown still files its record, and the session lives on', live === null && liveRecords.length === 1 && liveRecords[0]!.includes('unhandled-rejection'), `exit ${String(live)} · ${liveRecords.join(', ')} — the peer-gone skip in the unhandled-rejection handler of src/platform/processes/gracefulShutdown.ts must apply only while isShuttingDown() is true`)

  section("§2 the field's shape: a run that used a language server quits after that server closed its stdin")
  check('the language server answered and then closed its stdin before the quit', existsSync(marker), `the stand-in server never closed its stdin: the run did not start it for notes.zz through MERCURY_LSP_SERVERS · exit ${field.status} ${field.stderr.slice(-300)}`)
  check('the run answers and exits 0', field.status === 0 && field.stdout.includes('The symbols were read.'), `status=${String(field.status)} ${field.stderr.slice(-600)} — gracefulShutdown in src/platform/processes/gracefulShutdown.ts must exit 0 when client.stop (src/integrations/lsp/LSPClient.ts) meets an already closed server pipe`)
  const fieldRecords = crashRecords(fieldHome)
  check('no crash record: the write EPIPE to the gone language server is not a crash', fieldRecords.length === 0, fieldRecords.map(f => `${f}: ${readFileSync(join(fieldHome, 'crashes', f), 'utf8').slice(0, 200)}`).join(' | ') + ' — the write EPIPE to the gone server must be skipped by the shutdown branch of the unhandled-rejection handler in src/platform/processes/gracefulShutdown.ts (isPeerGoneWriteError), or LSPClient.ts must not let it escape')
} finally {
  removeScratch(SCRATCH)
}

console.log(failures === 0 ? '\nprove-quit-files-no-crash: all green' : `\nprove-quit-files-no-crash: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
