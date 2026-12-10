import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { anthropicReply, holdOpen, openCloudBox, proofMark, rowsOf, until } from './cloudBox.ts'

const MODEL = 'claude-opus-4-8'
const GO = proofMark('go')
const RUNNING = proofMark('running')
const AGENT_UMASK = proofMark('agent-umask')

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1800)}`}`)
}

const shells: string[] = []
const provider = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', () => {
    if (!(request.url ?? '').startsWith('/v1/messages')) return void response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    const asked = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; stream?: boolean }
    const shell = shells.shift()
    anthropicReply(response, asked.stream === true, { model: asked.model, usage: { input_tokens: 1200, output_tokens: 30 }, ...(shell === undefined ? {} : { shell }) })
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))

const box = openCloudBox('cloud login umask', { ANTHROPIC_API_KEY: 'proof-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${(provider.address() as { port: number }).port}` })
try {
  const asRoot = (script: string): string => execFileSync('docker', ['exec', box.container, 'sh', '-c', script], { encoding: 'utf8' }).trim()
  const asOther = (script: string): string => asRoot(`su other -s /bin/sh -c '${script}' 2>&1; true`)
  asRoot('useradd --create-home other; usermod -c umask=027 ci; chmod 755 /home/ci; echo "session optional pam_umask.so" >> /etc/pam.d/sshd')

  const ran = box.mercury('cloud', 'ci', '--target', 'box:proof', '--runtime', 'bare-ssh', '--', 'sh', '-c', `echo "umask=$(umask)"; : > made; echo "made=$(stat -c %a made) tracked=$(stat -c %a README.md)"; echo "here=$PWD cache=$XDG_CACHE_HOME"; touch ${RUNNING}; ${holdOpen(GO)}`)
  await until('the command to be running', () => asRoot(`ls ${RUNNING} 2>/dev/null || true`) !== '', 60_000)
  const folder = asRoot('ls -d /tmp/mercury-run-*')
  const modes = asRoot(`stat -c %a ${folder} ${folder}/repo ${folder}/shard-0 /home/ci/.cache/mercury-ci/* | tr '\\n' ' '`)
  const tried = [asOther(`ls ${folder}`), asOther(`cat ${folder}/shard-0/README.md`), asOther(`cat ${folder}/repo/README.md`), asOther('ls /home/ci/.cache/mercury-ci/*')]
  asRoot(`touch ${GO}; chmod 666 ${GO}`)
  const ended = await ran
  const said = ended.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as { type: string; text?: string }).filter(row => row.type === 'log').map(row => row.text).join('')
  check('a cloud ci command runs under the umask the machine\'s login shell gives, here 027, the file it makes and the files of the commit as a checkout there would have them', ended.status === 0 && said.includes('umask=0027\n') && said.includes('made=640 tracked=640\n'), { code: ended.status, said, err: ended.stderr.slice(-300) })
  check('Mercury\'s own folders stay closed by their own modes: the run folder, the commit, the command\'s copy and the cache folder are 700, and a second account on the machine can list or read none of them', modes === '700 700 700 700' && tried.every(answer => answer.includes('Permission denied')), { modes, tried })

  asRoot(`rm -f ${GO} ${RUNNING}`)
  shells.push(`umask > ${AGENT_UMASK}; : > made-by-agent; stat -c %a made-by-agent >> ${AGENT_UMASK}`)
  const agent = await box.agent(['--model-budget', '5', '--model', MODEL], 'Say the word.').ended
  check('an agent\'s own commands on a runner run under that umask too', agent.code === 0 && rowsOf(agent, 'finished').some(row => row.reason === 'completed') && asRoot('cat /tmp/agent-umask') === '0027\n640'.trim(), { code: agent.code, told: asRoot('cat /tmp/agent-umask 2>&1 || true'), err: agent.err.slice(-300) })
} finally {
  provider.closeAllConnections()
  provider.close()
  await box.close()
}

console.log(failures === 0 ? '✅ cloud login umask: a command and an agent on a runner run under the machine\'s own umask, and Mercury\'s folders there stay closed to other accounts' : `❌ cloud login umask: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
