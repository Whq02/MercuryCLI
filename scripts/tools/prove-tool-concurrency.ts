#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod/v4'

process.chdir(resolve(import.meta.dir, '../..'))
const scratch = mkdtempSync(join(tmpdir(), 'tool-concurrency-'))
process.env.MERCURY_CONFIG_DIR = join(scratch, 'config')
process.env.MERCURY_DAEMON_DIR = join(scratch, 'daemon')
delete process.env.MERCURY_HOME
delete process.env.NODE_ENV
mkdirSync(process.env.MERCURY_CONFIG_DIR, { recursive: true })
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const bootstrap = await import('../../src/boot/process-state/processState.ts')
bootstrap.setIsInteractive(false)
bootstrap.setCwdState(scratch)
const { buildToolCensus } = await import('../../src/permissions/capability-census/census.ts')
const { runTools } = await import('../../src/engine/tool-dispatch/toolOrchestration.ts')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
let failures = 0
const check = (label: string, ok: boolean, detail = '') => {
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ': ' + detail : ''}`)
  if (!ok) {
    failures++
    console.log('  change isReadOnly or isConcurrencySafe on the named tool (BashTool prepare and its verdicts live in src/tools/shell/BashTool.tsx and readOnlyValidation.ts), or the batching in runTools in src/engine/tool-dispatch/toolOrchestration.ts; the census probes are in src/permissions/capability-census/census.ts')
  }
}
const watchdog = setTimeout(() => {
  console.log('[FAIL] watchdog: this proof did not finish in 30 seconds; look at runTools in src/engine/tool-dispatch/toolOrchestration.ts for a call that never settles')
  process.exit(1)
}, 30000)
try {
  const census = buildToolCensus()
  const required = ['Edit', 'Write', 'TaskStop', 'ApolloReview', 'Monitor', 'Read', 'Grep', 'Glob', 'ToolSearch']
  check('the census includes execution, mutation, planning and read tools', required.every(name => census.rows.some(row => row.name === name)))
  for (const row of census.rows) {
    check(`${row.name}: a non-read-only tool never advertises safe concurrency`, row.readOnlyProbe !== false || row.concurrencySafeProbe !== true)
  }
  for (const name of ['TaskStop', 'ApolloReview', 'Monitor']) {
    const row = census.rows.find(row => row.name === name)
    check(`${name}: execution or permission state changes serialize`, row?.readOnlyProbe === false && row.concurrencySafeProbe === false)
  }
  const { BashTool } = await import('../../src/tools/shell/BashTool.tsx')
  const cold = { command: 'echo floor-cold-preparation' }
  check('a cold Bash read is unproven, never a synchronous guess', BashTool.isReadOnly(cold as never) === false && BashTool.isConcurrencySafe(cold as never) === false)
  await BashTool.prepare?.(cold as never)
  check('a prepared Bash read is read-only and concurrency-safe', BashTool.isReadOnly(cold as never) === true && BashTool.isConcurrencySafe(cold as never) === true)
  cold.command = 'rm floor-cold-preparation'
  check('changing the command invalidates its prepared verdict', BashTool.isReadOnly(cold as never) === false)
  const compound = { command: 'python3 - | tail -1' }
  await BashTool.prepare?.(compound as never)
  check('sync card readers see a prepared read-only segment', BashTool.isReadOnly({ command: 'tail -1' } as never) === true && BashTool.isReadOnly(compound as never) === false)
  const nested = { command: 'echo "prefix$(rm x)" | cat' }
  await BashTool.prepare?.(nested as never)
  check('a prepared segment never hides its nested executable command', BashTool.isReadOnly({ command: 'echo "prefix$(rm x)"' } as never) === false)
  for (const [safe, count] of [[true, 5], [false, 3]] as const) {
    const prepared = new Set<string>()
    let active = 0
    let peak = 0
    const spans: Array<{ start: number; end: number }> = []
    const delay = 180
    const tool = {
      name: 'SlowFixture',
      inputSchema: z.object({ text: z.string() }),
      async description() { return 'A timed fixture operation' },
      async prompt() { return 'A timed fixture operation' },
      userFacingName: () => 'SlowFixture',
      isEnabled: () => true,
      async prepare(input: { text: string }) { await Promise.resolve(); prepared.add(input.text) },
      isConcurrencySafe: (input: { text: string }) => safe && prepared.has(input.text),
      isReadOnly: (input: { text: string }) => safe && prepared.has(input.text),
      isMcp: false,
      needsPermissions: () => false,
      async validateInput() { return { result: true } },
      async call(input: { text: string }) {
        const span = { start: performance.now(), end: 0 }
        spans.push(span)
        peak = Math.max(peak, ++active)
        await new Promise(resolveTick => setTimeout(resolveTick, delay))
        active--
        span.end = performance.now()
        return { data: input.text }
      },
      mapToolResultToToolResultBlockParam: (data: string, id: string) => ({ type: 'tool_result', tool_use_id: id, content: data }),
    }
    let appState = getDefaultAppState()
    const context = {
      abortController: new AbortController(),
      options: { commands: [], tools: [tool], engineModel: 'claude-fable-5-1', thinkingConfig: { type: 'disabled' }, mcpClients: [], mcpResources: {}, isNonInteractiveSession: true, debug: false, verbose: false, agentDefinitions: { activeAgents: [], allAgents: [] } },
      getAppState: () => appState,
      setAppState: (update: (prev: typeof appState) => typeof appState) => { appState = update(appState) },
      messages: [],
      readFileState: createFileStateCacheWithSizeLimit(100),
      setInProgressToolUseIDs: () => {}, setResponseLength: () => {}, updateFileHistoryState: () => {}, updateAttributionState: () => {},
    }
    const blocks = Array.from({ length: count }, (_, index) => ({ type: 'tool_use', id: `call-${safe}-${index}`, name: tool.name, input: { text: String(index) } }))
    const parent = createAssistantMessage({ content: blocks as never })
    const allow = async (_tool: unknown, input: unknown) => ({ behavior: 'allow', updatedInput: input, decisionReason: { type: 'other', reason: 'fixture' } })
    const results: Array<{ tool_use_id: string; is_error?: boolean }> = []
    for await (const update of runTools(blocks as never, [parent], allow as never, context as never)) {
      const message = update.message
      if (message?.type === 'user' && Array.isArray(message.message.content)) {
        results.push(...message.message.content.filter(block => block.type === 'tool_result') as typeof results)
      }
    }
    const elapsed = spans.length ? Math.max(...spans.map(span => span.end)) - Math.min(...spans.map(span => span.start)) : 0
    const shortest = spans.length ? Math.min(...spans.map(span => span.end - span.start)) : 0
    const detail = JSON.stringify({ count: spans.length, peak, elapsed, shortest })
    check(`${safe ? 'safe' : 'unsafe'}: every call executes and settles exactly once`, spans.length === count && results.length === count && blocks.every(block => results.filter(result => result.tool_use_id === block.id && !result.is_error).length === 1), detail)
    if (safe) {
      check('five safe calls overlap rather than serializing', peak >= 2 && elapsed < shortest * 2, detail)
    } else {
      check('three unsafe calls never overlap', peak === 1 && spans.every((span, index) => index === 0 || span.start >= spans[index - 1]!.end), detail)
      check('three unsafe calls retain each full wait', shortest >= delay - 2 && elapsed >= delay * count - count * 2, detail)
    }
  }
  {
    type Marked = { trail?: string[] }
    const waits = new Map<string, Promise<void>>()
    const tool = {
      name: 'MarkFixture',
      inputSchema: z.object({ mark: z.string() }),
      async description() { return 'Leaves a mark on the context' },
      async prompt() { return 'Leaves a mark on the context' },
      userFacingName: () => 'MarkFixture',
      isEnabled: () => true,
      isConcurrencySafe: () => true,
      isReadOnly: () => true,
      isMcp: false,
      needsPermissions: () => false,
      async validateInput() { return { result: true } },
      async call(input: { mark: string }) {
        await waits.get(input.mark)
        return { data: input.mark, contextModifier: (context: Marked) => ({ ...context, trail: [...(context.trail ?? []), input.mark] }) }
      },
      mapToolResultToToolResultBlockParam: (data: string, id: string) => ({ type: 'tool_result', tool_use_id: id, content: data }),
    }
    const marking = () => {
      let appState = getDefaultAppState()
      return {
        abortController: new AbortController(),
        options: { commands: [], tools: [tool], engineModel: 'claude-fable-5-1', thinkingConfig: { type: 'disabled' }, mcpClients: [], mcpResources: {}, isNonInteractiveSession: true, debug: false, verbose: false, agentDefinitions: { activeAgents: [], allAgents: [] } },
        getAppState: () => appState,
        setAppState: (update: (prev: typeof appState) => typeof appState) => { appState = update(appState) },
        messages: [],
        readFileState: createFileStateCacheWithSizeLimit(100),
        setInProgressToolUseIDs: () => {}, setResponseLength: () => {}, updateFileHistoryState: () => {}, updateAttributionState: () => {},
      }
    }
    const allow = async (_tool: unknown, input: unknown) => ({ behavior: 'allow', updatedInput: input, decisionReason: { type: 'other', reason: 'fixture' } })
    const marks = (names: string[]) => names.map(mark => ({ type: 'tool_use', id: `call-${mark}`, name: tool.name, input: { mark } }))
    const settledIds = (message: unknown): string[] => {
      const content = (message as { message?: { content?: unknown } } | undefined)?.message?.content
      return Array.isArray(content) ? content.filter(block => block?.type === 'tool_result').map(block => block.tool_use_id as string) : []
    }
    const MODIFIERS = 'the shared batch in runTools (src/engine/tool-dispatch/toolOrchestration.ts) applies every context change a finished call returned, in call order, and hands the result to its reader before an error from another call leaves the batch'

    let releaseFirst = (): void => {}
    waits.set('first', new Promise<void>(done => { releaseFirst = done }))
    waits.set('second', Promise.resolve())
    const pair = marks(['first', 'second'])
    const order: string[] = []
    let last: Marked = {}
    for await (const update of runTools(pair as never, [createAssistantMessage({ content: pair as never })], allow as never, marking() as never)) {
      last = update.newContext as Marked
      for (const id of settledIds(update.message)) {
        order.push(id)
        if (id === 'call-second') releaseFirst()
      }
    }
    check('two calls of one batch finish out of order and their context changes land in call order', order.join(',') === 'call-second,call-first' && (last.trail ?? []).join(',') === 'first,second', `finished ${order.join(',')}, trail ${(last.trail ?? []).join(',')}; ${MODIFIERS}`)

    waits.set('done', Promise.resolve())
    const broken = marks(['done', 'broken'])
    const fault = new Error('the second call broke outside its tool')
    let settle = (): void => {}
    const firstSettled = new Promise<void>(done => { settle = done })
    const early = {
      roundID: 'round:batch-context-modifiers',
      gate: allow,
      ready: async () => {},
      take: (id: string) => (id === 'call-broken' ? { updates: (async function* () { await firstSettled; throw fault })() } : undefined),
    }
    const seen: string[] = []
    let held: Marked = {}
    let thrown: unknown
    try {
      for await (const update of runTools(broken as never, [createAssistantMessage({ content: broken as never })], allow as never, marking() as never, early as never)) {
        held = update.newContext as Marked
        for (const id of settledIds(update.message)) {
          seen.push(id)
          if (id === 'call-done') settle()
        }
      }
    } catch (error) {
      thrown = error
    }
    check('a call that breaks outside its tool still raises its own error after the finished call settled', thrown === fault && seen.join(',') === 'call-done', `${String(thrown)}; settled ${seen.join(',')}`)
    check('the context change of the finished call reaches the reader before that error', (held.trail ?? []).join(',') === 'done', `trail ${(held.trail ?? []).join(',') || '(none)'}; ${MODIFIERS}`)
  }
} finally {
  clearTimeout(watchdog)
  rmSync(scratch, { recursive: true, force: true })
}
process.exit(failures ? 1 : 0)
