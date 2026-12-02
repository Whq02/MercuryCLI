import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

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

export type Captured = { started?: string[]; pid?: number; stopped?: true; path?: string; body?: Record<string, unknown> }

export function scriptedHost(scratch: string, name: string, replies: string[], extra: string[] = []): { io: HostIo; captured: () => Captured[]; reply: (next: string[]) => void } {
  const capture = join(scratch, `${name}.capture.jsonl`)
  const script = join(scratch, `${name}.replies.json`)
  writeFileSync(script, JSON.stringify(replies))
  return {
    io: { serverCommand: process.execPath, serverArgs: [ENGINE, ...extra, '--capture', capture, '--script', script], availableMemory: async () => 64 * GIB, cwd: scratch },
    captured: () => (existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Captured) : []),
    reply: next => writeFileSync(script, JSON.stringify(next)),
  }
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
