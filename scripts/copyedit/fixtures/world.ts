import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { copyeditKeepNames } from '../../../src/tools/copyedit/check.ts'

type LocalRow = import('../../../src/tools/copyedit/engine.ts').CopyeditEngineRow
type Recipe = import('../../../src/tools/copyedit/engine.ts').CopyeditRecipe
type HostIo = import('../../../src/tools/copyedit/engines/local/host.ts').CopyeditHostIo

export const GIB = 1024 ** 3
export const MAC_48 = { ramBytes: 48 * GIB, usableBytes: 37.44 * GIB, gpuBytes: 37.44 * GIB }
export const AIR_8 = { ramBytes: 8 * GIB, usableBytes: 5.33 * GIB, gpuBytes: 5.33 * GIB }
export const MAC_16 = { ramBytes: 16 * GIB, usableBytes: 10.67 * GIB, gpuBytes: 10.67 * GIB }
export const WIN_16 = { ramBytes: 16 * GIB, usableBytes: 11.2 * GIB, gpuBytes: 1 * GIB }
export const ENGINE = join(import.meta.dir, 'scripted-engine.mjs')
export const DRAFT = 'Mercury is a powerful, feature-rich terminal coding harness designed to seamlessly streamline your development workflow. It ships 187 suites, and the guide is at https://example.test/docs/start.'

export function fixtureRow(id: string, recipe: Recipe, words = id): LocalRow & { data: Buffer } {
  const data = Buffer.from(`GGUF fixture weights for ${words}`)
  return { id, label: `Fixture ${words}`, repo: `fixture/${id}`, revision: 'a'.repeat(40), file: `${id}.gguf`, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), kvBytesPerToken: 0, recipe, data }
}

export function placeInBank(bank: string, row: LocalRow & { data: Buffer }, data: Buffer = row.data): string {
  const folder = join(bank, row.repo.replaceAll('/', '--'))
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, row.file), data)
  return join(folder, row.file)
}

export function engineSide(draft: string, reply: string): string {
  return copyeditKeepNames(draft).kept.reduce((text, span, at) => text.split(span).join(`{${at + 1}}`), reply)
}

export type Captured = { started?: string[]; pid?: number; stopped?: true; path?: string; body?: Record<string, unknown> }

type Scripted = string | { content: string; stop_type: string }

export function scriptedHost(scratch: string, name: string, replies: Scripted[], extra: string[] = []): { io: HostIo; captured: () => Captured[]; reply: (next: Scripted[]) => void } {
  const capture = join(scratch, `${name}.capture.jsonl`)
  const script = join(scratch, `${name}.replies.json`)
  writeFileSync(script, JSON.stringify(replies))
  return {
    io: { serverCommand: process.execPath, serverArgs: [ENGINE, ...extra, '--capture', capture, '--script', script], availableMemory: async () => 64 * GIB, cwd: scratch },
    captured: () => (existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Captured) : []),
    reply: next => writeFileSync(script, JSON.stringify(next)),
  }
}

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

export async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const { pidAlive } = await import('../../../src/platform/processes/pidAlive.ts')
  for (const until = Date.now() + ms; Date.now() < until; await pause(100)) if (!pidAlive(pid)) return true
  return !pidAlive(pid)
}

export async function stoppedEngines(captured: Captured[]): Promise<number> {
  const { supportsGracefulSigterm } = await import('../../../src/platform/host-os/processes.ts')
  if (supportsGracefulSigterm()) return captured.filter(entry => entry.stopped === true).length
  const pids = captured.filter(entry => entry.started !== undefined && entry.pid !== undefined).map(entry => entry.pid!)
  return (await Promise.all(pids.map(pid => goneWithin(pid, 3000)))).filter(Boolean).length
}

export async function endProcess(pid: number | undefined): Promise<void> {
  const { pidAlive } = await import('../../../src/platform/processes/pidAlive.ts')
  if (pid !== undefined && pidAlive(pid)) process.kill(pid)
}

export async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await new Promise<void>(resolve => child.on('exit', () => resolve()))
  return child.pid!
}

export async function plantEngine(cwd: string, name: string, owner: number): Promise<number> {
  const { servicesDir } = await import('../../../src/tools/engines/project-services/serviceManager.ts')
  const { getProcessStartToken } = await import('../../../src/daemon/control/ownerWatch.ts')
  const stray = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], { stdio: 'ignore', detached: true })
  stray.unref()
  const pid = stray.pid!
  let token: string | null = null
  for (const until = Date.now() + 5000; Date.now() < until && !token; await pause(50)) token = getProcessStartToken(pid)
  mkdirSync(servicesDir(cwd), { recursive: true })
  writeFileSync(
    join(servicesDir(cwd), `${name}.json`),
    JSON.stringify({ schema: 1, spec: { name, command: process.execPath, args: ['-e', 'keeper', '--', 'copyedit-engine', String(owner), 'llama-server'], cwd, readiness: [], readinessMode: 'all', restart: 'never', lifecycle: 'session' }, state: 'ready', pid, startToken: token, startedAt: Date.now(), stoppedAt: null, lastExitCode: null, explicitStop: false, restartCount: 0, readiness: [], logFile: join(servicesDir(cwd), `${name}.log`), ownerSessionId: null, updatedAt: Date.now() }),
  )
  return pid
}

export type Dispatched = { refused: boolean; told: string; shown: unknown }

export async function dispatch(tool: { name: string }, input: Record<string, unknown>): Promise<Dispatched> {
  const { runToolUse } = await import('../../../src/engine/tool-dispatch/toolExecution.ts')
  const { getEmptyToolPermissionContext } = await import('../../../src/tools/kit/tool.ts')
  const appState = { toolPermissionContext: getEmptyToolPermissionContext(), sessionHooks: new Map() }
  const context = { abortController: new AbortController(), getAppState: () => appState, setAppState: () => {}, messages: [], toolDecisions: new Map(), options: { tools: [tool], mcpClients: [], isNonInteractiveSession: true } }
  const rows: Array<{ type: string; message?: { content?: unknown }; toolUseResult?: unknown }> = []
  for await (const update of runToolUse({ type: 'tool_use', id: 'toolu_copyedit_proof', name: tool.name, input } as never, { uuid: 'assistant', message: { id: 'message' } } as never, (async () => ({ behavior: 'allow' })) as never, context as never)) rows.push(update.message as never)
  const row = rows.find(candidate => candidate.type === 'user')
  const block = (Array.isArray(row?.message?.content) ? row.message.content : []).find((part: { type?: string }) => part.type === 'tool_result') as { content?: unknown; is_error?: boolean } | undefined
  const told = typeof block?.content === 'string' ? block.content : JSON.stringify(block?.content ?? null)
  return { refused: block?.is_error === true, told: told.replace(/^<tool_use_error>|<\/tool_use_error>$/g, ''), shown: row?.toolUseResult }
}

export function oneSentence(text: string): boolean {
  return /^[A-Z][^\n]*[.]$/.test(text) && !/[.!?] [A-Z]/.test(text.replace(/\b(?:e\.g|i\.e|GB|GiB)\. /g, ' '))
}

export function reporter(where: string): { check: (label: string, cond: boolean, detail?: string) => void; section: (title: string) => void; done: (name: string) => never } {
  let failures = 0
  return {
    check(label, cond, detail = '') {
      if (!cond) failures++
      console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${cond ? '' : ` — ${where}${detail ? ` · ${detail.slice(0, 700)}` : ''}`}`)
    },
    section(title) {
      console.log('\n' + '─'.repeat(76) + '\n' + title)
    },
    done(name) {
      console.log(`\n${failures === 0 ? 'GREEN' : 'RED'} ${name}: ${failures} failure${failures === 1 ? '' : 's'}`)
      process.exit(failures === 0 ? 0 : 1)
    },
  }
}
