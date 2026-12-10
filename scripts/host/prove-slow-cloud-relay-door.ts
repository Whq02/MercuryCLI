import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, join } from 'node:path'
import { WebSocketServer } from 'ws'
import { anthropicReply, holdOpen, openCloudBox, proofMark, rowsOf, until } from './cloudBox.ts'

const CLAUDE = 'claude-opus-4-8'
const GPT = 'gpt-5.5'
const TOKEN = `canary-bearer-token-${randomUUID()}`
const KEY = `canary-api-key-${randomUUID()}`
const GO = proofMark('go')

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const carried: Record<string, (string | undefined)[]> = { messages: [], responses: [], socket: [] }
let agentCalls = 0
let keyOverHttp = 0
const provider = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', () => {
    const path = request.url ?? ''
    const echoed = `authorization: ${request.headers.authorization}`
    if (request.headers.authorization === `Bearer ${KEY}`) keyOverHttp++
    if (path.startsWith('/v1/responses')) {
      carried.responses!.push(request.headers.authorization)
      return void response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { type: 'invalid_request_error', code: 'proof_refusal', message: `The request was refused; it carried ${echoed}` } }))
    }
    if (!path.startsWith('/v1/messages')) return void response.writeHead(404).end()
    carried.messages!.push(request.headers.authorization)
    const asked = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; stream?: boolean; messages: unknown[] }
    const proof = /PROOF:(echo-in-an-error|echo-in-a-row)/.exec(JSON.stringify(asked.messages))?.[1]
    if (proof === 'echo-in-an-error') return void response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: `The request was refused; it carried ${echoed}` } }))
    const usage = { input_tokens: 1200, output_tokens: 30 }
    if (proof === 'echo-in-a-row') return anthropicReply(response, asked.stream === true, { model: asked.model, usage, text: `You sent ${echoed}` })
    anthropicReply(response, asked.stream === true, { model: asked.model, usage, text: `You sent ${echoed}`, ...(agentCalls++ === 0 ? { shell: holdOpen(GO) } : {}) })
  })
})
new WebSocketServer({ server: provider }).on('connection', (socket, request) => {
  carried.socket!.push(request.headers.authorization)
  socket.on('message', asked => {
    if (!String(asked).includes('PROOF:echo-over-the-socket')) return socket.close(1011)
    const said = `You sent authorization: ${request.headers.authorization}`
    for (const event of [
      { type: 'response.created', response: { id: 'resp_proof' } },
      { type: 'response.output_text.delta', delta: said },
      { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: said }] } },
      { type: 'response.completed', response: { id: 'resp_proof', usage: { input_tokens: 1200, output_tokens: 30, input_tokens_details: { cached_tokens: 0 } } } },
    ]) socket.send(JSON.stringify(event))
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))
const address = `http://127.0.0.1:${(provider.address() as { port: number }).port}`

const box = openCloudBox('cloud relay door', { ANTHROPIC_AUTH_TOKEN: TOKEN, ANTHROPIC_BASE_URL: address, OPENAI_API_KEY: KEY, MERCURY_OPENAI_API_BASE: `${address}/v1`, MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1' }, { routing: { openai: { transport: 'websocket' } } })
try {
  const run = box.agent(['--model-budget', '20', '--model', CLAUDE, '--also-model', GPT], 'Wait for the proof.')
  const runner = await run.runner()
  await until('the agent to wait in its shell', () => rowsOf(run, 'agent').some(row => (row.row as { type?: string } | undefined)?.type === 'tool_call'))
  const asks = (model: string, proof: string): string => box.call(model, [{ type: 'text', text: `PROOF:${proof}` }])
  const clean = (text: string): boolean => !text.includes(TOKEN) && !text.includes(KEY)

  const [socketed] = await box.asRunner(runner, [asks(GPT, 'echo-over-the-socket')])
  check('the first OpenAI call of this relay rides a WebSocket whole, with no model listing asked for, so no HTTP request has carried the API key: the reply that echoes the handshake\'s Authorization reaches the runner with the key struck', socketed?.status === 200 && clean(socketed.text) && socketed.text.includes('authorization: [redacted]') && carried.socket!.includes(`Bearer ${KEY}`) && keyOverHttp === 0, { status: socketed?.status, keyOverHttp, carried, text: socketed?.text.slice(-700) })

  const [refused, streamed, responses] = await box.asRunner(runner, [asks(CLAUDE, 'echo-in-an-error'), asks(CLAUDE, 'echo-in-a-row'), asks(GPT, 'echo-in-an-error')])
  check('a provider that puts the Authorization header it was sent into a 400 error body: the frames the runner reads carry the refusal with the bearer token struck', refused?.status === 200 && clean(refused.text) && refused.text.includes('authorization: [redacted]') && carried.messages!.includes(`Bearer ${TOKEN}`), { status: refused?.status, text: refused?.text.slice(0, 900), carried })
  check('the same header put into a stream row: the delta, the settled row and its revision all reach the runner with the token struck', streamed?.status === 200 && clean(streamed.text) && streamed.text.split('authorization: [redacted]').length - 1 >= 3, { status: streamed?.status, text: streamed?.text.slice(0, 900) })
  check('on the Responses road, where the credential is an API key: the 400 that echoes it reaches the runner with the key struck', responses?.status === 200 && clean(responses.text) && responses.text.includes('authorization: [redacted]') && carried.responses!.includes(`Bearer ${KEY}`), { status: responses?.status, text: responses?.text.slice(0, 900), carried })

  const projects = join(box.work, 'config', 'projects')
  const captures = (): string[] => existsSync(projects) ? readdirSync(projects, { recursive: true, encoding: 'utf8' }).filter(name => /^openai-\d{3}-.*\.json$/.test(basename(name))) : []
  const told = (responses?.frames.find(frame => (frame.yield as { isApiErrorMessage?: boolean } | undefined)?.isApiErrorMessage === true)?.yield as { message: { content: { text: string }[] } } | undefined)?.message.content[0]?.text
  check('that 400 on the Responses road tells the runner the provider\'s words and nothing of this computer: no folder under it, no session, no capture named, and no capture file is written here', told === 'API Error: OpenAI stream failed (openai-proof_refusal) — The request was refused; it carried authorization: [redacted]' && !responses!.text.includes(box.work) && captures().length === 0, { told, captures: captures() })

  const own = await box.mercury('run', '--model', GPT, 'PROOF:echo-in-an-error')
  const named = /\(request captured: (.+\.json)\)/.exec(own.stderr)?.[1]
  const captured = named !== undefined && existsSync(named) ? JSON.parse(readFileSync(named, 'utf8')) as { status?: number; headers?: Record<string, string>; request?: { model?: string } } : undefined
  check('the same 400 in an ordinary session on this computer is captured as before: its words name the one capture file, which holds the rejected request with its Authorization masked', own.status === 1 && named !== undefined && named.includes(projects) && captures().length === 1 && captured?.status === 400 && captured.request?.model === GPT && captured.headers?.authorization === 'Bearer ***' && !readFileSync(named, 'utf8').includes(KEY), { status: own.status, err: own.stderr.slice(-700), captures: captures(), captured: JSON.stringify(captured).slice(0, 500) })

  const onTheBox = await box.sh(`grep -rl -s -F -e '${TOKEN}' -e '${KEY}' /home/ci /tmp; true`)
  await box.sh(`touch ${GO}`)
  const ended = await run.ended
  const said = JSON.stringify(rowsOf(ended, 'agent'))
  check('the agent itself, whose provider echoes the header into its tool call and its last reply: no file on the box holds the token or the key while it runs, and its rows show both with the token struck', ended.code === 0 && ended.stray.length === 0 && onTheBox.trim() === '' && clean(JSON.stringify(ended.rows)) && said.split('authorization: [redacted]').length - 1 >= 2, { code: ended.code, stray: ended.stray, onTheBox, said: said.slice(-600), err: ended.err.slice(-400) })
} finally {
  provider.closeAllConnections()
  provider.close()
  await box.close()
}

console.log(failures === 0 ? '✅ cloud relay door: a credential a provider echoes never reaches the runner, and a rejected relayed request is neither captured on this computer nor told where' : `❌ cloud relay door: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
