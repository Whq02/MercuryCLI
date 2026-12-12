import { registerSyncExit } from '../../platform/processes/syncExit.js'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, posix, resolve } from 'node:path'
import { createServer } from 'node:net'
import type { Writable } from 'node:stream'
import { sleep } from '../../platform/async/sleep.js'
import { pollUntil, withDeadline } from '../../platform/async/deadline.js'
import { hostDirectory, podKnownHostsFile } from './store.js'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { recipeFits, type HostRecipe } from './recipes.js'

import { downloadFailure, hostDownloadScript } from './download.js'
import { hfDownloadArgs } from './hfCli.js'
import { hostEngineOomWords, type HostEngineDeathFacts } from '../../commands/llmhost/words.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { endProcessTree } from '../../platform/processes/processGroup.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { parseBankSums } from './boxBank.js'
import { collectLocalBankFiles, sendFilesOverSsh } from './sshSend.js'
export interface SshTarget { host: string; user?: string; key?: string; port?: number; pinnedHostsFile?: string; extraKnownHostsFile?: string; strictHostKey?: boolean }
export type HostRunnerStdin = string | Uint8Array | ((stdin: Writable, signal: AbortSignal) => Promise<void>)
export interface HostRunner {
  run(command: string, args: string[], signal: AbortSignal, timeoutMs?: number, env?: Record<string, string | undefined>, onStop?: () => void, outputChars?: number, stdin?: HostRunnerStdin): Promise<string>
  tunnel(args: string[]): { stop(): void; failed(): string | undefined }
}
const tunnels = new Map<string, ReturnType<HostRunner['tunnel']>>()
const children = new Set<ChildProcess>()
const EXIT_OUTPUT_GRACE_MS = 2000
const TREE_END_WAIT_MS = 2000
const XML_CHARACTERS: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
function powershellErrorWords(output: string): string {
  return output.replace(/#< CLIXML\r?\n?(<Objs\b[\s\S]*?<\/Objs>)/g, (_block, objs: string) => {
    const lines = [...objs.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map(match => match[1]!.replace(/&(lt|gt|amp|quot|apos);/g, (_entity, name: string) => XML_CHARACTERS[name]!).replace(/_x([0-9A-Fa-f]{4})_/g, (_escape, hex: string) => String.fromCharCode(parseInt(hex, 16))).replace(/\r?\n$/, ''))
    const said: string[] = []
    let record = ''
    for (const line of [...lines, '']) {
      if (line.trim() === '') {
        if (record.trim() !== '') said.push(record.trim())
        record = ''
      } else if (!/^\s|^\+|^At .+ char:\d+$/.test(line)) record += line
    }
    return said.length > 0 ? '\n' + said.join('\n') : ''
  })
}
const OPENSSH_PROGRAMS = new Set(['ssh', 'ssh-keygen', 'scp'])
export const NO_WINDOWS_OPENSSH = "Mercury runs Windows' own OpenSSH Client for this, and this computer has none: add the OpenSSH Client under Optional features in Settings, or in an administrator PowerShell with Add-WindowsCapability -Online -Name OpenSSH.Client~~~~0.0.1.0, then start again."
const windowsOpenSshFolders = new Map<string, string | null>()
function windowsOpenSshFolder(): string | null {
  const env = hostEnv()
  const root = env.SystemRoot?.trim() ?? ''
  const key = `${root}\0${env.PATH ?? ''}`
  const known = windowsOpenSshFolders.get(key)
  if (known !== undefined) return known
  let found: string | null = null
  for (const folder of [...(root === '' ? [] : [join(root, 'System32', 'OpenSSH')]), ...(env.PATH ?? '').split(delimiter).filter(Boolean)]) {
    const ssh = join(folder, 'ssh.exe')
    if (!existsSync(ssh)) continue
    const said = spawnSync(ssh, ['-V'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 })
    if (`${said.stderr ?? ''}${said.stdout ?? ''}`.includes('OpenSSH_for_Windows')) {
      found = folder
      break
    }
  }
  windowsOpenSshFolders.set(key, found)
  return found
}
export function sshProgram(name: string): string {
  if (process.platform !== 'win32' || !OPENSSH_PROGRAMS.has(name)) return name
  const folder = windowsOpenSshFolder()
  if (folder === null) throw new Error(NO_WINDOWS_OPENSSH)
  return join(folder, `${name}.exe`)
}
export const SSH_SAID_NOTHING = 'the connection to the machine was lost, and ssh gave no reason'
export const sshSaidNothing = (command: string, code: number | null, said: string): boolean => command === 'ssh' && code === 255 && said.trim() === ''
registerSyncExit(() => { for (const child of children) child.kill() })
export const hostRunner: HostRunner = {
  run(command, args, signal, timeoutMs = 30_000, env, onStop, outputChars = 12000, stdin) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) { reject(new Error('Stopped')); return }
      const childEnv: NodeJS.ProcessEnv = { ...subprocessEnv(), ...env }
      if (command === 'powershell.exe') for (const key of Object.keys(childEnv)) if (key.toUpperCase() === 'PSMODULEPATH') delete childEnv[key]
      const child = spawn(sshProgram(command), args, { stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true, env: childEnv })
      children.add(child)
      let output = ''
      let answer = ''
      let settled = false
      let stopping = false
      let stdinBroken = false
      const grace = new AbortController()
      const stdinAbort = new AbortController()
      const finish = (error?: Error): void => { if (settled) return; settled = true; stopTimeout(timer); grace.abort(); stdinAbort.abort(); signal.removeEventListener('abort', abort); children.delete(child); if (error) reject(error); else resolve(answer) }
      const ended = (code: number | null): void => { if (!stopping) finish(code === 0 ? undefined : new Error(command + ' exited ' + code + '. ' + (sshSaidNothing(command, code, output) ? SSH_SAID_NOTHING : powershellErrorWords(output).slice(-2000)))) }
      const stop = (reason: Error): void => { if (stopping) return; stopping = true; stdinAbort.abort(); if (child.stdin && !child.stdin.destroyed) child.stdin.destroy(); onStop?.(); void withDeadline(child.exitCode === null && child.signalCode === null ? endProcessTree(child, 'SIGTERM').catch(passedOver) : Promise.resolve(), TREE_END_WAIT_MS, () => undefined, { unref: true }).then(() => finish(reason)) }
      const abort = (): void => stop(new Error('Stopped'))
      const timer = startTimeout(() => stop(new Error(command + ' timed out. ' + powershellErrorWords(output).slice(-2000))), timeoutMs)
      signal.addEventListener('abort', abort, { once: true })
      if (stdin !== undefined && child.stdin) {
        const pipe = child.stdin
        pipe.on('error', (error: NodeJS.ErrnoException) => {
          stdinBroken = true
          stdinAbort.abort()
          if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') stop(error)
        })
        const feed = typeof stdin === 'function'
          ? () => stdin(pipe, stdinAbort.signal)
          : () => new Promise<void>((done, fail) => { pipe.end(stdin, (error?: Error | null) => error ? fail(error) : done()) })
        void Promise.resolve().then(feed).then(
          () => { if (!pipe.writableEnded && !pipe.destroyed) pipe.end() },
          (error: unknown) => {
            const err = error instanceof Error ? error : new Error(String(error))
            if (stdinBroken || child.exitCode !== null || child.signalCode !== null || stopping || settled) return
            const code = (err as NodeJS.ErrnoException).code
            if (code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED' || err.name === 'AbortError') return
            stop(err)
          },
        )
      }
      child.stdout!.on('data', data => { answer = (answer + String(data)).slice(-outputChars); output = (output + String(data)).slice(-outputChars) })
      child.stderr!.on('data', data => { output = (output + String(data)).slice(-outputChars) })
      child.on('error', error => finish(error))
      child.on('close', ended)
      child.on('exit', code => { stdinAbort.abort(); void sleep(EXIT_OUTPUT_GRACE_MS, grace.signal).then(() => { if (settled) return; logForDebugging(command + ' exited and its output had not ended after ' + EXIT_OUTPUT_GRACE_MS + ' ms (a process it started holds the pipe) · settled with what was read'); ended(code) }) })
    })
  },
  tunnel(args) {
    const child = spawn(sshProgram('ssh'), args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env: subprocessEnv() })
    children.add(child)
    let failure: string | undefined
    let tail = ''
    child.stderr.on('data', data => { tail = (tail + String(data)).slice(-2000) })
    child.on('error', error => { failure = error.message; children.delete(child) })
    child.on('exit', code => { failure = 'SSH tunnel exited ' + code + '. ' + tail; children.delete(child) })
    return { stop: () => { child.kill(); children.delete(child) }, failed: () => failure }
  },
}
const quote = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'"
const quoteSshPath = (value: string): string => /[\s"']/.test(value) ? '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"' : value
export function sshArguments(target: SshTarget): string[] {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.:%_-]*$/.test(target.host) || target.user && !/^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(target.user)) throw new Error('Give a host or SSH config alias, and a separate user; not a command or URL.')
  if (target.port !== undefined && (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535)) throw new Error('SSH port must be 1–65535.')
  const knownHosts = target.pinnedHostsFile ?? join(hostDirectory(), 'known_hosts')
  const userKnownHosts = target.pinnedHostsFile
    ? quoteSshPath(knownHosts)
    : `${quoteSshPath(knownHosts)} ${quoteSshPath(target.extraKnownHostsFile ?? '~/.ssh/known_hosts')}`
  return ['-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=' + (target.pinnedHostsFile || target.strictHostKey ? 'yes' : 'accept-new'), '-o', 'UserKnownHostsFile=' + userKnownHosts, ...(target.key ? ['-i', target.key] : []), ...(target.port ? ['-p', String(target.port)] : []), ...(target.user ? ['-l', target.user] : []), target.host]
}
export function scpArguments(target: SshTarget): string[] {
  return sshArguments({ ...target, user: undefined }).slice(0, -1).map(arg => arg === '-p' ? '-P' : arg)
}
export async function pinPodSshTarget(id: string, target: SshTarget, command: string, runner: HostRunner, signal: AbortSignal): Promise<SshTarget> {
  const pinnedHostsFile = target.pinnedHostsFile ?? podKnownHostsFile(id)
  if (!existsSync(pinnedHostsFile)) writeFileSync(pinnedHostsFile, '', { mode: 0o600 })
  const firstContact = statSync(pinnedHostsFile).size === 0
  const pinned: SshTarget = { ...target, pinnedHostsFile }
  const args = sshArguments(pinned).map(arg => firstContact && arg === 'StrictHostKeyChecking=yes' ? 'StrictHostKeyChecking=accept-new' : arg)
  await runner.run('ssh', [...args, command], signal)
  return pinned
}
export function sshAliases(): string[] {
  try { return [...readFileSync(join(homedir(), '.ssh/config'), 'utf8').matchAll(/^\s*Host\s+([^#\n]+)/gmi)].flatMap(match => match[1]!.trim().split(/\s+/)).filter(name => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) } catch (error) { passedOver(error); return [] }
}
export function localKeyPath(value: string): string | undefined {
  if (!value.trim()) return undefined
  const path = value.startsWith('~/') || value.startsWith('~\\') ? join(homedir(), value.slice(2)) : resolve(value)
  if (!existsSync(path)) throw new Error('SSH key not found: ' + path)
  return path
}
export async function ensureHostKey(runner: HostRunner, signal: AbortSignal): Promise<{ path: string; publicKey: string }> {
  const dir = join(hostDirectory(), 'keys')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, 'id_ed25519')
  if (!existsSync(path)) await runner.run('ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', 'mercury-host', '-f', path], signal)
  chmodSync(path, 0o600)
  const publicKey = (await runner.run('ssh-keygen', ['-y', '-f', path], signal)).trim()
  if (!/^ssh-ed25519 [A-Za-z0-9+/=]+(?: |$)/.test(publicKey)) throw new Error('Could not read the host SSH public key.')
  return { path, publicKey }
}
export async function inspectSsh(target: SshTarget, runner: HostRunner, signal: AbortSignal, boxOs?: 'darwin' | 'linux' | 'windows'): Promise<{ gpus: { name: string; memory: number }[]; docker: boolean; facts?: string }> {
  if (boxOs) {
    const facts = await inspectBoxMachine(target, boxOs, runner, signal)
    const gpus = facts.split('\n').flatMap(line => { const match = /^GPU (.+),\s*([0-9.]+)\s*$/.exec(line); return match ? [{ name: match[1]!.trim(), memory: Math.ceil(Number(match[2]) / 1024) }] : [] })
    return { facts, gpus, docker: facts.includes('DOCKER_ENGINE_PRESENT') }
  }
  const output = await runner.run('ssh', [...sshArguments(target), 'nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits && if command -v docker >/dev/null && docker info >/dev/null 2>&1; then echo DOCKER_ENGINE_PRESENT; fi'], signal)
  const gpus = output.split('\n').flatMap(line => { const match = /^(.+),\s*([0-9.]+)\s*$/.exec(line); return match ? [{ name: match[1]!.trim(), memory: Math.ceil(Number(match[2]) / 1024) }] : [] })
  if (!gpus.length) throw new Error('nvidia-smi did not report a GPU. Check the SSH user and NVIDIA driver.')
  return { gpus, docker: output.includes('DOCKER_ENGINE_PRESENT') }
}
export function fitsSsh(recipe: HostRecipe, gpus: { name: string; memory: number }[]): boolean { return gpus.filter(gpu => recipeFits(recipe, gpu.name, gpu.memory, recipe.count)).length >= recipe.count }
const engineCausePattern = /GGML_ASSERT|terminate called|what\(\):|error loading model|failed to load (?:model|weights)|llama_model_load: error|CUDA error|CUDA_ERROR_|out of memory|OutOfMemoryError|\bOOM\b|\.(?:c|cpp|cu|cuh|h|hpp):\d+: /i
const engineCauseGrep = 'GGML_ASSERT|terminate called|error loading model|failed to load (model|weights)|llama_model_load: error|CUDA error|CUDA_ERROR_|out of memory|OutOfMemoryError|(^|[^A-Za-z])OOM([^A-Za-z]|$)|\\.(c|cpp|cu|cuh|h|hpp):[0-9]+: '
const engineWarningPattern = /^(?:\[rank\d+\]:)?\[W\d{4} |\b[A-Za-z]*Warning\b|\bWARN(?:ING)?\b/
const engineWarningGrep = '(^|[^A-Za-z])(\\[rank[0-9]+\\]:)?\\[W[0-9]{4} |[A-Za-z]*Warning([^A-Za-z]|$)|(^|[^A-Za-z])WARN(ING)?([^A-Za-z]|$)'
const fatalEngineLine = (line: string): boolean => Boolean(line) && !line.startsWith('MERCURY_') && engineCausePattern.test(line) && !engineWarningPattern.test(line)
const ENGINE_START_MARK = 'MERCURY_STEP starting engine'
const stackFramePattern = /^(?:(?:\S+\([^()]*\))?\[0x[0-9a-f]+\]|#\d+\s+0x[0-9a-f]+\b.*|\[New LWP \d+\]|Thread \d+ \(Thread 0x[0-9a-f]+.*|\[Thread debugging using libthread_db enabled\]|Using host libthread_db library .*)$/
const unknownLayoutPattern = /unknown model architecture|unsupported model architecture|missing tensor info mapping|wrong number of tensors|are not supported for now|unsupported architecture/i
function engineCauseCommand(engineLog: string): string {
  const log = quote(engineLog)
  const sinceStart = 'tail -n "+${start:-1}" ' + log + ' 2>/dev/null'
  return 'start="$(grep -n -F ' + quote(ENGINE_START_MARK) + ' ' + log + ' 2>/dev/null | tail -n 1 | cut -d: -f1)"; at="$(' + sinceStart + ' | grep -n -i -E ' + quote(engineCauseGrep) + ' | grep -v -E ' + quote(engineWarningGrep) + ' | head -n 1 | cut -d: -f1)"; if test -n "$at"; then ' + sinceStart + ' | sed -n "${at},$((at+1))p" | cut -c1-400 | sed ' + quote('s/^/MERCURY_ENGINE_CAUSE /') + '; fi; unused="$(grep -c ' + quote('unused tensor') + ' ' + log + ' 2>/dev/null)"; if test "${unused:-0}" -gt 0 2>/dev/null; then printf ' + quote('MERCURY_UNUSED_TENSORS %s %s\\n') + ' "$unused" "$(grep -m 1 -o ' + quote('unused tensor [^ ]*') + ' ' + log + ' | cut -d" " -f3)"; fi'
    + '; grep -o -E ' + quote('max_total_num_tokens=[0-9]+.*') + ' ' + log + ' 2>/dev/null | tail -n 1 | cut -c1-300 | sed ' + quote('s/^/MERCURY_ENGINE_PLAN /') + '; grep -E ' + quote('(Prefill|Decode) batch') + ' ' + log + ' 2>/dev/null | tail -n 1 | cut -c1-400 | sed ' + quote('s/^/MERCURY_ENGINE_BATCH /')
}
const oomPattern = /out of memory|OutOfMemoryError|\bOOM\b/i
function engineCause(text: string): { cause?: string; tail: string; unused?: { count: number; example?: string }; oom: boolean } {
  const lines = text.split('\n').map(line => line.trim())
  const marked = lines.filter(line => line.startsWith('MERCURY_ENGINE_CAUSE ')).map(line => line.slice('MERCURY_ENGINE_CAUSE '.length).trim())
  const markedCause = marked[0] && !engineWarningPattern.test(marked[0]) ? marked[0] : undefined
  const sinceStart = lines.slice(lines.findLastIndex(line => line.startsWith(ENGINE_START_MARK)) + 1)
  let cause = markedCause || sinceStart.find(fatalEngineLine)
  const next = markedCause ? marked[1] : cause ? sinceStart[sinceStart.indexOf(cause) + 1]?.trim() : undefined
  if (cause && next && /^what\(\):/.test(next)) cause += ' · ' + next.replace(/^what\(\):\s*/, '')
  const unusedMark = /^MERCURY_UNUSED_TENSORS (\d+)(?: (\S+))?$/m.exec(text)
  const unusedLines = lines.filter(line => /unused tensor/.test(line))
  const unused = unusedMark ? { count: Number(unusedMark[1]), example: unusedMark[2] } : unusedLines.length ? { count: unusedLines.length, example: /unused tensor (\S+)/.exec(unusedLines[0]!)?.[1] } : undefined
  const tail = lines.filter(line => line && !line.startsWith('MERCURY_') && line !== 'launch.log:' && !stackFramePattern.test(line) && !/unused tensor/.test(line) && !engineWarningPattern.test(line)).slice(-8).join(' · ')
  return { cause, tail, unused, oom: Boolean(cause && oomPattern.test(cause)) }
}
function engineDeathWords(text: string, recipe: Pick<HostRecipe, 'engine'>): string {
  const { cause, tail, unused, oom } = engineCause(text)
  return 'the engine died loading the weights: ' + (cause || tail || 'the engine process exited')
    + (unused ? ' · the engine set aside ' + unused.count + ' tensor' + (unused.count === 1 ? '' : 's') + ' it does not use' + (unused.example ? ' (e.g. ' + unused.example + ')' : '') : '')
    + (cause && unknownLayoutPattern.test(cause) ? ' · the engine does not know this file’s layout; it needs a newer ' + (recipe.engine === 'llamacpp' ? 'llama.cpp' : recipe.engine ?? 'engine') + ' than the engine image carries' : '')
    + (oom ? ' · the shape was too small for this quality; choose a larger GPU shape' : '')
}
const gbWords = (bytes: number): string => (bytes / 1e9).toFixed(1) + ' GB'
function shortEngineLine(line: string): string {
  return line.trim()
    .replace(/^(?:\[rank\d+\]:)?(?:\[[A-Z]\d{4} [\d:.]+ [^\]]*\])?\s*/, '')
    .replace(/^\[\d{4}-\d{2}-\d{2} [\d:.]+(?: [^\]]*)?\]\s*/, '')
    .replace(/\b(\d{9,})(?: bytes)?\b/g, (_match, digits: string) => gbWords(Number(digits)))
    .replace(/\.$/, '')
    .slice(0, 220)
}
function engineTokenFacts(text: string): Pick<HostEngineDeathFacts, 'contextTokens' | 'budgetTokens' | 'poolTokens'> {
  const plan = /^MERCURY_ENGINE_PLAN (.+)$/m.exec(text)?.[1]
  const batch = /^MERCURY_ENGINE_BATCH (.+)$/m.exec(text)?.[1]
  const read = (source: string | undefined, pattern: RegExp): number | undefined => { const value = source ? Number(pattern.exec(source)?.[1]) : NaN; return Number.isFinite(value) && value > 0 ? value : undefined }
  const poolTokens = read(plan, /max_total_num_tokens=(\d+)/)
  const budgetTokens = read(plan, /context_len=(\d+)/)
  const usage = read(batch, /(?:full )?token usage: ([\d.]+)/)
  const held = (read(batch, /#cached-token: (\d+)/) ?? 0) + (read(batch, /#new-token: (\d+)/) ?? 0)
  const contextTokens = usage !== undefined && poolTokens !== undefined ? Math.max(Math.round(usage * poolTokens), held) : held || undefined
  return { ...(contextTokens ? { contextTokens } : {}), ...(budgetTokens ? { budgetTokens } : {}), ...(poolTokens ? { poolTokens } : {}) }
}
export class HostEngineDeath extends Error {
  readonly facts: HostEngineDeathFacts
  constructor(message: string, facts: HostEngineDeathFacts) { super(message); this.name = 'HostEngineDeath'; this.facts = facts }
}
function engineDeathAfterReadyWords(text: string): HostEngineDeath {
  const { cause, tail, oom } = engineCause(text)
  const facts: HostEngineDeathFacts = { at: Date.now(), line: shortEngineLine(cause || tail || 'the engine process exited'), oom, ...engineTokenFacts(text) }
  return new HostEngineDeath('the engine died after setup: ' + facts.line + (oom ? ' · ' + hostEngineOomWords(facts) : ''), facts)
}
function engineFailure(text: string, recipe: HostRecipe, exited = false): Error | undefined {
  if (/MERCURY_(STALL|PARTIAL) /.test(text)) return new Error(downloadFailure(text, recipe).words)
  if (!exited && !engineCause(text).cause) return
  return new Error(engineDeathWords(text, recipe))
}
const engineCacheExports = (cache: string): string => 'mkdir -p ' + quote(cache) + '\n' + [['SGLANG_CACHE_DIR', cache + '/sglang'], ['SGLANG_DG_CACHE_DIR', cache + '/sglang/deep_gemm'], ['SGL_DG_CACHE_DIR', cache + '/sglang/deep_gemm'], ['DG_JIT_CACHE_DIR', cache + '/deep_gemm'], ['FLASHINFER_WORKSPACE_BASE', cache], ['TORCHINDUCTOR_CACHE_DIR', cache + '/inductor'], ['TRITON_CACHE_DIR', cache + '/triton'], ['CUDA_CACHE_PATH', cache + '/nv'], ['TILELANG_CACHE_DIR', cache + '/tilelang'], ['VLLM_CACHE_ROOT', cache + '/vllm']].map(([name, value]) => 'export ' + name + '=' + quote(value!) + '\n').join('') + "echo 'MERCURY_STEP engine cache on the kept volume · compiled kernels can be reused on later boots; graph capture still runs'\n"
export async function startHostEngine(target: SshTarget, recipe: HostRecipe, runner: HostRunner, signal: AbortSignal, docker: boolean, pod: boolean, bank?: string, keptWeights?: string, cluster?: { nodes: number; rank: number; head: string; address: string }, engineCache?: string): Promise<void> {
  if (!pod && !docker && !recipe.pythonInstall) throw new Error('This recipe requires its preview Docker image. Install Docker with NVIDIA GPU access, or choose another recipe.')
  const dir = '/workspace/mercury-host/' + recipe.id
  const args = sshArguments(target)
  const launchLog = quote(dir + '/launch.log')
  const prepare = 'mkdir -p ' + quote(dir) + ' || exit 1; exec 2>' + launchLog + '; trap ' + quote('cat ' + launchLog) + ' EXIT; set -e; if ! command -v setsid >/dev/null || ! command -v curl >/dev/null; then if test "$(id -u)" = 0 && command -v apt-get >/dev/null; then apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y util-linux curl; else echo "Install setsid and curl and make /workspace writable for this SSH user." >&2; exit 1; fi; fi'
  try { await runner.run('ssh', [...args, prepare], signal, 300_000) } catch (error) { throw new Error('launch.log: ' + String(error)) }
  if (bank) {
    const local = resolve(bank)
    if (recipe.weightFile) {
      const first = join(local, recipe.weightFile)
      const parts = /-00001-of-(\d+)\.gguf$/.exec(first)
      if (!existsSync(first)) throw new Error('The bank folder must contain the selected GGUF quant and all its shards.')
      if (parts) for (let part = 1; part <= Number(parts[1]); part++) if (!existsSync(first.replace('-00001-of-', '-' + String(part).padStart(5, '0') + '-of-'))) throw new Error('A GGUF shard is missing from the bank folder.')
      if (recipe.mmproj && (!existsSync(join(local, recipe.mmproj)) || statSync(join(local, recipe.mmproj)).size === 0)) throw new Error('The bank folder is missing the vision projector: ' + recipe.mmproj)
    } else {
      const config = JSON.parse(readFileSync(join(local, 'config.json'), 'utf8')) as { _name_or_path?: string }
      if (config._name_or_path?.includes('/') && config._name_or_path !== recipe.model) throw new Error('The bank config names another model: ' + config._name_or_path)
      const indexPath = join(local, 'model.safetensors.index.json')
      const files = existsSync(indexPath) ? Object.values((JSON.parse(readFileSync(indexPath, 'utf8')) as { weight_map: Record<string, string> }).weight_map) : ['model.safetensors']
      for (const file of new Set(files)) if (!/^[a-zA-Z0-9_.-]+$/.test(file) || !existsSync(join(local, file)) || statSync(join(local, file)).size === 0) throw new Error('A weight shard is missing from the bank folder.')
    }
    const allFiles = collectLocalBankFiles(local)
    const sumsPath = join(local, 'SHA256SUMS')
    let checksums: { text: string; sums: Map<string, string> } | undefined
    if (existsSync(sumsPath)) {
      const text = readFileSync(sumsPath, 'utf8')
      const sums = parseBankSums(text)
      if (sums.size > 0 && [...sums.keys()].every(file => allFiles.includes(file))) checksums = { text, sums }
    }
    await sendFilesOverSsh({
      target,
      runner,
      signal,
      localRoot: local,
      remoteRoot: dir + '/weights',
      files: checksums ? allFiles.filter(file => file !== 'SHA256SUMS') : allFiles,
      timeoutMs: 12 * 3600_000,
      ...(checksums ? { checksums } : {}),
    })
  }
  for (const write of hostRecipeFileWrites(recipe, dir)) await runner.run('ssh', [...args, write], signal)
  const probe = 'if command -v llama-server >/dev/null 2>&1; then echo MERCURY_PREBUILT_ENGINE yes; fi'
  const prebuilt = recipe.engine === 'llamacpp' && /^MERCURY_PREBUILT_ENGINE yes$/m.test(await runner.run('ssh', [...args, docker && !pod ? 'docker run --rm --entrypoint bash ' + quote(recipe.image) + ' -c ' + quote(probe) : probe], signal, 300_000))
  let script = hostEngineScript(recipe, dir, { prebuilt, pod, host: '127.0.0.1', bank, keptWeights, cluster, engineCache })
  if (docker && !pod) script = 'docker run --rm --gpus all --ipc=host --network=host -v /workspace:/workspace -e HF_HOME=/workspace/huggingface --entrypoint bash ' + quote(recipe.image) + ' -c ' + quote(script) + '\nwait\n'
  else if (!pod) script = 'set -e\n' + recipe.pythonInstall + '\nexport PATH=/workspace/mercury-host/venv/bin:$PATH\n' + script
  const scriptPath = quote(dir + '/engine.sh')
  const pidPath = quote(dir + '/engine.pid')
  const match = quote('[b]ash ' + dir + '/engine.sh')
  const remote = 'mkdir -p ' + quote(dir) + ' || exit 1; exec 2>>' + launchLog + '; set -e; trap ' + quote('cat ' + launchLog) + ' EXIT; if test -s ' + pidPath + ' && kill -0 "$(cat ' + pidPath + ')" 2>/dev/null && pgrep -f -- ' + match + ' >/dev/null; then echo "Engine job already running"; exit 0; fi; printf %s ' + quote(script) + ' > ' + scriptPath + '; nohup setsid bash ' + scriptPath + ' > ' + quote(dir + '/engine.log') + ' 2>&1 < /dev/null & echo $! > ' + pidPath + '; sleep 5; if ! kill -0 "$(cat ' + pidPath + ')" 2>/dev/null || ! pgrep -f -- ' + match + ' >/dev/null; then echo "Engine launch failed; launch.log:"; cat ' + launchLog + '; tail -n 20 ' + quote(dir + '/engine.log') + '; exit 1; fi'
  try { await runner.run('ssh', [...args, remote], signal) } catch (error) { throw engineFailure(String(error), recipe, String(error).includes('Engine launch failed')) ?? new Error('launch.log: ' + String(error)) }
}
export const hostRecipeFileWrites = (recipe: HostRecipe, dir: string): string[] => Object.entries(recipe.files ?? {}).map(([file, content]) => 'printf %s ' + quote(content) + ' > ' + quote(dir + '/' + file))
export function hostEngineScript(recipe: HostRecipe, dir: string, run: { prebuilt: boolean; pod: boolean; host: string; bank?: string; keptWeights?: string; cluster?: { nodes: number; rank: number; head: string; address: string }; engineCache?: string }): string {
  const { prebuilt, pod, host, bank, keptWeights, cluster, engineCache } = run
  const localWeights = Boolean(bank || keptWeights || recipe.weightsGb || cluster)
  const model = keptWeights ?? (localWeights ? dir + '/weights' : recipe.model)
  const distributed = cluster ? recipe.engine === 'vllm'
    ? ['--nnodes', String(cluster.nodes), '--node-rank', String(cluster.rank), '--master-addr', cluster.head, ...(cluster.rank > 0 ? ['--headless'] : [])]
    : ['--nnodes', String(cluster.nodes), '--node-rank', String(cluster.rank), '--dist-init-addr', cluster.head + ':20000'] : []
  const engine = (recipe.engine === 'llamacpp'
    ? [prebuilt ? 'llama-server' : '/workspace/mercury-host/llama.cpp/build/bin/llama-server', '--model', (keptWeights ?? dir + '/weights') + '/' + recipe.weightFile, ...(recipe.mmproj ? ['--mmproj', (keptWeights ?? dir + '/weights') + '/' + recipe.mmproj] : []), ...(recipe.chatTemplateFile ? ['--jinja', '--chat-template-file', (keptWeights ?? dir + '/weights') + '/' + recipe.chatTemplateFile] : []), '--alias', recipe.model + ':' + posix.dirname(recipe.weightFile!), ...recipe.flags, '--host', host, '--port', '30000']
    : [...(recipe.engine === 'vllm' ? ['vllm', 'serve', model] : ['sglang', 'serve', '--model-path', model]), ...(localWeights ? ['--served-model-name', recipe.model] : []), ...recipe.flags, ...distributed, '--host', host, '--port', '30000']).map(quote).join(' ')
  const download = keptWeights ? "echo 'MERCURY_STEP weights kept · verified · download skipped'" : bank ? 'true' : recipe.engine === 'llamacpp' ? (prebuilt ? 'hf download ' : '/workspace/mercury-host/hf/bin/hf download ') + hfDownloadArgs({ model: recipe.model, include: [recipe.include!, ...(recipe.mmproj ? [recipe.mmproj] : []), ...(recipe.chatTemplateFile ? [recipe.chatTemplateFile] : [])], localDir: dir + '/weights' }).map(quote).join(' ') : 'hf download ' + hfDownloadArgs({ model: recipe.model, ...(localWeights ? { localDir: dir + '/weights' } : {}) }).map(quote).join(' ')
  const guardedDownload = bank || keptWeights ? download : 'python3 -c ' + quote(hostDownloadScript(download, dir + '/weights', recipe))
  const install = prebuilt ? undefined : recipe.install?.replace(' && cmake ', " && echo 'MERCURY_STEP building llama.cpp' && cmake ")
  const imagePath = pod ? 'if test -r /proc/1/environ; then image_path="$(tr \'\\0\' \'\\n\' < /proc/1/environ | sed -n \'s/^PATH=//p\')"; if test -n "$image_path"; then export PATH="$image_path:$PATH"; fi; fi\n' : ''
  const script = 'set -e\n' + imagePath + 'export PATH=/usr/local/cuda/bin:$PATH CUDACXX=/usr/local/cuda/bin/nvcc\nexport HF_HOME=/workspace/huggingface\n' + (engineCache ? engineCacheExports(engineCache) : '') + Object.entries(recipe.environment ?? {}).map(([name, value]) => 'export ' + name + '=' + quote(value) + '\n').join('') + (prebuilt ? "echo 'MERCURY_STEP using prebuilt engine'\n" : "echo 'MERCURY_STEP installing'\n") + (install ? '( ' + install + ' )\n' : '') + "echo 'MERCURY_STEP downloading weights'\n" + guardedDownload + '\n' + "echo 'MERCURY_STEP starting engine'\n" + engine + '\nwait\n'
  if (!cluster) return script
  const network = 'export SGLANG_HOST_IP=' + quote(cluster.address) + '\nexport VLLM_HOST_IP=' + quote(cluster.address) + '\n' + 'export NCCL_SOCKET_IFNAME="$(ip -o -4 addr show | grep -F ' + quote(' ' + cluster.address + '/') + ' | awk ' + quote('{split($2,a,"@"); print a[1]; exit}') + ')"\ntest -n "$NCCL_SOCKET_IFNAME"\nexport GLOO_SOCKET_IFNAME="$NCCL_SOCKET_IFNAME"\n'
  return 'set -e\n' + network + script
}
const ENGINE_PROGRESS_GRACE_MS = 10 * 60_000
function enginePollCommand(dir: string): string {
  const pid = '"$(cat ' + quote(dir + '/engine.pid') + ')"'
  return 'tail -n 8 ' + quote(dir + '/engine.log') + '; tail -n 8 ' + quote(dir + '/launch.log') + ' 2>/dev/null; dead=; if ! kill -0 ' + pid + ' 2>/dev/null || ! ps -p ' + pid + ' -o args= | grep -F -- ' + quote(dir + '/engine.sh') + ' >/dev/null; then echo MERCURY_ENGINE_EXITED; dead=1; fi; if test -n "$dead" || tail -n 8 ' + quote(dir + '/engine.log') + ' 2>/dev/null | grep -i -E ' + quote(engineCauseGrep) + ' | grep -q -v -E ' + quote(engineWarningGrep) + '; then ' + engineCauseCommand(dir + '/engine.log') + '; fi'
}
export async function engineDeathAfterReady(target: SshTarget, recipe: HostRecipe, runner: HostRunner, signal: AbortSignal, onLog?: (text: string) => void): Promise<HostEngineDeath | undefined> {
  const log = await runner.run('ssh', [...sshArguments(target), enginePollCommand('/workspace/mercury-host/' + recipe.id)], signal)
  onLog?.(log)
  if (!log.includes('MERCURY_ENGINE_EXITED')) return
  return engineDeathAfterReadyWords(log)
}
export async function waitHostEngine(target: SshTarget, recipe: HostRecipe, runner: HostRunner, signal: AbortSignal, pauseMs = 5000, timeoutMs = 90 * 60_000, onLog: (text: string) => void = () => {}, progressGraceMs = ENGINE_PROGRESS_GRACE_MS): Promise<void> {
  const started = Date.now()
  let last = ''
  let previous: string[] = []
  let progressedAt = started
  let progressed = false
  const dir = '/workspace/mercury-host/' + recipe.id
  const minutes = (ms: number): string => (ms >= 60_000 ? Math.round(ms / 60_000) + ' min' : Math.max(1, Math.round(ms / 1000)) + ' s')
  const notReady = (): Error => new Error('Engine not ready. The engine printed nothing new for ' + minutes(Date.now() - progressedAt) + ' after its ' + minutes(timeoutMs) + ' setup budget; it may still be loading on the machine. Last engine lines: ' + last)
  await pollUntil(
    async () => {
      if (!(Date.now() - started < timeoutMs || progressed && Date.now() - progressedAt < progressGraceMs)) throw notReady()
      const log = await runner.run('ssh', [...sshArguments(target), enginePollCommand(dir)], signal)
      const rows = log.trimEnd().split('\n')
      let overlap = Math.min(previous.length, rows.length)
      while (overlap && previous.slice(-overlap).join('\n') !== rows.slice(0, overlap).join('\n')) overlap--
      if (overlap < rows.length) { onLog(rows.slice(overlap).join('\n')); if (previous.length) { progressedAt = Date.now(); progressed = true } }
      previous = rows
      const failed = engineFailure(log, recipe, log.includes('MERCURY_ENGINE_EXITED'))
      if (failed) throw failed
      try { await runner.run('ssh', [...sshArguments(target), 'curl -fsS --max-time 10 http://127.0.0.1:30000/health && curl -fsS --max-time 10 http://127.0.0.1:30000/v1/models'], signal); return true } catch (error) { last = String(error) }
      last = log || last
      if (!(Date.now() - started < timeoutMs || progressed && Date.now() - progressedAt < progressGraceMs)) throw notReady()
    },
    pauseMs,
    Infinity,
    () => { throw notReady() },
    { signal },
  )
}
export async function openHostTunnel(id: string, target: SshTarget, runner: HostRunner, signal: AbortSignal, preferredPort?: number, service: { port: number; path: string; headers?: Record<string, string> } = { port: 30000, path: '/v1/models' }): Promise<number> {
  tunnels.get(id)?.stop()
  const port = await new Promise<number>((resolve, reject) => { const server = createServer(); server.once('error', reject); server.listen(preferredPort ?? 0, '127.0.0.1', () => { const address = server.address(); const port = typeof address === 'object' && address ? address.port : 0; server.close(() => resolve(port)) }) })
  const args = sshArguments(target)
  const tunnel = runner.tunnel(['-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3', '-L', '127.0.0.1:' + port + ':127.0.0.1:' + service.port, ...args])
  try {
    let tries = 0
    return await pollUntil(
      async () => {
        const failed = tunnel.failed(); if (failed) throw new Error(failed)
        try { const response = await fetch('http://127.0.0.1:' + port + service.path, { signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]), redirect: 'error', headers: service.headers }); if (response.ok) { tunnels.get(id)?.stop(); tunnels.set(id, tunnel); return port } } catch (error) { passedOver(error) }
        if (++tries >= 100) throw new Error('The SSH tunnel did not answer on local port ' + port)
      },
      100,
      Infinity,
      () => { throw new Error('The SSH tunnel did not answer on local port ' + port) },
      { signal },
    )
  } catch (error) { tunnel.stop(); throw error }
}
export function closeHostTunnel(id: string): void { tunnels.get(id)?.stop(); tunnels.delete(id) }

const boxInspectionScript = `set -eu
export PATH=$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.lmstudio/bin:/Applications/Ollama.app/Contents/Resources
printf 'OS '; uname -s
printf 'ARCH '; uname -m
printf 'HOME %s\\n' "$HOME"
printf 'UID '; id -u
case "$(uname -s)" in
Darwin) printf 'MEMORY '; sysctl -n hw.memsize; printf 'DISPLAYS '; system_profiler SPDisplaysDataType -json | tr '\\n' ' '; printf '\\n' ;;
Linux) awk '/MemTotal:/ {printf "MEMORY %.0f\\n", $2 * 1024}' /proc/meminfo ;;
esac
if command -v nvidia-smi >/dev/null; then nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits | sed 's/^/GPU /'; fi
if command -v docker >/dev/null && docker info >/dev/null 2>&1; then echo DOCKER_ENGINE_PRESENT; fi
for pair in ollama:ollama:11434 llamacpp:llama-server:30000 lmstudio:lms:1234 vllm:vllm:8000 sglang:sglang:30000; do
kind=$(printf %s "$pair" | cut -d: -f1); bin=$(printf %s "$pair" | cut -d: -f2); port=$(printf %s "$pair" | cut -d: -f3)
path=$(command -v "$bin" || true)
if test -n "$path"; then out=$("$path" --version 2>&1 || true); version=$(printf '%s\\n' "$out" | grep -i -m 1 'version' || printf '%s\\n' "$out" | head -n 1); printf 'ENGINE %s|%s|%s|%s\\n' "$kind" "$path" "$(printf %s "$version" | tr '|' '/')" "$port"; fi
done
for bank in "$HOME/mercury-model-bank" "$HOME/models" /Volumes/*/mercury-model-bank /mnt/*/mercury-model-bank; do
if test -d "$bank"; then printf 'BANK %s\\n' "$bank"; fi
done`

const windowsBoxInspectionScript = `$ErrorActionPreference = 'Stop'
'OS windows'
'ARCH ' + $env:PROCESSOR_ARCHITECTURE
'HOME ' + $HOME
'MEMORY ' + (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) { & nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits | ForEach-Object { 'GPU ' + $_ } } else { Get-CimInstance Win32_VideoController | ForEach-Object { 'GPU ' + $_.Name + ', ' + ([double]$_.AdapterRAM / 1MB) } }
foreach ($row in @(@('ollama','ollama',11434),@('llamacpp','llama-server',30000),@('lmstudio','lms',1234),@('vllm','vllm',8000),@('sglang','sglang',30000))) {
$cmd = Get-Command $row[1] -ErrorAction SilentlyContinue
if ($cmd) { $ErrorActionPreference = 'Continue'; $lines = @(& $cmd.Source --version 2>&1 | ForEach-Object { "$_" }); $ErrorActionPreference = 'Stop'; $version = @(@($lines | Where-Object { $_ -match 'version' }) + $lines) | Select-Object -First 1; 'ENGINE ' + $row[0] + '|' + $cmd.Source + '|' + ("$version" -replace '\\|','/') + '|' + $row[2] }
}
foreach ($path in @((Join-Path $HOME 'mercury-model-bank'),(Join-Path $HOME 'models'))) { if (Test-Path -LiteralPath $path -PathType Container) { 'BANK ' + $path } }`

export async function inspectBoxMachine(target: SshTarget | undefined, os: 'darwin' | 'linux' | 'windows' | undefined, runner: HostRunner, signal: AbortSignal): Promise<string> {
  const windows = os === 'windows' || !target && process.platform === 'win32'
  const args = windows ? ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(windowsBoxInspectionScript, 'utf16le').toString('base64')] : ['-c', boxInspectionScript]
  if (target) return runner.run('ssh', [...sshArguments(target), windows ? 'powershell.exe ' + args.join(' ') : '/bin/sh -c ' + quote(boxInspectionScript)], signal, 60_000)
  return runner.run(windows ? 'powershell.exe' : '/bin/sh', args, signal, 60_000)
}

export class HostTuneUnchanged extends Error {}
const processTable = `def is_llama(argv):
    return bool(argv) and pathlib.PurePosixPath(argv[0]).name == 'llama-server'
def processes():
    rows = []
    if os.path.isdir('/proc'):
        for entry in os.listdir('/proc'):
            if not entry.isdigit():
                continue
            try:
                stat = pathlib.Path('/proc', entry, 'stat').read_text()
                argv = pathlib.Path('/proc', entry, 'cmdline').read_bytes().decode(errors='replace').split('\\0')
            except OSError:
                continue
            fields = stat[stat.rfind(')') + 2:].split()
            rows.append((int(entry), int(fields[2]), fields[0], [arg for arg in argv if arg]))
    else:
        listing = subprocess.run(['ps', '-A', '-o', 'pid=,pgid=,stat=,command='], capture_output=True, text=True).stdout
        for line in listing.splitlines():
            parts = line.split(None, 3)
            if len(parts) >= 3:
                rows.append((int(parts[0]), int(parts[1]), parts[2][:1], parts[3].split() if len(parts) > 3 else []))
    return [row for row in rows if row[2] != 'Z']
`
export async function restartHostScript(target: SshTarget, recipe: HostRecipe, runner: HostRunner, signal: AbortSignal, mode: { restore: boolean; token: string }): Promise<void> {
  const dir = '/workspace/mercury-host/' + recipe.id
  const rewrite = `import fcntl, json, os, pathlib, shlex, shutil, signal, subprocess, sys, time, urllib.request
p = pathlib.Path(${JSON.stringify(dir)})
engine_url = 'http://127.0.0.1:30000'
restore = ${mode.restore ? 'True' : 'False'}
token = ${JSON.stringify(mode.token)}
script = p / 'engine.sh'
backup = p / 'engine.pre-tune.sh'
marker = p / 'engine.pre-tune.id'
weights = str(p / 'weights')
${processTable}
def unchanged(reason):
    print('MERCURY_TUNE_UNCHANGED ' + reason)
    sys.exit(3)
def serving():
    try:
        with urllib.request.urlopen(engine_url + '/v1/models', timeout=10) as response:
            return response.status == 200
    except Exception:
        return False
lock = open(p / 'engine.lock', 'w')
fcntl.flock(lock, fcntl.LOCK_EX)
if restore and (not marker.exists() or marker.read_text() != token):
    unchanged('this reload saved no launch script, so there is nothing to undo')
try:
    text = (backup if restore else script).read_text()
except OSError as error:
    unchanged('the launch script cannot be read: ' + str(error))
engine = None
for line in text.splitlines():
    try:
        args = shlex.split(line)
    except ValueError:
        continue
    if args[:1] == ['exec']:
        args = args[1:]
    if is_llama(args):
        engine = args
        break
if engine is None:
    unchanged('the launch script has no llama-server command')
if not restore:
    flags = json.loads(${JSON.stringify(JSON.stringify(recipe.flags))})
    for name in ['--ctx-size', '--parallel', '--chat-template-kwargs']:
        if name in flags:
            value = flags[flags.index(name) + 1]
            if name in engine:
                at = engine.index(name)
                engine[at:at + 2] = [name, value]
            else:
                engine.extend([name, value])
leader = None
if (p / 'engine.pid').exists():
    try:
        pid = int((p / 'engine.pid').read_text().strip())
    except ValueError:
        unchanged('engine.pid does not hold a process id')
    leader = next((row for row in processes() if row[0] == pid), None)
group = None
if leader is not None:
    command = ' '.join(leader[3])
    if leader[0] <= 1 or str(script) not in command and not (is_llama(leader[3]) and weights in command):
        unchanged('engine.pid names a process that is not this engine')
    if leader[1] != leader[0]:
        unchanged('the engine is not its own process group')
    group = leader[0]
strays = [row[0] for row in processes() if row[1] != group and is_llama(row[3]) and weights in ' '.join(row[3])]
if strays:
    unchanged('another engine for these weights is running as process ' + str(strays[0]))
if not restore and (group is None or not serving()):
    unchanged('the engine is not serving; Tune reloads a running engine, and Resume setup starts a stopped one')
next_script = 'set -e\\n' + ''.join(line + '\\n' for line in text.splitlines() if line.startswith('export ')) + ${JSON.stringify("echo '" + ENGINE_START_MARK + "'\n")} + shlex.join(engine) + '\\nwait\\n'
if restore and group is not None and script.read_text() == next_script:
    unchanged('the launch script was never changed')
if not restore:
    shutil.copy2(script, backup)
    marker.write_text(token)
staged = p / 'engine.tuning.sh'
staged.write_text(next_script)
staged.chmod(0o700)
os.replace(staged, script)
def stopped(sig, seconds):
    try:
        os.killpg(group, sig)
    except ProcessLookupError:
        return True
    deadline = time.monotonic() + seconds
    while any(row[1] == group for row in processes()):
        if time.monotonic() > deadline:
            return False
        time.sleep(0.2)
    return True
if group is not None and not stopped(signal.SIGTERM, 60) and not stopped(signal.SIGKILL, 15):
    raise RuntimeError('the previous engine did not stop, so no second engine was started')
print('MERCURY_TUNE_RESTORED ' if restore else 'MERCURY_TUNE_WRITTEN ')
`
  try { await runner.run('ssh', [...sshArguments(target), 'python3 -c ' + quote(rewrite)], signal, 120_000) } catch (error) {
    const reason = /MERCURY_TUNE_UNCHANGED ([^\n]+)/.exec(String(error))?.[1]
    if (reason) throw new HostTuneUnchanged(reason.trim())
    throw error
  }
  const remote = 'set -e; nohup setsid bash ' + quote(dir + '/engine.sh') + ' >> ' + quote(dir + '/engine.log') + ' 2>&1 < /dev/null & echo $! > ' + quote(dir + '/engine.pid') + '; sleep 1; kill -0 "$(cat ' + quote(dir + '/engine.pid') + ')"'
  await runner.run('ssh', [...sshArguments(target), remote], signal)
}
export async function readHostEngine(target: SshTarget, recipe: HostRecipe, runner: HostRunner, signal: AbortSignal): Promise<{ alive: boolean; conversations?: number; contextPerConversation?: number; effort?: string }> {
  const dir = '/workspace/mercury-host/' + recipe.id
  const read = `import json, os, pathlib, subprocess, urllib.request
p = pathlib.Path(${JSON.stringify(dir)})
engine_url = 'http://127.0.0.1:30000'
${processTable}
out = {'mark': 'MERCURY_ENGINE_READ ', 'alive': False}
try:
    group = int((p / 'engine.pid').read_text().strip())
    rows = [row for row in processes() if row[1] == group]
    out['alive'] = bool(rows)
    out['argv'] = next((row[3] for row in rows if is_llama(row[3])), [])
except (OSError, ValueError):
    pass
try:
    with urllib.request.urlopen(engine_url + '/props', timeout=10) as response:
        props = json.load(response)
    out['slots'] = props.get('total_slots')
    out['n_ctx'] = (props.get('default_generation_settings') or {}).get('n_ctx')
except Exception as error:
    out['error'] = str(error)
print(json.dumps(out))
`
  const output = await runner.run('ssh', [...sshArguments(target), 'python3 -c ' + quote(read)], signal, 60_000)
  const line = output.split('\n').find(row => row.includes('MERCURY_ENGINE_READ '))
  if (!line) throw new Error('The pod did not report its engine.')
  const reading = JSON.parse(line) as { alive?: unknown; slots?: unknown; n_ctx?: unknown; argv?: unknown }
  const argv = Array.isArray(reading.argv) ? reading.argv.filter((arg): arg is string => typeof arg === 'string') : []
  const at = argv.indexOf('--chat-template-kwargs')
  let effort: string | undefined
  try { const stated: unknown = at >= 0 ? (JSON.parse(argv[at + 1] ?? '') as { reasoning_effort?: unknown }).reasoning_effort : undefined; if (typeof stated === 'string') effort = stated } catch (error) { passedOver(error) }
  const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
  return { alive: reading.alive === true, ...(whole(reading.slots) && whole(reading.n_ctx) ? { conversations: reading.slots, contextPerConversation: reading.n_ctx } : {}), ...(effort ? { effort } : {}) }
}
