import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { skipProof } from '../lib/captureDriver.ts'

const ROOT = join(import.meta.dir, '..', '..')
const FIXTURES = join(import.meta.dir, 'fixtures')
const HOST = 'proof'

const POST_FROM_THE_BOX = `
const http = require('node:http')
let asked = ''
process.stdin.setEncoding('utf8').on('data', text => { asked += text }).on('end', async () => {
  const { socketPath, capability, bodies } = JSON.parse(asked)
  const post = body => new Promise(done => {
    const request = http.request({ socketPath, path: '/v1/call', method: 'POST', agent: false, headers: { authorization: 'Bearer ' + capability, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, response => {
      let text = ''
      response.setEncoding('utf8').on('data', chunk => { text += chunk }).on('end', () => done({ status: response.statusCode, text }))
    })
    request.on('error', error => done({ status: 0, text: String(error) }))
    request.end(body)
  })
  process.stdout.write(JSON.stringify(await Promise.all(bodies.map(post))))
})`

type Row = Record<string, unknown>
type Ran = { status: number | null; stdout: string; stderr: string }
type Ended = { code: number | null; rows: Row[]; stray: string[]; err: string }
type AgentRun = { pid: number; rows: Row[]; ended: Promise<Ended>; runner(): Promise<string> }
type Answer = { status: number; text: string; frames: Row[] }

type CloudBox = {
  readonly work: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly container: string
  mercury(...args: string[]): Promise<Ran>
  mercuryIn(cwd: string, ...args: string[]): Promise<Ran>
  atTerminal(cwd: string, typed: string, ...args: string[]): Promise<Ran>
  agent(flags: string[], task: string): AgentRun
  call(model: string, content: unknown[], options?: Row): string
  asRunner(runner: string, bodies: string[]): Promise<Answer[]>
  ledger(runner: string): { calls: number; spentUsd: number }
  sh(command: string): Promise<string>
  close(): Promise<void>
}

export const until = async (what: string, ready: () => boolean, ms = 120_000): Promise<void> => {
  const end = Date.now() + ms
  while (!ready()) {
    if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${what}`)
    await new Promise(tick => setTimeout(tick, 100))
  }
}

export const rowsOf = (run: { rows: Row[] }, type: string): Row[] => run.rows.filter(row => row.type === type)

export const holdOpen = (flag: string): string => `while [ ! -e ${flag} ]; do sleep 0.2; done`

type AnthropicReply = { model: string; usage: { input_tokens: number; output_tokens: number }; text?: string; shell?: string; tool?: { name: string; input: Row }; stop?: string; cut?: true }

export function anthropicReply(response: ServerResponse, streamed: boolean, reply: AnthropicReply): void {
  const usage = { ...reply.usage, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  const id = randomUUID().slice(0, 12)
  const message = { id: `msg_${id}`, type: 'message', role: 'assistant', model: reply.model, content: [], stop_reason: null, stop_sequence: null, usage }
  const tool = reply.tool ?? (reply.shell === undefined ? undefined : { name: 'Bash', input: { command: reply.shell, description: reply.text ?? 'proof step' } })
  const block = tool === undefined ? { type: 'text', text: reply.text ?? 'Done.' } : { type: 'tool_use', id: `toolu_${id}`, ...tool }
  const stop = reply.stop ?? (tool === undefined ? 'end_turn' : 'tool_use')
  if (!streamed) return void response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...message, content: [block], stop_reason: stop }))
  const opening: [string, unknown][] = [
    ['message_start', { type: 'message_start', message }],
    ...(block.type === 'text'
      ? [['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: block.text } }]] as [string, unknown][]
      : [['content_block_start', { type: 'content_block_start', index: 0, content_block: { ...block, input: {} } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify('input' in block ? block.input : undefined) } }]] as [string, unknown][]),
  ]
  const closing: [string, unknown][] = [
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: reply.usage.output_tokens } }],
    ['message_stop', { type: 'message_stop' }],
  ]
  const sse = (events: [string, unknown][]): string => events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  if (reply.cut !== true) return void response.end(sse([...opening, ...closing]))
  response.write(sse(opening), () => response.destroy())
}

type Machine = { fixture: string; runs: string[] }

export const WITH_DOCKER: Machine = { fixture: 'cloud-dockerd', runs: ['--privileged'] }
export const WITH_FETCH_TOOLS: Machine = { fixture: 'cloud-fetchd', runs: ['--add-host', 'nodejs.org:127.0.0.1'] }

type RemoteMachine = { user: string; host: string; port: string; key: string }

function remoteMachine(): RemoteMachine | null {
  const named = process.env.MERCURY_CLOUD_PROOF_MACHINE
  if (named === undefined || named === '') return null
  const parts = /^([a-z_][a-z0-9_-]*)@([a-zA-Z0-9.-]+):(\d+)$/.exec(named)
  const key = process.env.MERCURY_CLOUD_PROOF_KEY ?? ''
  if (parts === null || key === '') throw new Error('MERCURY_CLOUD_PROOF_MACHINE names a Linux machine as user@host:port, and MERCURY_CLOUD_PROOF_KEY the private key that signs in to it')
  return { user: parts[1]!, host: parts[2]!, port: parts[3]!, key }
}

const shellWord = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

const RUN = randomUUID().slice(0, 8)
export const proofMark = (name: string): string => `/tmp/proof-${RUN}-${name}`

export function openCloudBox(label: string, providers: Record<string, string>, settings: Row = {}, machine: Machine = { fixture: 'cloud-sshd', runs: [] }): CloudBox {
  const remote = remoteMachine()
  if (remote === null) {
    const available = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8', timeout: 30_000 })
    if (available.status !== 0) {
      skipProof(label, `Docker is not reachable on this machine (docker info: ${(available.error ? String(available.error) : available.stderr || available.stdout).trim().split('\n')[0] ?? 'no answer'}), and MERCURY_CLOUD_PROOF_MACHINE names no Linux machine to use instead`)
    }
  }
  const docker = (...args: string[]): string => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const dist = builtDist()
  const node = nodeBinPath()
  const work = mkdtempSync(join(tmpdir(), 'cloud-box-'))
  const home = join(work, 'home'), config = join(work, 'config'), repo = join(work, 'repo'), key = join(work, 'id_ed25519')
  for (const dir of [home, config, repo]) mkdirSync(dir)
  const fixture = join(FIXTURES, machine.fixture)
  const image = `mercury-${machine.fixture}:${createHash('sha256').update(readFileSync(join(fixture, 'Dockerfile'))).update(readFileSync(join(fixture, 'serve.sh'))).digest('hex').slice(0, 12)}`
  const box = `mercury-cloud-proof-${randomUUID().slice(0, 8)}`
  const windowsBase = process.platform === 'win32' ? Object.fromEntries(['SystemRoot', 'SystemDrive', 'windir', 'ProgramData', 'ComSpec', 'PATHEXT'].map(name => [name, process.env[name]])) : {}
  const env = { ...windowsBase, PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: config, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', BROWSER: '/usr/bin/true', TERM: 'dumb', ...providers }
  const build = (JSON.parse(readFileSync(join(dirname(dist), 'manifest.json'), 'utf8')) as { buildTree: string }).buildTree.slice(0, 12)
  const record = <Kept>(runner: string, kind: 'json' | 'relay'): Kept => JSON.parse(readFileSync(join(config, 'host', 'runners', `${runner}.${kind}`), 'utf8')) as Kept
  let started = false
  const sshTo = remote === null ? [] : ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${join(config, 'host', 'known_hosts')}`, '-i', remote.key, '-p', remote.port, `${remote.user}@${remote.host}`]
  const children = new Set<{ end(): void; exited: Promise<unknown> }>()
  const hold = (end: () => void, exited: Promise<unknown>): void => {
    const child = { end, exited }
    children.add(child)
    void exited.then(() => children.delete(child))
  }
  const remove = (): void => {
    if (started) spawnSync('docker', ['rm', '-f', box], { stdio: 'ignore' })
    if (remote !== null) spawnSync('ssh', [...sshTo, `rm -rf ${proofMark('*')}`], { stdio: 'ignore', timeout: 30_000 })
    rmSync(work, { recursive: true, force: true })
  }
  const close = async (): Promise<void> => {
    const live = [...children]
    for (const child of live) child.end()
    await Promise.all(live.map(child => child.exited))
    remove()
  }
  const ran = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }, input: string): Promise<Ran> => new Promise(done => {
    const child = spawn(command, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'] })
    hold(() => child.kill('SIGKILL'), new Promise(exited => child.once('exit', exited)))
    let stdout = '', stderr = ''
    child.stdout.setEncoding('utf8').on('data', (text: string) => { stdout += text })
    child.stderr.setEncoding('utf8').on('data', (text: string) => { stderr += text })
    const timer = setTimeout(() => child.kill('SIGKILL'), 120_000)
    child.on('close', status => {
      clearTimeout(timer)
      done({ status, stdout, stderr })
    })
    child.stdin.end(input)
  })
  const onBox = async (script: string, args: string[], input: string): Promise<string> => {
    const argv = ['sh', '-c', script, 'sh', ...args]
    const { status, stdout, stderr } = remote === null
      ? await ran('docker', ['exec', '-i', '-u', 'ci', box, ...argv], { cwd: work, env: process.env }, input)
      : await ran('ssh', [...sshTo, argv.map(shellWord).join(' ')], { cwd: work, env: process.env }, input)
    if (status !== 0) throw new Error(`on the box, exit ${status}: ${stderr.slice(-600)}`)
    return stdout
  }
  try {
    const signIn = remote ?? { user: 'ci', host: '127.0.0.1', port: '', key }
    if (remote === null) {
      docker('build', '-q', '-t', image, fixture)
      execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key])
      docker('run', '-d', '--name', box, ...machine.runs, '-p', '127.0.0.1::22', '-v', `${key}.pub:/proof.pub:ro`, image)
      started = true
      docker('exec', box, 'timeout', '20', 'sh', '-c', 'until ssh-keyscan -T 1 -t ed25519 localhost >/dev/null 2>&1; do sleep 0.1; done')
      signIn.port = docker('port', box, '22/tcp').split(':').pop()!
      const platform = docker('exec', box, 'uname', '-m') === 'x86_64' ? 'linux-x64' : 'linux-arm64'
      const lock = JSON.parse(readFileSync(join(ROOT, 'vendor', 'node.lock.json'), 'utf8')) as { platforms: Record<string, { archive: string }>; libraries: Record<string, { name: string; platforms: Record<string, { sha256: string }> }> }
      const runtime = join(config, 'host', 'runner-runtime')
      mkdirSync(runtime, { recursive: true })
      copyFileSync(join(ROOT, 'vendor', 'node', 'archive', lock.platforms[platform]!.archive), join(runtime, lock.platforms[platform]!.archive))
      for (const [path, library] of Object.entries(lock.libraries)) copyFileSync(join(ROOT, 'vendor', 'node', 'extracted', platform, ...path.split('/')), join(runtime, `${library.name}-${platform}-${library.platforms[platform]!.sha256.slice(0, 16)}`))
    }
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
    git('init', '-q'); git('config', 'user.name', 'Proof'); git('config', 'user.email', 'proof@localhost')
    writeFileSync(join(repo, 'README.md'), '# proof\n'); git('add', '.'); git('commit', '-qm', 'base')
    seedFirstRun(config, [repo])
    const added = spawnSync(node, [dist, 'host', 'add', HOST, '--ssh', signIn.host, '--port', signIn.port, '--user', signIn.user, '--key', signIn.key, '--os', 'linux'], { cwd: work, env, encoding: 'utf8' })
    if (added.status !== 0) throw new Error(`mercury host add failed: ${added.stdout}${added.stderr}`)
    writeFileSync(join(config, 'settings.json'), JSON.stringify({ cloudRunners: { mode: 'auto' }, ...settings }))
  } catch (error) {
    remove()
    throw error
  }
  return {
    work,
    env,
    container: remote === null ? box : '',
    close,
    mercury: (...args) => ran(node, [dist, ...args], { cwd: repo, env }, ''),
    mercuryIn: (cwd, ...args) => ran(node, [dist, ...args], { cwd, env }, ''),
    atTerminal: async (cwd, typed, ...args) => {
      let stdout = ''
      const child = Bun.spawn([node, dist, ...args], { cwd, env, terminal: { cols: 400, rows: 50, data: (_terminal: unknown, bytes: Uint8Array) => { stdout += Buffer.from(bytes).toString('utf8') } } })
      hold(() => child.kill('SIGKILL'), child.exited)
      const timer = setTimeout(() => child.kill('SIGKILL'), 120_000)
      child.terminal!.write(typed)
      const status = await child.exited
      clearTimeout(timer)
      return { status, stdout, stderr: '' }
    },
    sh: command => onBox(command, [], ''),
    agent: (flags, task) => {
      const rows: Row[] = [], stray: string[] = []
      const child = spawn(node, [dist, 'cloud', 'agent', '--target', `box:${HOST}`, ...flags, '--max-seconds', '600', '--', task], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] })
      hold(() => child.kill('SIGKILL'), new Promise(exited => child.once('exit', exited)))
      let out = '', err = ''
      child.stdout.setEncoding('utf8').on('data', (text: string) => {
        out += text
        const lines = out.split('\n')
        out = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.trim()) continue
          try { rows.push(JSON.parse(line)) } catch { stray.push(line) }
        }
      })
      child.stderr.setEncoding('utf8').on('data', (text: string) => { err += text })
      return {
        pid: child.pid!,
        rows,
        ended: new Promise(done => child.on('close', code => done({ code, rows, stray, err }))),
        runner: async () => {
          await until('the runner to start', () => rows.some(row => row.type === 'started'))
          return String(rows.find(row => row.type === 'started')!.runner)
        },
      }
    },
    call: (model, content, options = {}) => JSON.stringify({
      build,
      messages: [{ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content } }],
      systemPrompt: ['You answer in one word.'],
      thinkingConfig: { type: 'disabled' },
      tools: [],
      options: { model, querySource: 'sdk', isNonInteractiveSession: true, hasAppendSystemPrompt: false, mcpToolNames: [], listens: [], ...options },
    }),
    ledger: runner => {
      const { calls, spentUsd } = record<{ calls: number; spentUsd: number }>(runner, 'relay')
      return { calls, spentUsd }
    },
    asRunner: async (runner, bodies) => {
      const socketPath = `${record<{ workdir: string }>(runner, 'json').workdir}/relay.sock`
      const { capability } = record<{ capability: string }>(runner, 'relay')
      const answers = JSON.parse(await onBox('node=$(ls -d "$HOME"/.cache/mercury-runner/node-*/ | head -n 1); LD_LIBRARY_PATH="${node}lib" exec "${node}bin/node" -e "$1"', [POST_FROM_THE_BOX], JSON.stringify({ socketPath, capability, bodies }))) as { status: number; text: string }[]
      return answers.map(answer => ({ ...answer, frames: answer.status === 0 ? [] : answer.text.split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line) as Row) }))
    },
  }
}
