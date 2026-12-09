#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolVerdict } from '../lib/toolVerdicts.ts'

const WHERE = 'the per-result budget comes from toolResultBudgetsForWindow in src/tools/kit/toolLimits.ts and is applied by processPreMappedToolResultBlock in src/engine/tool-dispatch/toolResultStorage.ts'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 400)} — ${WHERE}`}`)
}
const page = (size: number, seed: number): string => {
  let text = `first of page ${seed}\n`
  for (let line = 0; text.length < size - 5; line++) text += `line ${line} of the page ${(line * 7919) % 10007}\n`
  return `${text.slice(0, size - 5)}\nlast`
}
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'window-result-budgets-')))
const server = join(scratch, 'page-server.mjs')
writeFileSync(
  server,
  `import { createInterface } from 'node:readline'
const page = ${page.toString()}
const send = message => process.stdout.write(JSON.stringify(message) + '\\n')
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.method === 'initialize') send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'pages', version: '1.0.0' } } })
  else if (message.method === 'tools/list') send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'page', description: 'Return a page of the given size', inputSchema: { type: 'object', properties: { size: { type: 'number' }, seed: { type: 'number' } } } }] } })
  else if (message.method === 'tools/call') send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: page(message.params.arguments.size, message.params.arguments.seed) }] } })
  else if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, result: {} })
})
`,
)

async function session(model: string, window: number | undefined, sizes: number[]): Promise<ToolVerdict[]> {
  const home = join(scratch, model)
  const config = join(home, '.mercury')
  const project = join(home, 'project')
  mkdirSync(project, { recursive: true })
  seedFirstRun(config, [project])
  if (window !== undefined) writeFileSync(join(config, 'settings.json'), JSON.stringify({ models: { [model]: { contextWindow: window } } }))
  const [verdicts] = await toolVerdicts(
    [{ calls: sizes.map((size, seed) => ({ name: 'mcp__pages__page', input: { size, seed } })) }],
    { model, cwd: project, env: { HOME: home, MERCURY_CONFIG_DIR: config }, argv: ['--mcp', JSON.stringify({ mcpServers: { pages: { command: 'node', args: [server] } } }), '--allowed-tools', 'mcp__pages__page'] },
  )
  return verdicts ?? []
}
const inline = (verdict: ToolVerdict | undefined, size: number, seed: number): boolean => verdict !== undefined && !verdict.refused && verdict.said === page(size, seed)
function savedWhole(verdict: ToolVerdict | undefined, size: number, seed: number): boolean {
  const path = verdict === undefined || !verdict.said.startsWith('<persisted-output>') ? undefined : /Full output saved to: (\S+)/.exec(verdict.said)?.[1]
  if (path === undefined) return false
  try {
    return (JSON.parse(readFileSync(path, 'utf8')) as Array<{ text?: string }>).map(block => block.text ?? '').join('') === page(size, seed)
  } catch {
    return false
  }
}
const shape = (verdicts: ToolVerdict[]): string => JSON.stringify(verdicts.map(verdict => verdict.said.slice(0, 60)))

try {
  const windows = [['a model whose window is not known', undefined, 50_000], ['a 64,000-token window', 64_000, 50_000], ['a 100,000-token window', 100_000, 60_000], ['a 128,000-token window', 128_000, 76_800]] as const
  const sessions = await Promise.all(windows.map(([, window, threshold]) => session(`claude-room-${window ?? 'unlisted'}`, window, [threshold, threshold + 1])))
  for (const [index, [name, , threshold]] of windows.entries()) {
    const verdicts = sessions[index]!
    check(`${name}: a ${threshold.toLocaleString('en')}-character result reaches the model whole`, inline(verdicts[0], threshold, 0), shape(verdicts))
    check(`${name}: one character more is saved to a file the model is pointed to, which holds all of it`, savedWhole(verdicts[1], threshold + 1, 1), shape(verdicts))
  }
} finally {
  removeScratch(scratch)
}
console.log(`window result budgets: ${failures} failed`)
process.exit(failures ? 1 : 0)
