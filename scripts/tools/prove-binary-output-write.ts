#!/usr/bin/env bun
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts } from '../lib/toolVerdicts.ts'

const FIX = 'binary MCP content is written by persistBinaryContent in src/integrations/mcp/mcpOutputStorage.ts, which names the extension from the MIME type'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'binary-output-')))
const bytes = Buffer.from([0, 255, 1, 13, 10])
const server = join(scratch, 'blob-server.mjs')
writeFileSync(
  server,
  `import { createInterface } from 'node:readline'
const send = message => process.stdout.write(JSON.stringify(message) + '\\n')
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.method === 'initialize') send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'blob', version: '1.0.0' } } })
  else if (message.method === 'tools/list') send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'blob', description: 'Return five bytes under a MIME type', inputSchema: { type: 'object', properties: { mime: { type: 'string' } } } }] } })
  else if (message.method === 'tools/call') send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'resource', resource: { uri: 'file:///sample', ...(message.params.arguments.mime === undefined ? {} : { mimeType: message.params.arguments.mime }), blob: '${bytes.toString('base64')}' } }] } })
  else if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, result: {} })
})
`,
)
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 400)} — ${FIX}`}`)
}
const cases: Array<[string | undefined, string]> = [
  [' Application/PDF ; charset=binary', 'pdf'], ['text/plain', 'txt'], [undefined, 'bin'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'], ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'], ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  ['image/svg+xml', 'svg'], ['audio/ogg', 'ogg'], ['unlisted/type', 'bin'], ['text/css', 'css'], ['application/javascript', 'js'], ['text/javascript', 'js'],
  ['application/xml', 'xml'], ['text/xml', 'xml'], ['application/yaml', 'yaml'], ['text/x-yaml', 'yaml'], ['text/x-python', 'py'], ['application/typescript', 'ts'],
  ['application/sql', 'sql'], ['text/x-shellscript', 'sh'], ['application/ld+json; charset=utf-8', 'json'], ['application/atom+xml', 'xml'], ['text/x-rust', 'txt'], ['application/octet-stream', 'bin'],
]
try {
  const [verdicts] = await toolVerdicts([{ calls: cases.map(([mime]) => ({ name: 'mcp__blob__blob', input: mime === undefined ? {} : { mime } })) }], {
    argv: ['--mcp', JSON.stringify({ mcpServers: { blob: { command: 'node', args: [server] } } }), '--allowed-tools', 'mcp__blob__blob'],
    env: { HOME: join(scratch, 'home'), MERCURY_CONFIG_DIR: join(scratch, 'home', '.mercury') },
  })
  for (const [index, [mime, ext]] of cases.entries()) {
    const verdict = verdicts![index]!
    const path = /saved to (\S+?)(?:\s|$)/.exec(verdict.said)?.[1]?.replace(/[.,;]+$/, '') ?? ''
    let saved: Buffer | null = null
    try {
      saved = readFileSync(path)
    } catch {
      saved = null
    }
    check(`MCP binary content as ${mime ?? 'no MIME type'}: saved whole, byte for byte, as a .${ext} file the model is pointed to`, !verdict.refused && path.endsWith(`.${ext}`) && saved !== null && saved.equals(bytes), verdict.said)
  }
} finally {
  removeScratch(scratch)
}
console.log(`binary output write: ${failures} failed`)
process.exit(failures ? 1 : 0)
