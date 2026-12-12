#!/usr/bin/env bun
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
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

function blankDocument(pages: 1 | 2): string {
  const leaf = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources << >> >>'
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [3 0 R${pages === 2 ? ' 4 0 R' : ''}] >>`, leaf, pages === 2 ? leaf : 'null']
  let file = '%PDF-1.4\n'
  const offsets = objects.map((body, index) => {
    const at = file.length
    file += `${index + 1} 0 obj\n${body}\nendobj`.padEnd(100) + '\n'
    return `${String(at).padStart(10, '0')} 00000 n \n`
  })
  return Buffer.from(`${file}xref\n0 5\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF\n`).toString('base64')
}

async function documentFit(pair: string[]) {
  const world = worldForFit()
  const sid = '4459fc65-f651-4305-b587-4dd70b28f7da'
  await fit(world, ['--session-id', sid])
  const root = join(world.env.MERCURY_CONFIG_DIR!, 'projects')
  const file = join(root, readdirSync(root, { recursive: true, encoding: 'utf8' }).find(path => path.endsWith(`${sid}.jsonl`))!)
  const records = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const prompt = records.find(row => row.payload?.kind === 'input' && JSON.stringify(row).includes('Check the request.'))
  prompt.payload.content = [...pair.map(data => ({ kind: 'document', source: { type: 'base64', media_type: 'application/pdf', data } })), { kind: 'text', text: 'What pages?' }]
  writeFileSync(file, JSON.stringify(prompt) + '\n')
  return fit(world, ['--resume', file])
}

const one = blankDocument(1)
const two = blankDocument(2)
const forward = await documentFit([one, two])
const backward = await documentFit([two, one])
const sentBoth = (messages: string): boolean => messages.includes(one) && messages.includes(two)
check('the same three pages in two equal-size PDFs leave the same room in either order on resume', one.length === two.length && sentBoth(forward.messages) && sentBoth(backward.messages) && forward.room > 0 && forward.room === backward.room, `forward ${forward.room}, backward ${backward.room}`)

console.log(`estimated input: ${failures} failed`)
process.exit(failures ? 1 : 0)
