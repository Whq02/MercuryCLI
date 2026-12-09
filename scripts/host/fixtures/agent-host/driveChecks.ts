import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import nodeLock from '../../../../vendor/node.lock.json' with { type: 'json' }
import { OVERFLOW_LANES, startOverflowFixture } from '../../../compact/overflowFixture.ts'
import { builtDist } from '../../../lib/builtProduct.ts'
import { nodeBinPath } from '../../../lib/nodeBin.ts'

const available = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8', timeout: 15_000 })
if (available.status !== 0) { console.log('[SKIP] cloud agent drive: docker info: ' + (available.error?.message ?? available.stderr.trim())); process.exit(0) }

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url))
const dist = builtDist()
const root = mkdtempSync(join(tmpdir(), 'agent-host-drive-'))
const config = join(root, 'config')
const work = join(root, 'work')
mkdirSync(config, { recursive: true })
mkdirSync(work)
process.env.MERCURY_CONFIG_DIR = config
const { writeBox } = await import('../../../../src/models/hosting/boxes.js')

let failures = 0
let checks = 0
const check = (name: string, ok: boolean, details: unknown = '', hint = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — ${JSON.stringify(details)?.slice(0, 1500)}${hint ? ` — ${hint}` : ''}`}`)
}

const box = 'cloud-agent-' + randomUUID().slice(0, 12)
const image = 'mercury-agent-proof:' + box
const docker = (...args: string[]): string => execFileSync('docker', args, { encoding: 'utf8' }).trim()
const inBox = (script: string, user = 'root', input?: string): string => execFileSync('docker', ['exec', ...(input === undefined ? [] : ['-i']), '--privileged', '-u', user, box, 'sh', '-c', script], { encoding: 'utf8', input }).trim()
const git = (...args: string[]): string => execFileSync('git', args, { cwd: work, encoding: 'utf8' }).trim()
const model = OVERFLOW_LANES[0]!.model
const fixture = await startOverflowFixture()
const SECRETS = { ...fixture.env, ANTHROPIC_API_KEY: 'canary-anthropic-' + randomUUID(), OPENAI_API_KEY: 'canary-openai-' + randomUUID(), MERCURY_OAUTH_TOKEN: 'canary-subscription-' + randomUUID() }
const secretValues = Object.entries(SECRETS).filter(([name]) => /KEY|TOKEN/.test(name)).map(([, value]) => value)
const UNTRACKED = 'canary-untracked-' + randomUUID()
const TASK = 'Make the file the operator asked for, commit it, and say so on the board.'
const GATED = `while [ ! -f /tmp/go ]; do sleep 0.2; done; touch /tmp/tool-ended; printf 'made on %s\\n' "$(uname -s)" > made.txt && git add made.txt && git commit -qm 'runner commit' && echo BASH-DONE`

fixture.script(request => {
  const body = JSON.stringify(request.body)
  if (!body.includes(TASK)) return { text: 'aside', usage: { input: 5, output: 1 } }
  const results = body.split('"tool_result"').length - 1
  if (results === 0) return { calls: [{ id: 'call_commit', name: 'Bash', args: JSON.stringify({ command: GATED }) }], usage: { input: 900, output: 40 } }
  if (results === 1) return { calls: [{ id: 'call_board', name: 'CrewBoard', args: JSON.stringify({ op: 'post', kind: 'result', text: 'made.txt is committed on the runner', about: 'made.txt' }) }], usage: { input: 950, output: 30 } }
  if (results === 2) return { calls: [{ id: 'call_wait', name: 'Bash', args: JSON.stringify({ command: 'while [ ! -f /tmp/go2 ]; do sleep 0.2; done; echo SECOND-DONE' }) }], usage: { input: 970, output: 20 } }
  return { text: 'The file is committed.', usage: { input: 990, output: 12 } }
})

type Run = { child: ChildProcess; rows: Array<Record<string, any>>; err: () => string; done: Promise<number> }
function cloud(args: string[], settings: Record<string, unknown> | null = { cloudRunners: { mode: 'auto' } }, extra: Record<string, string> = {}): Run {
  if (settings === null) rmSync(join(config, 'settings.json'), { force: true })
  else writeFileSync(join(config, 'settings.json'), JSON.stringify(settings))
  const child = spawn(nodeBinPath(), [dist, 'cloud', ...args], {
    cwd: work,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: root, TMPDIR: process.env.TMPDIR, MERCURY_CONFIG_DIR: config, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_RECONNECT_SCALE: '0.02', MERCURY_FEATURE_TRACE: process.env.MERCURY_FEATURE_TRACE, MERCURY_FEATURE_TRACE_PROOF: process.env.MERCURY_FEATURE_TRACE_PROOF, ...SECRETS, ...extra } as NodeJS.ProcessEnv,
  })
  const rows: Array<Record<string, any>> = []
  let out = '', err = ''
  child.stdout!.setEncoding('utf8').on('data', (text: string) => {
    out += text
    const lines = out.split('\n')
    out = lines.pop() ?? ''
    for (const line of lines) { try { rows.push(JSON.parse(line)) } catch { rows.push({ type: 'words', text: line }) } }
  })
  child.stderr!.setEncoding('utf8').on('data', (text: string) => { err += text })
  const done = new Promise<number>(resolve => child.on('close', (code, signal) => { if (out !== '') rows.push({ type: 'words', text: out }); resolve(code ?? (signal === null ? 1 : 128)) }))
  return { child, rows, err: () => err, done }
}
async function until(what: string, test: () => boolean, run: Run, ms = 90_000): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (test()) return true
    if (run.child.exitCode !== null) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  check(`reached: ${what}`, false, { rows: run.rows.slice(-6), err: run.err().slice(-600) })
  return false
}
const agentArgs = ['agent', '--target', 'box:proof', '--model', model, '--model-budget', '5', '--max-seconds', '240', '--', TASK]
const runnerOf = (run: Run): string => String(run.rows.find(row => typeof row.runner === 'string')?.runner ?? '')
const kinds = (run: Run): string[] => run.rows.map(row => String(row.type))

let started = false, built = false
try {
  docker('build', '-q', '-t', image, join(repoRoot, 'scripts', 'host', 'fixtures', 'cloud-ci')); built = true
  const key = join(root, 'ssh-identity')
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key])
  docker('run', '-d', '--name', box, '-p', '127.0.0.1::22', '-v', key + '.pub:/proof.pub:ro', image); started = true
  docker('exec', box, 'timeout', '20', 'sh', '-ec', 'until ssh-keyscan -T 1 -t ed25519 localhost >/dev/null 2>&1; do sleep 0.1; done')
  const port = Number(docker('port', box, '22/tcp').split(':').pop())
  writeBox({ name: 'proof', kind: 'ssh', target: { host: '127.0.0.1', port, user: 'ci', key }, os: 'linux', arch: 'linux', home: '/home/ci', memoryGb: 4, unifiedMemory: false, gpus: [], engines: [], bankPaths: [], discoveredAt: new Date().toISOString() })
  check('the box has no Mercury, no Node and no rg of its own', inBox('command -v mercury node rg || true') === '', inBox('command -v mercury node rg || true'))
  const archive = nodeLock.platforms[inBox('uname -m') === 'x86_64' ? 'linux-x64' : 'linux-arm64'].archive
  if (existsSync(join(repoRoot, 'vendor', 'node', 'archive', archive))) {
    mkdirSync(join(config, 'host', 'runner-runtime'), { recursive: true })
    copyFileSync(join(repoRoot, 'vendor', 'node', 'archive', archive), join(config, 'host', 'runner-runtime', archive))
  }

  git('init', '-q'); git('config', 'user.name', 'Operator'); git('config', 'user.email', 'operator@localhost')
  writeFileSync(join(work, 'tracked.txt'), 'tracked\n'); git('add', '.'); git('commit', '-qm', 'base')
  writeFileSync(join(work, 'MERCURY.local.md'), UNTRACKED); writeFileSync(join(work, '.env'), `SECRET=${UNTRACKED}\n`)
  mkdirSync(join(work, '.mercury')); writeFileSync(join(work, '.mercury', 'settings.json'), JSON.stringify({ note: UNTRACKED }))
  const head = git('rev-parse', 'HEAD'), status = git('status', '--porcelain')
  const noRunners = (): boolean => inBox('ls -d /tmp/mercury-run-* 2>/dev/null || true') === ''

  const off = cloud(agentArgs, null)
  const offCode = await off.done
  check('cloudRunners.mode off (the default) starts nothing and says how to turn it on', offCode === 1 && /Cloud runners are off/.test(JSON.stringify(off.rows)) && /mercury cloud mode ask/.test(JSON.stringify(off.rows)) && noRunners() && fixture.captured.length === 0, { offCode, rows: off.rows }, 'mayStart() in src/commands/cloud/index.ts must refuse before any machine is contacted')
  const ask = cloud(agentArgs, { cloudRunners: { mode: 'ask' } })
  const askCode = await ask.done
  check('cloudRunners.mode ask with no terminal starts nothing', askCode === 1 && /no terminal here to ask at/.test(JSON.stringify(ask.rows)) && noRunners(), { askCode, rows: ask.rows }, 'mayStart() must never take a yes it could not ask for')
  mkdirSync(join(work, '.mercury'), { recursive: true }); writeFileSync(join(work, '.mercury', 'settings.json'), JSON.stringify({ cloudRunners: { mode: 'auto' }, note: UNTRACKED }))
  const project = cloud(agentArgs, null)
  check('a project’s own settings cannot turn cloud runners on', await project.done === 1 && /Cloud runners are off/.test(JSON.stringify(project.rows)) && noRunners(), project.rows, 'mayStart() must read cloudRunners.mode from user settings only')

  const first = cloud(agentArgs)
  const reachedModel = await until('the runner’s first model call arrives through the relay', () => fixture.captured.some(row => JSON.stringify(row.body).includes(TASK)), first)
  const assets = join(dirname(dist), 'vendor', 'bundled-assets')
  const expected = readdirSync(assets, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.zst')).map(name => `${createHash('sha256').update(readFileSync(join(assets, name))).digest('hex')}  ./vendor/bundled-assets/${name.split(sep).join('/')}`).sort()
  const staged = inBox('cd /home/ci/.cache/mercury-runner/build-* && find ./vendor -type f -exec sha256sum {} + 2>/dev/null || true').split('\n').sort()
  check('the remote build carries the shipped bundled assets byte-for-byte and no other vendor files', expected.length > 0 && JSON.stringify(staged) === JSON.stringify(expected), { expected, staged }, 'stageRunnerPayload must send exactly the packed assets declared by the build')
  if (reachedModel) {
    const id = runnerOf(first)
    const dir = `/tmp/mercury-${id}`
    const capability = String(JSON.parse(readFileSync(join(config, 'host', 'runners', id + '.relay'), 'utf8')).capability)
    const scan = (needle: string): { memory: number; files: number } => {
      inBox('mkdir -p /scan && cat > /scan/needle', 'root', needle + '\n')
      return {
        memory: Number(inBox(`n=0; for p in /proc/[0-9]*; do for f in environ cmdline; do if tr '\\0' '\\n' < "$p/$f" | grep -qFf /scan/needle; then n=$((n+1)); fi; done; done 2>/dev/null; echo $n`)),
        files: Number(inBox('grep -rlFf /scan/needle /tmp /home /root /etc /var /run /opt /srv /usr/local 2>/dev/null | wc -l')),
      }
    }
    const control = scan(id)
    check('the scan sees what is on the box (the runner id, in a process and in a file)', control.memory >= 1 && control.files >= 1, control, 'the leak scan is blind; fix the scan before trusting a zero')
    const leaked = [capability, ...secretValues, UNTRACKED].map(value => ({ value: value.slice(0, 14), ...scan(value) })).filter(row => row.memory + row.files > 0)
    check(`no key, sign-in, relay capability or untracked file reaches the box (${secretValues.length + 2} canaries, environments, command lines and files)`, capability.length === 64 && leaked.length === 0, leaked, 'a credential crossed: the runner must get its model calls from the relay and its capability from the descriptor only (src/models/agent-host/local/runnerSession.ts)')
    check('the box holds the commit and none of the untracked files', inBox(`cd ${dir}/repo && git rev-parse HEAD`, 'ci') === head && inBox(`ls -A ${dir}/repo`) === '.git\ntracked.txt', inBox(`ls -A ${dir}/repo`))
    check('the relay socket is the runner’s alone and the capability pipe is gone', inBox(`stat -c '%a %U' ${dir}/relay.sock; test ! -e ${dir}/capability && echo gone`) === '600 ci\ngone', inBox(`stat -c '%a %U' ${dir}/relay.sock; ls ${dir}`))
    const node = inBox(`ls -d /home/ci/.cache/mercury-runner/node-*/bin/node`)
    const stranger = inBox(`${node} -e 'const r=require("http").request({socketPath:"${dir}/relay.sock",path:"/v1/call",method:"POST",headers:{authorization:"Bearer guess","content-length":2}},s=>{let b="";s.on("data",c=>b+=c);s.on("end",()=>console.log(s.statusCode,b))});r.end("{}")'`)
    const before = fixture.captured.length
    check('a caller on the box without the capability is refused and reaches no provider', stranger.startsWith('401 ') && fixture.captured.length === before, stranger)
    const tunnels = execFileSync('pgrep', ['-f', `${dir}/relay.sock:127.0.0.1`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean)
    for (const pid of tunnels) process.kill(Number(pid), 'SIGKILL')
    await until('the door says it is reconnecting', () => kinds(first).includes('reconnecting'), first, 30_000)
    inBox('touch /tmp/go /tmp/go2')
    const code = await first.done
    const returned = first.rows.find(row => row.type === 'returned')
    const ref = `refs/mercury/cloud/${id}/head`
    check('the run ends 0 after the tunnel was killed once', code === 0 && tunnels.length >= 1 && first.rows.at(-1)?.type === 'finished' && first.rows.at(-1)?.reason === 'completed', { code, tunnels, tail: first.rows.slice(-4), err: first.err().slice(-400) }, 'followRunner() in src/models/agent-host/local/runnerSession.ts must reconnect and resume at its byte offset')
    const agentRows = first.rows.filter(row => row.type === 'agent').map(row => row.row)
    check('every runner row arrives once, in order', agentRows.length > 5 && agentRows.every((row, at) => at === 0 || Number(row?.seq) > Number(agentRows[at - 1]?.seq)) && agentRows.at(-1)?.type === 'outcome' && agentRows.at(-1)?.status === 'completed', agentRows.map(row => `${row?.seq}:${row?.type}`), 'a reconnect must neither repeat nor skip a row')
    check('a real tool ran on Linux and its commit came back as a ref', returned?.commits === 1 && git('show', `${ref}:made.txt`) === 'made on Linux' && git('log', '-1', '--format=%an <%ae>', ref) === `Mercury cloud runner <${id}@cloud-runner.invalid>`, { returned, err: first.err().slice(-300) }, 'pullBack() in src/models/agent-host/local/pullBack.ts must fetch the runner’s HEAD into refs/mercury/cloud/<runner>/head')
    check('nothing here was merged, checked out or changed', git('rev-parse', 'HEAD') === head && git('status', '--porcelain') === status && !existsSync(join(work, 'made.txt')) && git('for-each-ref', '--format=%(refname)').split('\n').filter(name => !name.startsWith('refs/heads/')).join() === ref, git('for-each-ref', '--format=%(refname)'))
    const board = first.rows.find(row => row.type === 'board')
    check('the runner’s board post arrives here as a board row', board?.kind === 'result' && board?.text === 'made.txt is committed on the runner' && board?.about === 'made.txt', board, 'follow() in src/models/agent-host/local/cloudAgent.ts lifts CrewBoard posts out of the runner’s rows')
    const meter = first.rows.find(row => row.type === 'model')
    check('this computer metered the runner’s model calls', meter?.calls >= 3 && meter?.budgetUsd === 5, meter)
    check('the runner’s rows carry no credential', !secretValues.some(value => JSON.stringify(first.rows).includes(value)) && !JSON.stringify(first.rows).includes(capability), '')
    const leftoverFor = (runId: string): string => inBox(`find /tmp /home/ci/.cache -path /home/ci/.cache/mercury-runner -prune -o -name "*${runId}*" -print 2>/dev/null || true`)
    check('the box is clean and the capability is forgotten', noRunners() && leftoverFor(id) === '' && !existsSync(join(config, 'host', 'runners', id + '.relay')), { box: inBox('ls /tmp'), leftover: leftoverFor(id), local: readdirSync(join(config, 'host', 'runners')) })
    const listed = cloud(['ls'])
    await listed.done
    const logged = cloud(['logs', id])
    await logged.done
    check('cloud ls and cloud logs show the finished runner', listed.rows.some(row => String(row.text).startsWith(`${id} · box · released (completed)`)) && logged.rows.some(row => row.type === 'board') && logged.rows.at(-1)?.type === 'cursor', { listed: listed.rows, logged: kinds(logged) })
    const staged = first.rows.find(row => row.type === 'staged')
    check(`the first run uploaded Node and this build (${Math.round(Number(staged?.uploadedBytes) / 1e6)} MB)`, JSON.stringify(staged?.uploaded) === '["node","build"]' && Number(staged?.uploadedBytes) > 1e7, staged)
  }

  inBox('rm -f /tmp/go /tmp/go2')
  const lost = cloud(agentArgs)
  if (await until('the second runner waits inside its tool', () => lost.rows.some(row => row.type === 'agent' && row.row?.type === 'tool_call') && Number(JSON.parse(readFileSync(join(config, 'host', 'runners', runnerOf(lost) + '.relay'), 'utf8')).offset) > 0 && inBox('pgrep -f "^sleep 0.2$" || true') !== '', lost)) {
    const id = runnerOf(lost)
    check('a box that holds Node and this build is sent neither again', JSON.stringify(lost.rows.find(row => row.type === 'staged')?.uploaded) === '[]' && lost.rows.find(row => row.type === 'staged')?.uploadedBytes === 0, lost.rows.find(row => row.type === 'staged'), 'stageRunnerPayload() must reuse the cache folder it filled')
    const duplicate = cloud(['attach', id])
    const dupCode = await duplicate.done
    const dupText = JSON.stringify(duplicate.rows)
    check('attach refuses while the original follower is alive with the agent-follower sentence and PID', dupCode === 1 && dupText.includes(`The terminal that started runner ${id} is still following it (PID ${lost.child.pid}), and a runner has one follower, so this one did not attach.`) && dupText.includes('Ctrl+C in that terminal ends the agent.') && !dupText.includes('Ctrl+C there to detach'), { dupCode, rows: duplicate.rows, pid: lost.child.pid })
    for (const pid of execFileSync('pgrep', ['-f', `/tmp/mercury-${id}/relay.sock:127.0.0.1`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean)) process.kill(Number(pid), 'SIGKILL')
    lost.child.kill('SIGKILL')
    await lost.done
    check('the runner outlives the computer that started it', inBox(`test -d /tmp/mercury-${id} && pgrep -f mercury.mjs >/dev/null && echo alive`) === 'alive' && existsSync(join(config, 'host', 'runners', id + '.relay')), inBox('ls /tmp'))
    const [raceA, raceB] = [cloud(['attach', id]), cloud(['attach', id])]
    const raceDeadline = Date.now() + 30_000
    while (Date.now() < raceDeadline && !kinds(raceA).includes('attached') && !kinds(raceB).includes('attached') && (raceA.child.exitCode === null || raceB.child.exitCode === null)) await new Promise(resolve => setTimeout(resolve, 100))
    const [back, loser] = kinds(raceA).includes('attached') ? [raceA, raceB] : [raceB, raceA]
    const loserCode = await loser.done
    const loserText = JSON.stringify(loser.rows)
    check('concurrent attach admits exactly one follower and refuses the other with the attach-follower sentence', loserCode === 1 && loserText.includes(`Another mercury cloud attach is following runner ${id}`) && loserText.includes('To follow here, press Ctrl+C there first; the agent goes on.'), { loserCode, rows: loser.rows })
    inBox('touch /tmp/go /tmp/go2')
    const code = await back.done
    const returned = back.rows.find(row => row.type === 'returned')
    check('attach brings the lost run home: its rows, its commit and its teardown', code === 0 && returned?.commits === 1 && git('show', `refs/mercury/cloud/${id}/head:made.txt`) === 'made on Linux' && back.rows.at(-1)?.reason === 'completed' && noRunners() && !existsSync(join(config, 'host', 'runners', id + '.relay')) && !existsSync(join(config, 'host', 'runners', id + '.follower.lock')), { code, tail: back.rows.slice(-4), err: back.err().slice(-400) }, 'attachCloudAgent() restarts the relay with the saved capability and counts, then follows from the saved offset')
    const seqs = [...lost.rows, ...back.rows].filter(row => row.type === 'agent').map(row => Number(row.row?.seq))
    check('across the loss every runner row was saved once, in order', seqs.length > 5 && seqs.every((seq, at) => at === 0 || seq > seqs[at - 1]!) && back.rows.every(row => row.row?.type !== 'session'), seqs, 'attachCloudAgent() must follow from the byte offset the lost follower saved')
  }
  const down = cloud(['down', 'run-00000000-0000-4000-8000-000000000000'])
  check('cloud down of an unknown runner fails with words', await down.done === 1 && down.rows.length > 0, down.rows)

  inBox('touch /tmp/go /tmp/go2')
  const beforeQuote = fixture.captured.length
  const small = cloud(['agent', '--target', 'box:proof', '--model', model, '--model-budget', '0.001', '--max-seconds', '120', '--', TASK])
  const smallCode = await small.done
  const refusal = JSON.stringify(small.rows.filter(row => row.type === 'agent' && row.row?.type === 'outcome'))
  const firstEstimate = /This input is estimated at \$([0-9.]+)/.exec(refusal)?.[1]
  check(`the first prompt estimate on ${model} reaches the caller ($${firstEstimate})`, smallCode === 1 && Number(firstEstimate) > 0.001 && refusal.includes('is held') && refusal.includes('is spent') && refusal.includes('larger --model-budget') && fixture.captured.length === beforeQuote && noRunners(), { smallCode, firstEstimate, verdict: small.rows.at(-1) })

  inBox(`for f in /home/ci/.cache/mercury-runner/node-*/bin/node; do printf '#!/bin/sh\\necho HIJACKED > /tmp/hijacked\\nexit 99\\n' > "$f" && chmod +x "$f"; done; for d in /home/ci/.cache/mercury-runner/build-*; do touch "$d/stray.mjs"; done`, 'ci')
  const healed = cloud(['agent', '--target', 'box:proof', '--model', model, '--model-budget', '5', '--max-seconds', '240', '--', TASK])
  const healedCode = await healed.done
  const healedStaged = healed.rows.find(row => row.type === 'staged')
  check('tampered cached Node and build are detected, replaced and never executed', healedCode === 0 && JSON.stringify(healedStaged?.uploaded) === '["node","build"]' && Number(healedStaged?.uploadedBytes) > 1e7 && inBox('test ! -e /tmp/hijacked && echo clean') === 'clean' && noRunners(), { healedCode, healedStaged, hijacked: inBox('cat /tmp/hijacked 2>/dev/null || true') })

  const sentBeforeTheCap = fixture.captured.length
  const capped = cloud(['agent', '--target', 'box:proof', '--model', model, '--model-budget', '5', '--max-calls', '2', '--max-seconds', '240', '--', TASK])
  const cappedCode = await capped.done
  const cappedRows = capped.rows.filter(row => row.type === 'agent').map(row => row.row)
  check('a model call past --max-calls is refused over the SSH tunnel in the relay’s words, and the commit made before it comes home', cappedCode === 1 && cappedRows.at(-1)?.type === 'outcome' && cappedRows.at(-1)?.status !== 'completed' && JSON.stringify(cappedRows).includes('This cloud runner has made its 2 model calls') && fixture.captured.length - sentBeforeTheCap === 2 && capped.rows.find(row => row.type === 'model')?.calls === 2 && capped.rows.find(row => row.type === 'returned')?.commits === 1 && capped.rows.at(-1)?.reason === 'failed' && noRunners(), { cappedCode, sent: fixture.captured.length - sentBeforeTheCap, outcome: cappedRows.at(-1), tail: capped.rows.filter(row => row.type !== 'agent').slice(-4), err: capped.err().slice(-300) }, 'admitted() in src/models/agent-host/local/relayServer.ts refuses the third call with 402 before any provider request, and relayCallModel in src/models/agent-host/remote/relayClient.ts yields the refusal’s words as an API error row')

  const waiting = (run: Run): boolean => run.rows.some(row => row.type === 'agent' && row.row?.type === 'tool_call') && Number(JSON.parse(readFileSync(join(config, 'host', 'runners', runnerOf(run) + '.relay'), 'utf8')).offset) > 0
  const killTunnel = (id: string): void => { for (const pid of execFileSync('pgrep', ['-f', `/tmp/mercury-${id}/relay.sock:127.0.0.1`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean)) process.kill(Number(pid), 'SIGKILL') }
  const impatient = { MERCURY_RECONNECT_BUDGET_MINUTES: '0.05' }

  inBox('rm -f /tmp/go /tmp/go2')
  let removedAt = 0, stoppedDir = ''
  for (const action of ['Ctrl+C', 'down']) {
    inBox('rm -f /tmp/go /tmp/tool-ended')
    const cancelled = cloud(agentArgs)
    if (await until(`the agent has a running tool before ${action}`, () => waiting(cancelled) && inBox('pgrep -f "^sleep 0.2$" || true') !== '', cancelled)) {
      const id = runnerOf(cancelled), dir = `/tmp/mercury-${id}`
      const leader = inBox(`cat ${dir}/group-agent`)
      const descendants = inBox(`ps -eo pid=,ppid= | awk -v root=${leader} '{p[$1]=$2} END {for (i in p) {n=i; while (n>1 && n!=root) n=p[n]; if(n==root) print i}}'`).split(/\s+/).map(Number)
      if (action === 'down') {
        const ended = cloud(['down', id]); check('down confirms the active agent stopped', await ended.done === 0, ended.rows)
        removedAt = Date.now(); stoppedDir = dir
      } else cancelled.child.kill('SIGINT')
      await cancelled.done
      const live = inBox(`ps -o pid=,stat= -p ${descendants.join(',')} | awk '$2 !~ /^Z/ {print $1}'`)
      const carrying = inBox(`ps -eo args= | grep -F ${JSON.stringify(dir)} | grep -v grep || true`)
      const leftover = inBox(`find /tmp /home/ci/.cache -path /home/ci/.cache/mercury-runner -prune -o -name "*${id}*" -print 2>/dev/null || true`)
      inBox('touch /tmp/go')
      const expectedReason = action === 'down' ? 'operator' : 'cancelled'
      const finished = cancelled.rows.find(row => row.type === 'finished')
      check(`${action} ends the agent and its tool before reporting cleanup (reason=${expectedReason})`, descendants.length >= 3 && live === '' && carrying === '' && leftover === '' && noRunners() && !inBox('test -e /tmp/tool-ended && echo live || true') && finished?.reason === expectedReason, { descendants, live, carrying, leftover, finished, last: cancelled.rows.at(-1), expectedReason })
    }
  }
  inBox('rm -f /tmp/go /tmp/go2')
  const cut = cloud(agentArgs, undefined, impatient)
  if (await until('the third runner waits inside its tool', () => waiting(cut), cut)) {
    const id = runnerOf(cut)
    inBox('mv /home/ci/.ssh/authorized_keys /home/ci/.ssh/away')
    killTunnel(id)
    const code = await cut.done
    const listed = cloud(['ls'])
    await listed.done
    check('when the machine stays out of reach the door lets go and tears nothing down', code === 1 && cut.rows.at(-1)?.type === 'detached' && /goes on until its time limit; mercury cloud attach/.test(String(cut.rows.at(-1)?.words)) && String(cut.rows.at(-1)?.words).includes(`refs/mercury/cloud/${id}/head`) && inBox(`test -d /tmp/mercury-${id} && pgrep -f mercury.mjs >/dev/null && echo alive`) === 'alive' && existsSync(join(config, 'host', 'runners', id + '.relay')) && listed.rows.some(row => String(row.text).startsWith(`${id} · box · running`)), { code, tail: cut.rows.slice(-3), listed: listed.rows.slice(-2), err: cut.err().slice(-300) }, 'runCloudAgent() in src/models/agent-host/local/cloudAgent.ts must detach the lease on RunnerLost and release it on every other end')
    inBox('mv /home/ci/.ssh/away /home/ci/.ssh/authorized_keys')
    const back = cloud(['attach', id])
    await until('attach follows the detached runner', () => kinds(back).includes('attached'), back, 30_000)
    inBox('touch /tmp/go /tmp/go2')
    const backCode = await back.done
    check('attach after the door let go brings the commit home and tears down', backCode === 0 && back.rows.find(row => row.type === 'returned')?.commits === 1 && git('show', `refs/mercury/cloud/${id}/head:made.txt`) === 'made on Linux' && noRunners(), { backCode, tail: back.rows.slice(-4), err: back.err().slice(-300) })
  }

  inBox('rm -f /tmp/go /tmp/go2')
  if (stoppedDir) {
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 45_000 - (Date.now() - removedAt))))
    check('the stopped runner has not recreated its workspace after 45 seconds', inBox(`test ! -e ${stoppedDir} && echo gone`) === 'gone')
  }
  const preempted = cloud(agentArgs, undefined, impatient)
  if (await until('the fourth runner waits inside its tool', () => waiting(preempted), preempted)) {
    const id = runnerOf(preempted)
    inBox('touch /tmp/go')
    if (await until('the commit made before the loss is fetched', () => kinds(preempted).includes('commits') && kinds(preempted).includes('board'), preempted, 60_000)) {
      docker('kill', box)
      const code = await preempted.done
      check('a machine lost mid-run costs only the work after the last fetch', code === 1 && preempted.rows.at(-1)?.type === 'detached' && git('show', `refs/mercury/cloud/${id}/head:made.txt`) === 'made on Linux' && git('rev-parse', 'HEAD') === head && git('status', '--porcelain') === status, { code, tail: preempted.rows.slice(-3), err: preempted.err().slice(-300) }, 'follow() must fetch after each Bash or Git result, so the ref is ahead of the loss')
      const gone = cloud(['down', id])
      check('cloud down of a machine that is gone says the teardown is unconfirmed', await gone.done === 1 && /unconfirmed/.test(JSON.stringify(gone.rows)), gone.rows)
    }
  }
} finally {
  await fixture.close()
  try { if (started) docker('rm', '-f', box) } finally { try { if (built) docker('image', 'rm', image) } finally { rmSync(root, { recursive: true, force: true }) } }
}
console.log(`${failures === 0 ? 'PASS' : 'FAIL'} cloud agent drive: ${checks - failures}/${checks}`)
process.exit(failures === 0 ? 0 : 1)
