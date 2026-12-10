import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { anthropicReply, openCloudBox, proofMark, until } from './cloudBox.ts'

const MODEL = 'claude-opus-4-8'
const S0_UP = proofMark('s0-up')

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const provider = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', () => {
    if (!(request.url ?? '').startsWith('/v1/messages')) return void response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    const asked = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; stream?: boolean }
    anthropicReply(response, asked.stream === true, { model: asked.model, usage: { input_tokens: 1200, output_tokens: 30 } })
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))

const box = openCloudBox('cloud start facts', { ANTHROPIC_API_KEY: 'proof-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${(provider.address() as { port: number }).port}` })
try {
  const repo = join(box.work, 'repo'), outside = join(box.work, 'outside'), config = join(box.work, 'config')
  mkdirSync(outside)
  const mode = (to: 'ask' | 'auto'): void => writeFileSync(join(config, 'settings.json'), JSON.stringify({ cloudRunners: { mode: to } }))
  type Kept = { id: string; kind?: string; status: string; reason?: string; targetLabel?: string; startedAt: string; endedAt?: string }
  const records = (): Kept[] => existsSync(join(config, 'host', 'runners')) ? readdirSync(join(config, 'host', 'runners')).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(join(config, 'host', 'runners', name), 'utf8')) as Kept) : []
  const saved = (JSON.parse(readFileSync(join(config, 'host', 'boxes', 'proof.json'), 'utf8')) as { target: { port: number; key: string } }).target
  const ci = ['cloud', 'ci', '--json', '--runtime', 'bare-ssh']
  const lines = (said: string): string[] => said.split(/\r?\n/).filter(line => line.trim() !== '' && !line.startsWith('{'))
  const onlyFailed = (said: string): boolean => JSON.stringify(said.split('\n').filter(line => line.startsWith('{')).map(line => Object.keys(JSON.parse(line) as object))) === '[["type","words"]]'

  mode('ask')
  const noRepository = await box.atTerminal(outside, 'n\n', ...ci, '--target', 'box:proof', '--', 'true')
  const noBox = await box.atTerminal(repo, 'n\n', ...ci, '--target', 'box:nope', '--', 'true')
  const noBoxForAgent = await box.atTerminal(repo, 'n\n', 'cloud', 'agent', '--json', '--target', 'box:nope', '--model-budget', '1', '--model', MODEL, '--', 'Say the word.')
  const asked = await box.atTerminal(repo, 'n\n', ...ci, '--target', 'box:proof', '--', 'true')
  const unasked = (ran: { status: number | null; stdout: string }, words: RegExp): boolean => ran.status === 1 && words.test(ran.stdout) && !ran.stdout.includes('now?')
  check('in ask mode a start that cannot begin says why without asking first: outside a repository, and for a computer that is not saved, for ci and for agent, with the saved ones named', unasked(noRepository, /not a git repository/) && unasked(noBox, /No computer is saved as nope\.[^\n]*\r?\nSaved: proof/) && unasked(noBoxForAgent, /No computer is saved as nope\./), { noRepository: noRepository.stdout, noBox: noBox.stdout, noBoxForAgent: noBoxForAgent.stdout })
  check('a start that can begin is asked, and a no starts nothing and keeps no runner', asked.status === 0 && asked.stdout.includes('Run true on box:proof now?') && asked.stdout.includes('Nothing was started.') && records().length === 0, { code: asked.status, said: asked.stdout, records: records() })

  mode('auto')
  await box.sh('mv "$HOME/.ssh/authorized_keys" "$HOME/.ssh/held"')
  const refused = await box.mercury(...ci, '--target', 'box:proof', '--', 'true')
  await box.sh('mv "$HOME/.ssh/held" "$HOME/.ssh/authorized_keys"')
  const listedAfterRefusal = await box.mercury('cloud', 'ls')
  check('a machine that refuses the saved key is told as that, with the command to test it, in one failed row that names no runner, and no runner is kept or listed', refused.status === 1 && onlyFailed(refused.stdout) && JSON.stringify(lines(refused.stdout)) === JSON.stringify(['box:proof · could not sign in · Permission denied (publickey) · nothing was started', `The machine refused the key saved for box:proof. Test it: ssh -i '${saved.key}' -p ${saved.port} ci@127.0.0.1 true`]) && records().length === 0 && listedAfterRefusal.stdout.trim() === '', { code: refused.status, said: refused.stdout, err: refused.stderr.slice(-300), records: records(), listed: listedAfterRefusal.stdout })

  const done = await box.mercury(...ci, '--target', 'box:proof', '--', 'true')
  const [kept] = records()
  check('a run that ends keeps its kind, the target as it was typed and the time it ended', done.status === 0 && records().length === 1 && kept?.kind === 'ci' && kept.status === 'released' && kept.reason === 'completed' && kept.targetLabel === 'box:proof' && kept.endedAt !== undefined && Date.parse(kept.endedAt) >= Date.parse(kept.startedAt) && Date.parse(kept.endedAt) <= Date.now(), { code: done.status, kept, out: (done.stdout + done.stderr).slice(-400) })

  const agentEnded = await box.agent(['--model-budget', '5', '--model', MODEL], 'Say the word.').ended
  const agentKept = records().find(record => record.id === String(agentEnded.rows[0]?.runner))
  check('an agent runner record keeps kind agent', agentEnded.code === 0 && agentKept?.kind === 'agent', { code: agentEnded.code, agentKept })

  const stopping = box.mercury(...ci, '--target', 'box:proof', '--shards', '2', '--parallel', '1', '--', 'sh', '-c', `trap "exit 255" TERM; touch ${S0_UP}; sleep 30`)
  await until('shard 0 to start', () => spawnSync('docker', ['exec', box.container, 'test', '-e', S0_UP]).status === 0, 60_000)
  const live = records().find(record => record.status === 'running')
  const downed = live === undefined ? { status: -1, stdout: '', stderr: '' } : await box.mercury('cloud', 'down', live.id)
  const stopped = await stopping
  const stopRows = stopped.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as { type: string; shard?: number; text?: string; reason?: string })
  check('a ci run stopped by cloud down emits neither the exit-255 log line nor a second shard nor a failed row, and finishes as operator', downed.status === 0 && stopped.status === 1 && !stopRows.some(row => row.type === 'log' && (row.text ?? '').includes('exit 255')) && !stopRows.some(row => row.type === 'start' && row.shard === 1) && !stopRows.some(row => row.type === 'failed') && stopRows.some(row => row.type === 'finished' && row.reason === 'operator'), { downed: downed.stdout + downed.stderr, stopRows })

  spawnSync('docker', ['stop', '-t', '1', box.container], { stdio: 'ignore' })
  const gone = await box.mercury(...ci, '--target', 'box:proof', '--', 'true')
  const listedAfterGone = await box.mercury('cloud', 'ls')
  check('a machine that does not answer is told as that, with nothing started, one failed row that names no runner, and no second runner kept or listed', gone.status === 1 && onlyFailed(gone.stdout) && JSON.stringify(lines(gone.stdout)) === JSON.stringify([`box:proof · no answer from 127.0.0.1 port ${saved.port} · Connection refused · nothing was started`, `Is the machine on, and is that still its address? A rented machine can change both when it restarts. Test it: ssh -i '${saved.key}' -p ${saved.port} ci@127.0.0.1 true`]) && records().length === 3 && lines(listedAfterGone.stdout).length === 3 && listedAfterGone.stdout.includes('released'), { code: gone.status, said: gone.stdout, err: gone.stderr.slice(-300), records: records(), listed: listedAfterGone.stdout })
} finally {
  provider.closeAllConnections()
  provider.close()
  await box.close()
}

console.log(failures === 0 ? '✅ cloud start facts: a start is checked before it is asked, a machine that was never reached leaves no runner behind, and an ended runner keeps its target and its end time' : `❌ cloud start facts: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
