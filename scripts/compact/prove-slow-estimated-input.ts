#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { builtWorld, withFixtureRunner } from '../lib/builtProduct.ts'

const MODEL = 'claude-window-proof'
const WINDOW = 64_000
let failures = 0
function check(label: string, ok: boolean, detail: string): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — check requestGaugeFixed and roughTokenEstimation in src/engine`}`)
}

function worldForFit() {
  const world = builtWorld()
  writeFileSync(join(world.env.MERCURY_CONFIG_DIR!, 'settings.json'), JSON.stringify({ models: { [MODEL]: { contextWindow: WINDOW, maxOutputTokens: WINDOW } } }))
  return world
}

async function fit(world: ReturnType<typeof builtWorld>, argv: string[], env: Record<string, string> = {}) {
  return withFixtureRunner([{ kind: 'text', text: 'OK', model: MODEL }], async (runner, api) => {
    await runner.prompt('Check the request.')
    await runner.waitFor('one answer', row => row.type === 'outcome', 30_000)
    const body = api.messageRequests().find(row => !row.path.includes('count_tokens'))?.body as { max_tokens?: number; tools?: unknown; messages?: unknown } | undefined
    return { room: body?.max_tokens ?? 0, tools: JSON.stringify(body?.tools ?? []), messages: JSON.stringify(body?.messages ?? []) }
  }, { world, model: MODEL, argv, env })
}

async function schemaFit(letter: string) {
  const world = worldForFit()
  const server = join(world.cwd, 'tool.mjs')
  writeFileSync(server, `import { createInterface } from 'node:readline'
const send = row => process.stdout.write(JSON.stringify(row) + '\\n')
createInterface({ input: process.stdin }).on('line', line => {
  const { method, params, id } = JSON.parse(line)
  const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'pages', version: '1' } }
    : method === 'tools/list' ? { tools: [{ name: 'page', description: 'read', inputSchema: { type: 'object', properties: { name: { type: 'string', description: process.argv[2].repeat(1024) } } } }] } : {}
  if (id !== undefined) send({ jsonrpc: '2.0', id, result })
})`)
  const mcp = JSON.stringify({ mcpServers: { pages: { command: 'node', args: [server, letter] } } })
  return fit(world, ['--mcp', mcp], { MERCURY_TOOL_DEFER: '0' })
}

const latin = await schemaFit('x')
const han = await schemaFit('漢')
check('the fitted answer leaves room for a full token per Han character in the tool schema', latin.tools.includes('x'.repeat(1024)) && han.tools.includes('漢'.repeat(1024)) && han.room > 0 && latin.room - han.room === 768, `Latin ${latin.room}, Han ${han.room}`)

console.log(`estimated input: ${failures} failed`)
process.exit(failures ? 1 : 0)
