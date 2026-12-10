import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { anthropicReply, holdOpen, openCloudBox, rowsOf, until } from './cloudBox.ts'

const MODEL = 'claude-opus-4-8'
const GO = `/tmp/cloud-relay-cuts-go-${process.pid}`

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

type Held = { label: string; trickled: number; closedAt?: number }
const held: Held[] = []
const holding = (label: string): Held | undefined => held.find(call => call.label === label)
const holdUp = (response: ServerResponse, label: string, model: string): void => {
  const call: Held = { label, trickled: 0 }
  held.push(call)
  const event = (name: string, data: unknown): boolean => response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  event('message_start', { type: 'message_start', message: { id: `msg_${label}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1200, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } })
  event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  const trickle = setInterval(() => {
    event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'still thinking ' } })
    call.trickled++
  }, 500)
  response.on('close', () => {
    clearInterval(trickle)
    call.closedAt = Date.now()
  })
}

let agentCalls = 0
const provider = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', () => {
    if (!(request.url ?? '').startsWith('/v1/messages')) return void response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    const asked = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; stream?: boolean; messages: unknown[] }
    const label = /PROOF:hold-([a-z-]+)/.exec(JSON.stringify(asked.messages))?.[1]
    if (label !== undefined) return holdUp(response, label, asked.model)
    if (agentCalls++ === 0) return anthropicReply(response, asked.stream === true, { model: asked.model, usage: { input_tokens: 1200, output_tokens: 30 }, shell: holdOpen(GO) })
    holdUp(response, 'agent', asked.model)
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))

const CLIENT = `
const http = require('node:http')
const net = require('node:net')
const fs = require('node:fs')
const { socketPath, capability, body, out, read } = JSON.parse(Buffer.from(process.argv[1], 'base64').toString('utf8'))
const said = words => { if (!fs.existsSync(out)) fs.writeFileSync(out, words) }
if (read) {
  const request = http.request({ socketPath, path: '/v1/call', method: 'POST', agent: false, headers: { authorization: 'Bearer ' + capability, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, response => {
    response.resume()
    response.on('end', () => said('ended ' + response.statusCode))
    response.on('close', () => said(response.complete ? 'ended ' + response.statusCode : 'cut'))
  })
  request.on('error', error => said('error ' + (error.code || error.message)))
  request.end(body)
} else {
  const socket = net.connect(socketPath, () => {
    socket.write('POST /v1/call HTTP/1.1\\r\\nhost: relay\\r\\nauthorization: Bearer ' + capability + '\\r\\ncontent-type: application/json\\r\\ncontent-length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body)
    socket.pause()
  })
  socket.on('error', () => {})
  setInterval(() => {}, 60000)
}
`

const relayCarriers = (workdir: string): number[] => {
  const socket = `${workdir}/relay.sock`
  const rows = process.platform === 'win32'
    ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter "Name='ssh.exe'" | ForEach-Object { "$($_.ProcessId) $($_.CommandLine -replace '[\\r\\n]+', ' ')" }; exit 0`], { encoding: 'utf8' })
    : execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' })
  return rows.split(/\r?\n/).map(row => row.trim()).filter(row => row.includes(socket) && (row.includes('node:net') || row.includes(' -R '))).map(row => Number(row.split(' ')[0]))
}

const box = openCloudBox('cloud relay cuts', { ANTHROPIC_API_KEY: 'proof-key-relay-cuts-not-a-real-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${(provider.address() as { port: number }).port}` })
const run = box.agent(['--model-budget', '20', '--model', MODEL], 'Wait.')
let running = true
void run.ended.then(() => { running = false })
try {
  await until('the runner to start', () => rowsOf(run, 'started').length > 0, 600_000)
  const runner = String(rowsOf(run, 'started')[0]!.runner)
  await until('the agent to wait in its shell', () => rowsOf(run, 'agent').some(row => (row.row as { type?: string } | undefined)?.type === 'tool_call'))
  const record = (kind: 'json' | 'relay'): Record<string, unknown> => JSON.parse(readFileSync(join(box.work, 'config', 'host', 'runners', `${runner}.${kind}`), 'utf8')) as Record<string, unknown>
  const workdir = String(record('json').workdir)
  const capability = String(record('relay').capability)
  const node = 'node=$(ls -d "$HOME"/.cache/mercury-runner/node-*/ | head -n 1)'
  const launch = async (label: string, body: string, read = true): Promise<string> => {
    const out = `${workdir}/client-${label}.said`
    const job = Buffer.from(JSON.stringify({ socketPath: `${workdir}/relay.sock`, capability, body, out, read })).toString('base64')
    await box.sh(`${node}; LD_LIBRARY_PATH="\${node}lib" nohup "\${node}bin/node" -e '${CLIENT.replaceAll("'", `'\\''`)}' ${job} proof-relay-client-${label} </dev/null >/dev/null 2>&1 &`)
    return out
  }
  const startClient = async (label: string, read = true): Promise<string> => {
    const out = await launch(label, box.call(MODEL, [{ type: 'text', text: `PROOF:hold-${label}` }]), read)
    await until(`the ${label} call to reach the provider`, () => holding(label) !== undefined, 60_000)
    return out
  }
  const clientSaid = async (out: string, ms: number): Promise<string> => {
    const end = Date.now() + ms
    for (;;) {
      const said = (await box.sh(`cat ${out} 2>/dev/null; true`)).trim()
      if (said !== '' || Date.now() > end) return said
      await new Promise(wait => setTimeout(wait, 1000))
    }
  }
  const closedWithin = async (label: string, ms: number): Promise<number | undefined> => {
    const call = holding(label)!
    const cutAt = Date.now()
    await until(`the ${label} call's upstream request to close`, () => call.closedAt !== undefined, ms).catch(() => undefined)
    return call.closedAt === undefined ? undefined : call.closedAt - cutAt
  }

  await startClient('client', false)
  await until('the held call to stream to the client', () => holding('client')!.trickled >= 3, 20_000)
  await box.sh('pkill -9 -f proof-relay-client-[c]lient; true')
  const clientClosedMs = await closedWithin('client', 20_000)
  check('a runner-side client killed mid-call, with the relay\'s reply unread in its socket so the close is a reset, stops the paid model call it started: the upstream request closes', clientClosedMs !== undefined, { clientClosedMs, held })

  const sshOut = await startClient('ssh')
  const carriers = relayCarriers(workdir)
  for (const pid of carriers) process.kill(pid, 'SIGKILL')
  const sshClosedMs = await closedWithin('ssh', 20_000)
  const sshSaid = await clientSaid(sshOut, 20_000)
  check('killing the ssh that carries the relay mid-call stops the paid model call (the upstream request closes), and the runner-side client hears its call end instead of hanging', carriers.length === 1 && sshClosedMs !== undefined && /^(cut|error )/.test(sshSaid), { carriers, sshClosedMs, sshSaid })
  await until('the follower to reconnect', () => rowsOf(run, 'reconnecting').length > 0, 60_000).catch(() => undefined)
  let reached = ''
  for (let tries = 0; tries < 30 && reached !== 'ended 400'; tries++) {
    reached = await clientSaid(await launch(`probe-${tries}`, 'not a model call'), 20_000)
    if (reached !== 'ended 400') await new Promise(wait => setTimeout(wait, 3000))
  }
  check('the follower reconnects and opens the relay again: a later caller on the runner reaches it', rowsOf(run, 'reconnecting').length > 0 && reached === 'ended 400' && relayCarriers(workdir).length === 1, { reconnecting: rowsOf(run, 'reconnecting'), reached, carriers: relayCarriers(workdir) })

  await box.sh(`touch ${GO}`)
  await until('the agent\'s own next call to reach the provider', () => holding('agent') !== undefined, 120_000).catch(() => undefined)
  await box.sh(`kill -9 -"$(cat ${workdir}/group-agent-run)"; true`)
  const agentClosedMs = holding('agent') === undefined ? undefined : await closedWithin('agent', 20_000)
  const ended = await Promise.race([run.ended, new Promise<null>(done => setTimeout(() => done(null), 120_000))])
  check('an agent killed mid-call on the runner stops its paid model call (the upstream request closes), and the run ends with a finished row', agentClosedMs !== undefined && ended !== null && rowsOf(ended, 'finished').length === 1, { agentClosedMs, ended: ended === null ? 'still running' : { code: ended.code, tail: ended.rows.slice(-3), err: ended.err.slice(-400) } })
} finally {
  if (running) {
    process.kill(run.pid, 'SIGKILL')
    await run.ended
  }
  provider.closeAllConnections()
  provider.close()
  await box.sh(`pkill -9 -f proof-relay-[c]lient-; rm -f ${GO}; true`).catch(() => undefined)
  box.close()
}

console.log(failures === 0 ? '✅ cloud relay cuts: a model call the relay carries stops upstream when its client, the agent or the ssh carrying the relay dies, and the follower opens the relay again' : `❌ cloud relay cuts: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
