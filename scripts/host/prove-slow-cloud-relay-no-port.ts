import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { anthropicReply, openCloudBox, rowsOf, until } from './cloudBox.ts'

const MODEL = 'claude-opus-4-8'
const MARK = `/tmp/cloud-relay-no-port-${process.pid}`

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const listeningPorts = (pid: number): string[] => {
  const said = process.platform === 'win32'
    ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Get-NetTCPConnection -State Listen -OwningProcess ${pid} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.LocalAddress):$($_.LocalPort)" }; exit 0`], { encoding: 'utf8' })
    : execFileSync('sh', ['-c', `lsof -nP -a -p ${pid} -iTCP -sTCP:LISTEN -Fn 2>/dev/null | sed -n 's/^n//p'; true`], { encoding: 'utf8' })
  return said.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

const asked: string[] = []
let held = true
const provider = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', async () => {
    if (!(request.url ?? '').startsWith('/v1/messages')) return void response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    const body = Buffer.concat(chunks).toString('utf8')
    asked.push(body)
    while (held) await new Promise(resume => setTimeout(resume, 100))
    const { model, stream } = JSON.parse(body) as { model: string; stream?: boolean }
    anthropicReply(response, stream === true, { model, usage: { input_tokens: 1200, output_tokens: 30 }, ...(asked.length === 1 ? { shell: `echo relayed > ${MARK}` } : {}) })
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))

const box = openCloudBox('cloud relay no port', { ANTHROPIC_API_KEY: 'proof-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${(provider.address() as { port: number }).port}` })
try {
  const run = box.agent(['--model-budget', '5', '--model', MODEL], 'Say the word.')
  const first = await Promise.race([until('the runner\'s first model call to reach this computer', () => asked.length > 0, 600_000).then(() => 'asked' as const), run.ended.then(() => 'ended' as const)])
  const ports = first === 'asked' ? listeningPorts(run.pid) : null
  held = false
  const ended = await run.ended
  check('while the runner\'s model call is held on this computer, the CLI that carries it listens on no TCP port', ports !== null && ports.length === 0, ports ?? { noCallArrived: ended.rows.slice(-3) })
  check('the call came through the relay and the agent finished its work on the runner (exit 0, finished completed)', ended.code === 0 && rowsOf(ended, 'finished').some(row => row.reason === 'completed') && asked.length >= 2, { code: ended.code, requests: asked.length, rows: ended.rows.slice(-4), err: ended.err.slice(-600) })
  check('the shell command the relayed reply asked for ran on the runner', (await box.sh(`cat ${MARK} 2>/dev/null; rm -f ${MARK}; true`)).trim() === 'relayed', MARK)
} finally {
  held = false
  provider.closeAllConnections()
  provider.close()
  box.close()
}

console.log(failures === 0 ? '✅ cloud relay no port: the model relay carries the runner\'s calls with no TCP port open on this computer' : `❌ cloud relay no port: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
