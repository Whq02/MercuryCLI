#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { answeredWith, frameLines, lastOutcome } from '../lib/rows.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'

const root = resolve(import.meta.dir, '..', '..')
const dist = join(root, 'dist', 'mercury.mjs')
const vendoredNode = join(root, 'dist', 'vendor', 'node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
const node = existsSync(vendoredNode) ? vendoredNode : Bun.which('node') ?? 'node'
const rare = ['Service', 'Inspect', 'Sleep']
const loadedInFull = ['ChangeSet']
const deferredNow = ['AstEdit', 'Test', 'Git', 'Debug', 'Monitor', 'Checkpoint', 'Rewind', 'LspRename', 'LspMoveSymbol', 'LspMoveFile', 'LspCodeAction', 'LspFormat', 'LspRequest', 'AstSearch', 'LspRead']
const economyDeferred = ['Crewmate', 'Skill', 'Test', 'LspRead', 'AstSearch']
const announces = (text: string, name: string): boolean => text.split('\n').some(line => line === name || line.startsWith(`${name} — `))
const announcesWithPurpose = (text: string, name: string): boolean => text.split('\n').some(line => line.startsWith(`${name} — `) && line.length > name.length + 4)
let failures = 0
function check(label: string, condition: boolean, detail = ''): void {
  if (!condition) failures++
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${label}${detail ? ': ' + detail : ''}`)
}
const distPresent = existsSync(dist)
check('the built product is present', distPresent, distPresent ? '' : `${dist} — run: bun run build.ts`)
if (!distPresent) process.exit(1)
const captured: Array<{ route: string; body: Record<string, any> }> = []
const sse = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`
const usage = { input_tokens: 8, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
const server = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', () => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    if (request.method === 'GET' && path.endsWith('/models')) {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ models: ['gpt-6-astra', 'gpt-5.2'].map(slug => ({ slug, display_name: slug, supported_reasoning_levels: ['high'], default_reasoning_level: 'high', visibility: 'list', supported_in_api: true, context_window: 272000, input_modalities: ['text', 'image'] })) }))
      return
    }
    if (request.method !== 'POST' || (!path.endsWith('/responses') && !path.endsWith('/messages'))) {
      response.writeHead(404)
      response.end('{}')
      return
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const route = path.endsWith('/responses') ? 'openai' : 'anthropic'
    captured.push({ route, body })
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    if (route === 'openai') {
      response.end([
        sse({ type: 'response.created', response: { id: 'resp_ceiling' } }),
        sse({ type: 'response.output_text.delta', delta: 'FIRST-CALL-DONE' }),
        sse({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'FIRST-CALL-DONE' }] } }),
        sse({ type: 'response.completed', response: { id: 'resp_ceiling', usage: { input_tokens: 8, output_tokens: 1, input_tokens_details: { cached_tokens: 0 } } } }),
      ].join(''))
      return
    }
    const events = [
      ['message_start', { message: { id: 'msg_ceiling', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } }],
      ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'FIRST-CALL-DONE' } }],
      ['content_block_stop', { index: 0 }],
      ['message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage }],
      ['message_stop', {}],
    ] as const
    response.end(events.map(([type, event]) => `event: ${type}\n${sse({ type, ...event })}`).join(''))
  })
})
await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
const address = server.address()
if (address === null || typeof address === 'string') throw new Error('fixture address unavailable')
const base = `http://127.0.0.1:${address.port}`
try {
  for (const route of ['anthropic', 'openai-older', 'openai']) {
    const start = captured.length
    const home = mkdtempSync(join(tmpdir(), 'request-ceiling-home-'))
    const cwd = mkdtempSync(join(tmpdir(), 'request-ceiling-project-'))
    mkdirSync(join(home, 'user-home'))
    writeFileSync(join(cwd, 'README.md'), '# Fixture project\n')
    const key = 'sk-request-ceiling-fixture-only'
    writeFileSync(join(home, '.mercury.json'), JSON.stringify({ hasCompletedOnboarding: true, lastOnboardingVersion: '99.0.0', numStartups: 10, theme: 'dark', projects: { [cwd]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } }, customApiKeyResponses: { approved: [key.slice(-20)], rejected: [] } }))
    writeFileSync(join(home, 'settings.json'), '{}')
    const model = route === 'anthropic' ? 'claude-fable-5-1' : route === 'openai-older' ? 'gpt-5.2' : 'gpt-6-astra'
    const env: Record<string, string> = {
      HOME: join(home, 'user-home'),
      PATH: [dirname(node), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(process.platform === 'win32' ? ';' : ':'),
      TERM: 'dumb', NO_COLOR: '1', LANG: 'en_US.UTF-8',
      MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_BOOT_PREFLIGHT: '0',
      MERCURY_DAP_ADAPTERS: JSON.stringify({ fixture: { command: 'true', args: [], connect: 'stdio' } }),
      ANTHROPIC_BASE_URL: base,
      ...(route === 'anthropic' ? { ANTHROPIC_API_KEY: key, MERCURY_TOOL_SEARCH: 'on' } : { OPENAI_API_KEY: key, MERCURY_OPENAI_API_BASE: `${base}/openai/v1`, MERCURY_OPENAI_CHATGPT_BASE: `${base}/openai/chatgpt`, MERCURY_OPENAI_AUTH_BASE: `${base}/openai/auth` }),
    }
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>(resolveRun => {
      const child = spawn(node, [dist, 'run', 'Read README.md and state its first heading.', '--model', model, '--format', 'rows', '--mode', 'default', '--max-turns', '2'], { cwd, env })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', data => { stdout += data })
      child.stderr.on('data', data => { stderr += data })
      const deadline = setTimeout(() => child.kill('SIGKILL'), 60000)
      child.on('close', code => { clearTimeout(deadline); resolveRun({ code, stdout, stderr }) })
    })
    const outcome = lastOutcome(frameLines(result.stdout))
    check(`${route}: the built product completes its fixture turn — one completed outcome row carrying the answer`, result.code === 0 && answeredWith(result.stdout, 'FIRST-CALL-DONE'), `${JSON.stringify(outcome ?? null)} ${result.stderr.slice(-300)}`)
    const requests = captured.slice(start).filter(request => request.route === (route === 'anthropic' ? 'anthropic' : 'openai'))
    check(`${route}: exactly one request is captured, the main call; no closing ask follows it (an unattended run leaves no note)`, requests.length === 1 && !JSON.stringify(requests[0]?.body).includes(HANDOFF_ASK_MARK), `${requests.length} requests, asks ${requests.filter(request => JSON.stringify(request.body).includes(HANDOFF_ASK_MARK)).length}`)
    const body = requests[0]?.body
    if (!body) continue
    const normalize = (value: string) => value.replaceAll(home, '<home>').replaceAll(cwd, '<project>')
    const bytes = (value: unknown) => Buffer.byteLength(normalize(JSON.stringify(value)), 'utf8')
    const tools = body.tools as Array<Record<string, any>>
    const eager = tools.filter(tool => tool.defer_loading !== true)
    const system = route === 'anthropic' ? body.system.map((block: any) => block.text).join('') : body.instructions || body.input[0].content[0].text
    const messages = route === 'anthropic' ? body.messages : body.input
    const reminderTexts = messages.flatMap((message: any) => Array.isArray(message.content) ? message.content : []).map((block: any) => block.text).filter((text: unknown) => typeof text === 'string' && text.startsWith('<system-reminder>'))
    const systemBytes = Buffer.byteLength(normalize(system), 'utf8')
    const eagerBytes = eager.reduce((total, tool) => total + bytes(tool), 0)
    const attachmentBytes = reminderTexts.reduce((total: number, text: string) => total + Buffer.byteLength(normalize(text), 'utf8'), 0)
    const deferred = tools.filter(tool => tool.defer_loading === true)
    const requestBytes = bytes(body)
    const tokens = (count: number) => `~${Math.round(count / 4)} tokens at 4 bytes/token`
    console.log(`  [INFO] ${route}: eager definitions: ${eager.map(tool => `${tool.name}(${bytes(tool)})`).join(' ')}`)
    console.log(`  [INFO] ${route}: ${deferred.length} deferred definitions on the wire (${deferred.reduce((total, tool) => total + bytes(tool), 0)} bytes) · Debug ${tools.some(tool => tool.name === 'Debug') ? 'present' : 'absent'} · coordination tools ${tools.filter(tool => String(tool.name).startsWith('mcp__mercury__')).length}`)
    console.log(`  [INFO] ${route}: sizes reported, never bounded — system ${systemBytes} bytes (${tokens(systemBytes)}) · initial definitions ${eagerBytes} bytes in ${eager.length} tools (${tokens(eagerBytes)}) · attachments ${attachmentBytes} bytes · request ${requestBytes} bytes (${tokens(requestBytes)})`)
    const fullOnWire = loadedInFull.filter(name => eager.some(tool => tool.name === name))
    const fullBytes = eager.filter(tool => loadedInFull.includes(tool.name)).reduce((total, tool) => total + bytes(tool), 0)
    console.log(`  [INFO] ${route}: loaded in full beside the daily set: ${eager.filter(tool => loadedInFull.includes(tool.name)).map(tool => `${tool.name}(${bytes(tool)})`).join(' ')} · ${fullBytes} bytes (${tokens(fullBytes)})`)
    check(`${route}: daily file and execution tools remain loaded`, ['Read', 'Edit', 'Write', 'Bash', 'Grep', 'Glob', 'ToolSearch'].every(name => eager.some(tool => tool.name === name)))
    check(`${route}: the tools loaded in full beside the daily set ride eager from the first request`, fullOnWire.length === loadedInFull.length, `missing ${loadedInFull.filter(name => !fullOnWire.includes(name)).join(', ')}`)
    check(`${route}: none of them is named in the deferred-tools row`, loadedInFull.every(name => !reminderTexts.some((text: string) => announces(text, name))))
    if (route === 'openai') {
      const expected = new Set([...deferredNow, ...economyDeferred, ...rare])
      const absent = [...expected].filter(name => !eager.some(tool => tool.name === name && tool.parameters !== undefined))
      check('openai: every tool previously deferred on this fixture is now in full from the first request', absent.length === 0 && deferred.length === 0, absent.join(', '))
      check('openai: the initial roster needs no deferred-tools announcement', !reminderTexts.some((text: string) => text.includes('Deferred tools: offered')))
      continue
    }
    const deferredOnWire = deferredNow.filter(name => deferred.some(tool => tool.name === name))
    const offTheWire = deferredNow.filter(name => !tools.some(tool => tool.name === name))
    check(`${route}: the tools deferred since .29 are never eager on the first request — marked defer_loading on a wire that carries them, left out on a wire that does not`, deferredNow.every(name => !eager.some(tool => tool.name === name)) && deferredOnWire.length + offTheWire.length === deferredNow.length, `marked ${deferredOnWire.join(', ')} · off the wire ${offTheWire.join(', ')}`)
    const nameAlone = deferredNow.filter(name => !economyDeferred.includes(name))
    check(`${route}: each of them is announced by its line, the name alone (a run with no host to answer asks carries the roster without hints; keyword search still reads the descriptions)`, nameAlone.every(name => reminderTexts.some((text: string) => text.split('\n').some(line => line === name))), nameAlone.filter(name => !reminderTexts.some((text: string) => announces(text, name))).join(', '))
    const purposeKept = (name: string): boolean => !eager.some(tool => tool.name === name) && (!reminderTexts.some((text: string) => announces(text, name)) || reminderTexts.some((text: string) => announcesWithPurpose(text, name)))
    check(`${route}: the economy-deferred tools (Crewmate, Skill, Test, LspRead, AstSearch) are never eager, and each one this project offers is announced with its purpose even in an unattended run`, economyDeferred.every(purposeKept) && ['Crewmate', 'Skill'].every(name => reminderTexts.some((text: string) => announcesWithPurpose(text, name))), economyDeferred.filter(name => !purposeKept(name)).join(', '))
    check(`${route}: the announcement opens with the Deferred tools: head`, reminderTexts.some((text: string) => text.startsWith('<system-reminder>\nDeferred tools: offered in this session, but their definitions are not loaded.')))
    check(`${route}: rare tools remain discoverable without loading initially`, rare.every(name => !eager.some(tool => tool.name === name) && reminderTexts.some((text: string) => announces(text, name))))
  }
} finally {
  server.closeAllConnections()
  await new Promise<void>(resolveClose => server.close(() => resolveClose()))
}
process.exit(failures === 0 ? 0 : 1)
