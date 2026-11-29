#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod/v4'

const homeRoot = process.env.MERCURY_CONFIG_DIR ?? tmpdir()
mkdirSync(homeRoot, { recursive: true })
process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(homeRoot, 'computer-batch-stop-'))
process.env.MERCURY_DAEMON_DIR = mkdtempSync(join(tmpdir(), 'computer-batch-stop-daemon-'))
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
for (const k of ['MERCURY_BARE', 'MERCURY_EFFORT_LEVEL', 'MERCURY_SCRIPTED_STREAM', 'NODE_ENV']) delete process.env[k]

const bootstrap = await import('../../src/boot/process-state/processState.ts')
bootstrap.setIsInteractive(false)
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { createAssistantMessage } = await import('../../src/engine/message-shapes/factories.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
const { runTools } = await import('../../src/engine/tool-dispatch/toolOrchestration.ts')
const { EarlyStarts } = await import('../../src/engine/tool-dispatch/earlyStarts.ts')
const { COMPUTER_TOOL_NAME } = await import('../../src/integrations/desktop/toolName.ts')

let failures = 0
let checks = 0
const HINT = 'runTools in src/engine/tool-dispatch/toolOrchestration.ts decides which calls of one assistant message run; a failed Computer call there stops every call after it that has not started, and each of those gets an error tool_result of its own'
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${[detail, HINT].filter(Boolean).join('; ')}` : ''}`)
  if (!cond) failures++
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}
const watchdog = setTimeout(() => {
  console.log('\nTIMEOUT — computer-batch-stop prover exceeded 60s; a fixture call never settled, so look at runTools in src/engine/tool-dispatch/toolOrchestration.ts for a call that waits on one that was skipped')
  process.exit(1)
}, 60_000)
watchdog.unref?.()

const root = mkdtempSync(join(tmpdir(), 'computer-batch-stop-tree-'))
const ran: string[] = []
const holds = new Map<string, Promise<void>>()

type Shape = { name: string; safe: (input: Record<string, unknown>) => boolean; readOnly: boolean; pathOf: (input: Record<string, unknown>) => string | undefined }
function fixtureTool(shape: Shape): never {
  return {
    name: shape.name,
    async description() {
      return 'rig tool'
    },
    async prompt() {
      return 'rig tool'
    },
    inputSchema: z.object({}).catchall(z.unknown()),
    userFacingName: () => shape.name,
    isEnabled: () => true,
    isConcurrencySafe: (input: Record<string, unknown>) => shape.safe(input),
    isReadOnly: () => shape.readOnly,
    getPath: (input: Record<string, unknown>) => shape.pathOf(input),
    isMcp: false,
    maxResultSizeChars: 50_000,
    needsPermissions: () => false,
    async validateInput() {
      return { result: true }
    },
    async call(input: Record<string, unknown>) {
      const id = String(input.id)
      ran.push(id)
      await holds.get(id)
      if (input.fail === true) throw new Error(`${shape.name} ${String(input.action ?? 'call')} failed on purpose`)
      return { data: `${shape.name} ${id} done` }
    },
    mapToolResultToToolResultBlockParam: (data: unknown, toolUseId: string) => ({ type: 'tool_result', tool_use_id: toolUseId, content: String(data) }),
  } as never
}
const TOOLS = [
  fixtureTool({ name: COMPUTER_TOOL_NAME, safe: input => input.action === 'frontmost', readOnly: false, pathOf: () => undefined }),
  fixtureTool({ name: 'Bash', safe: () => false, readOnly: false, pathOf: () => undefined }),
  fixtureTool({ name: 'Read', safe: () => true, readOnly: true, pathOf: input => (typeof input.file_path === 'string' ? input.file_path : undefined) }),
]

const allowAll = async (_tool: unknown, input: Record<string, unknown>) =>
  ({ behavior: 'allow', updatedInput: input, decisionReason: { type: 'other', reason: 'rig' } }) as never

function makeCtx(): { ctx: Record<string, unknown>; inProgress: () => Set<string> } {
  let appState: Record<string, unknown> = { ...(getDefaultAppState() as unknown as Record<string, unknown>), effortValue: 'high' }
  let inProgress = new Set<string>()
  const ctx = {
    abortController: new AbortController(),
    options: {
      commands: [],
      tools: TOOLS,
      engineModel: 'claude-opus-4-8',
      thinkingConfig: { type: 'disabled' },
      mcpClients: [],
      mcpResources: {},
      isNonInteractiveSession: true,
      debug: false,
      verbose: false,
      agentDefinitions: { activeAgents: [], allAgents: [] },
    },
    getAppState: () => appState,
    setAppState: (f: (prev: never) => never): void => {
      appState = f(appState as never) as unknown as Record<string, unknown>
    },
    messages: [],
    readFileState: createFileStateCacheWithSizeLimit(100),
    setInProgressToolUseIDs: (f: (prev: Set<string>) => Set<string>) => {
      inProgress = f(inProgress)
    },
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
  }
  return { ctx, inProgress: () => inProgress }
}

type Step = { name: string; input: Record<string, unknown> }
type Result = { isError: boolean; text: string }
type Run = { ids: string[]; ran: string[]; results: Map<string, Result[]>; inProgressLeft: number }
let seq = 0
function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(part => (part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text) : '')).join('\n')
}
async function drive(steps: Step[], options: { early?: boolean; abortWhile?: number } = {}): Promise<Run> {
  ran.length = 0
  holds.clear()
  const ids = steps.map(() => `toolu_${++seq}`)
  const blocks = steps.map((step, i) => ({ type: 'tool_use', id: ids[i], name: step.name, input: { ...step.input, id: ids[i] } }))
  const assistant = createAssistantMessage({ content: blocks as never })
  const { ctx, inProgress } = makeCtx()
  let release: () => void = () => {}
  if (options.abortWhile !== undefined) holds.set(ids[options.abortWhile]!, new Promise<void>(resolve => (release = resolve)))
  let early: InstanceType<typeof EarlyStarts> | undefined
  if (options.early) {
    early = new EarlyStarts(ctx as never, allowAll as never)
    for (const [ordinal, block] of blocks.entries()) early.offer(block as never, assistant as never, ordinal)
  }
  const results = new Map<string, Result[]>()
  const drain = (async () => {
    for await (const update of runTools(blocks as never, [assistant] as never, allowAll as never, ctx as never, early)) {
      const content = (update.message as { message?: { content?: unknown } } | undefined)?.message?.content
      if (!Array.isArray(content)) continue
      for (const part of content as Array<{ type?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }>) {
        if (part.type !== 'tool_result' || !part.tool_use_id) continue
        results.set(part.tool_use_id, [...(results.get(part.tool_use_id) ?? []), { isError: part.is_error === true, text: textOf(part.content) }])
      }
    }
  })()
  if (options.abortWhile !== undefined) {
    for (let i = 0; i < 50 && !ran.includes(ids[options.abortWhile]!); i++) await new Promise(resolve => setTimeout(resolve, 10))
    ;(ctx.abortController as AbortController).abort()
    release()
  }
  await drain
  return { ids, ran: [...ran], results, inProgressLeft: inProgress().size }
}
function paired(run: Run): boolean {
  return run.ids.every(id => run.results.get(id)?.length === 1)
}
function one(run: Run, i: number): Result {
  return run.results.get(run.ids[i]!)?.[0] ?? { isError: false, text: '(no result)' }
}
function skippedFor(run: Run, i: number, failed: number, action: string): boolean {
  const r = one(run, i)
  return r.isError && r.text.includes(run.ids[failed]!) && r.text.includes(action) && /not run/.test(r.text) && !run.ran.includes(run.ids[i]!)
}
const all = (run: Run): string => JSON.stringify({ ran: run.ran, results: Object.fromEntries(run.results) })

section('A — [Computer(click) fails, Bash]: the Bash after the failed Computer call does not run, and it gets an error result of its own that names the failed call')
{
  const run = await drive([{ name: COMPUTER_TOOL_NAME, input: { action: 'click', x: 10, y: 10, fail: true } }, { name: 'Bash', input: { command: 'open https://example.test/next' } }])
  check('the Computer call ran and failed', run.ran.includes(run.ids[0]!) && one(run, 0).isError, all(run))
  check('the Bash after it did not run', !run.ran.includes(run.ids[1]!), all(run))
  check('the Bash has one error tool_result that names the failed Computer call and its action, and says it was not run', skippedFor(run, 1, 0, 'click'), all(run))
  check('every tool_use has exactly one tool_result', paired(run), all(run))
  check('no call is left in progress', run.inProgressLeft === 0, String(run.inProgressLeft))
}

section('B — [Computer(click) succeeds, Bash]: a Computer call that succeeds stops nothing')
{
  const run = await drive([{ name: COMPUTER_TOOL_NAME, input: { action: 'click', x: 10, y: 10 } }, { name: 'Bash', input: { command: 'echo next' } }])
  check('both calls ran', run.ran.includes(run.ids[0]!) && run.ran.includes(run.ids[1]!), all(run))
  check('neither result is an error', !one(run, 0).isError && !one(run, 1).isError, all(run))
  check('every tool_use has exactly one tool_result', paired(run), all(run))
}

section('C — [Bash fails, Bash]: a failed call of any other tool stops nothing, as before')
{
  const run = await drive([{ name: 'Bash', input: { command: 'false', fail: true } }, { name: 'Bash', input: { command: 'echo next' } }])
  check('the first Bash failed', one(run, 0).isError, all(run))
  check('the second Bash still ran and succeeded', run.ran.includes(run.ids[1]!) && !one(run, 1).isError, all(run))
  check('every tool_use has exactly one tool_result', paired(run), all(run))
}

section('D — [Computer(screenshot), Computer(click) fails, Computer(type), Bash, Read]: every call after the failed one is skipped, not only the next; the one before it stands')
{
  const run = await drive([
    { name: COMPUTER_TOOL_NAME, input: { action: 'screenshot' } },
    { name: COMPUTER_TOOL_NAME, input: { action: 'click', x: 5, y: 5, fail: true } },
    { name: COMPUTER_TOOL_NAME, input: { action: 'type', text: 'hello' } },
    { name: 'Bash', input: { command: 'echo after' } },
    { name: 'Read', input: { file_path: join(root, 'a.txt') } },
  ])
  check('the screenshot before the failed click ran and succeeded', run.ran.includes(run.ids[0]!) && !one(run, 0).isError, all(run))
  check('the type, the Bash and the Read after it did not run', [2, 3, 4].every(i => !run.ran.includes(run.ids[i]!)), all(run))
  check('each of the three has its own error result naming the failed click', [2, 3, 4].every(i => skippedFor(run, i, 1, 'click')), all(run))
  check('every tool_use has exactly one tool_result', paired(run), all(run))
  check('no call is left in progress', run.inProgressLeft === 0, String(run.inProgressLeft))
}

section('E — early starts: [Read (started early), Computer(click) fails, Read, Bash]: the read that started early before it finishes and reports; the calls after it are skipped')
{
  const run = await drive([
    { name: 'Read', input: { file_path: join(root, 'before.txt') } },
    { name: COMPUTER_TOOL_NAME, input: { action: 'click', x: 1, y: 1, fail: true } },
    { name: 'Read', input: { file_path: join(root, 'after.txt') } },
    { name: 'Bash', input: { command: 'echo after' } },
  ], { early: true })
  check('the read before the Computer call ran and reported a plain result', run.ran.includes(run.ids[0]!) && !one(run, 0).isError, all(run))
  check('the read and the Bash after the failed Computer call did not run', !run.ran.includes(run.ids[2]!) && !run.ran.includes(run.ids[3]!), all(run))
  check('each of them has its own error result naming the failed click', skippedFor(run, 2, 1, 'click') && skippedFor(run, 3, 1, 'click'), all(run))
  check('every tool_use has exactly one tool_result', paired(run), all(run))
  check('no call is left in progress', run.inProgressLeft === 0, String(run.inProgressLeft))
}

section('F — [Computer(frontmost) fails beside a Read, then Bash]: a call already running beside the failed one finishes; the Bash after the batch is skipped')
{
  const run = await drive([
    { name: COMPUTER_TOOL_NAME, input: { action: 'frontmost', fail: true } },
    { name: 'Read', input: { file_path: join(root, 'beside.txt') } },
    { name: 'Bash', input: { command: 'echo after' } },
  ])
  check('the Read that ran beside the failed fact read finished with a plain result', run.ran.includes(run.ids[1]!) && !one(run, 1).isError, all(run))
  check('the Bash after them did not run, and its error result names the failed frontmost', skippedFor(run, 2, 0, 'frontmost'), all(run))
  check('every tool_use has exactly one tool_result', paired(run), all(run))
}

section('G — an interrupt is not a failed screen: [Computer(click) interrupted by the turn, Bash]: the Bash gets the interrupt\'s own result, not the skip')
{
  const run = await drive([{ name: COMPUTER_TOOL_NAME, input: { action: 'click', x: 2, y: 2 } }, { name: 'Bash', input: { command: 'echo after' } }], { abortWhile: 0 })
  check('the Bash did not run', !run.ran.includes(run.ids[1]!), all(run))
  check('no result says a call was not run because a Computer call failed', [...run.results.values()].flat().every(r => !/not run/.test(r.text)), all(run))
  check('every tool_use has exactly one tool_result', paired(run), all(run))
}

console.log('\n' + '='.repeat(76))
if (failures > 0) {
  console.log(`COMPUTER-BATCH-STOP: ${failures} of ${checks} checks FAILED`)
  process.exit(1)
}
console.log(`COMPUTER-BATCH-STOP: all ${checks} checks passed`)
process.exit(0)
