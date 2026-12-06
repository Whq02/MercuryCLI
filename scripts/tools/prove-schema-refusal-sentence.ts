import { z } from 'zod/v4'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const { runToolUse } = await import('../../src/engine/tool-dispatch/toolExecution.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail}`}`)
}
const refusalHint = ' | change formatZodValidationError in src/tools/kit/toolErrors.ts or refuseInvalidInput in src/engine/tool-dispatch/toolExecution.ts'
let calls = 0
const tool = {
  name: 'SchemaSentenceProbe',
  inputSchema: z.object({ count: z.number() }),
  call: async () => { calls++; return { data: 'unexpected' } },
}
const appState = { toolPermissionContext: getEmptyToolPermissionContext(), sessionHooks: new Map() }
const context = {
  abortController: new AbortController(),
  getAppState: () => appState,
  setAppState: () => {},
  messages: [],
  toolDecisions: new Map(),
  options: { tools: [tool], mcpClients: [], isNonInteractiveSession: true },
}
for (const input of [{ count: 'two' }, {}]) {
  const updates = []
  for await (const update of runToolUse(
    { type: 'tool_use', id: 'schema-sentence', name: tool.name, input },
    { uuid: 'schema-assistant', message: { id: 'schema-message' } } as never,
    (async () => ({ behavior: 'allow' })) as never,
    context as never,
  )) updates.push(update)
  const results = updates.flatMap(u => u.message.type === 'user' && Array.isArray(u.message.message.content)
    ? u.message.message.content.filter(b => b.type === 'tool_result') : [])
  const result = results[0]
  const text = String(result?.content ?? '')
  check('the refusal is one error result', results.length === 1 && result?.is_error === true, text + refusalHint)
  const row = updates.find(u => u.message.type === 'user')?.message
  check('the saved result carries the same sentence, not raw schema JSON', row?.type === 'user' && row.toolUseResult === text.replace(/^<tool_use_error>|<\/tool_use_error>$/g, ''), JSON.stringify(row) + ' | make the saved toolUseResult in refuseInvalidInput (src/engine/tool-dispatch/toolExecution.ts) equal the sentence text')
}
check('invalid input never executes the tool', calls === 0)
console.log(`schema-refusal-sentence: ${failures} failures`)
process.exit(failures ? 1 : 0)
