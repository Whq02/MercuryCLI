#!/usr/bin/env bun
import { plugin } from 'bun'
import { proofHome } from '../lib/hermetic.ts'
import { rmSync } from 'node:fs'

plugin({
  name: 'stub-color-diff-napi',
  setup(build) {
    build.module('color-diff-napi', () => ({
      loader: 'object',
      exports: { ColorDiff: class {}, ColorFile: class {}, getSyntaxTheme: () => ({}) },
    }))
  },
})
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
delete process.env.MERCURY_SHELL_ENGINE
delete process.env.MERCURY_SHELL_TIMEOUT_MS
delete process.env.MERCURY_SHELL_MAX_TIMEOUT_MS
delete process.env.MERCURY_SHELL_MAX_OUTPUT

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(72) + '\n' + t)

const { getSimplePrompt } = await import('../../src/tools/shell/prompt.ts')
const { BashTool } = await import('../../src/tools/shell/BashTool.tsx')
const { resolveShellEngine } = await import('../../src/platform/shell/engineSession.ts')

const POOL = ['Crewmate', 'Bash', 'Glob', 'Grep', 'Read', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch', 'ProviderSearch', 'TaskStop', 'AskUserQuestion', 'Skill', 'ApolloReview', 'LSP', 'Inspect', 'Service', 'Debug', 'Test', 'Eval', 'Launch', 'Transaction', 'Structure', 'AstSearch', 'AstEdit', 'ChangeSet', 'Git', 'Journey', 'Browser', 'Computer', 'JevEval', 'EnterWorktree', 'ExitWorktree', 'Checkpoint', 'Rewind', 'CrewBoard', 'Workflow', 'Sleep', 'Monitor', 'ContextLeft', 'RecordConvention', 'Retain', 'Recall', 'Reflect', 'Correct', 'ToolSearch', 'mcp__mercury__lease_take', 'mcp__mercury__lease_release', 'mcp__mercury__lease_list', 'mcp__mercury__render_tui']
const bytes = (text: string): number => Buffer.byteLength(text, 'utf8')

section('§1 the measured branch: the bench pool of 52 tools, the default engine')
check('the default engine is the system shell here', resolveShellEngine().engine === 'system')
const text = getSimplePrompt(new Set(POOL))
const size = bytes(text)
check(`the description is at most 800 bytes, a fifth of .28's 7,126 (${size})`, size <= 800, `${size} bytes | shorten the text getSimplePrompt returns in src/tools/shell/prompt.ts; move facts into the field descriptions`)
console.log(`  paragraph bytes: ${text.split('\n\n').map(p => bytes(p)).join(' · ')}`)


section('§3 what the description no longer carries: other tools, incident rules, repeats')
for (const name of ['Glob', 'Grep', 'Read', 'Edit', 'Write', 'WebFetch', 'Browser', 'Service', 'TaskStop', 'ToolSearch', 'Test', 'Debug']) {
  check(`no other tool is described: ${name}`, !new RegExp(`\\b${name}\\b`).test(text), 'remove the mention of ' + name + ' from getSimplePrompt in src/tools/shell/prompt.ts; other tools are described in their own definitions')
}
for (const phrase of ['watchdog', 'Never poll', 'install a browser driver', 'bare newline', 'Prefer the dedicated tools', 'Chain dependent commands', 'identify Mercury honestly', 'Semantic shortcut', 'Use `Test`']) {
  check(`no incident rule: "${phrase}"`, !text.includes(phrase), 'remove this phrase from getSimplePrompt in src/tools/shell/prompt.ts')
}
check('no git workflow, no instructions list, no sandbox words, no trailing blank', !text.includes('# Committing changes with git') && !text.includes('gh pr create') && !text.includes('# Instructions') && !/sandbox/i.test(text) && !text.endsWith('\n'), 'getSimplePrompt in src/tools/shell/prompt.ts carries git workflow, instructions, sandbox words or a trailing newline; remove them')
check('the pool does not change the text: no tool is named, so none is withheld', getSimplePrompt(new Set(['Bash'])) === text && getSimplePrompt(null) === text, 'getSimplePrompt in src/tools/shell/prompt.ts must ignore its offered-tools argument')

section('§4 the whole definition as the wire carries it')
const definition = JSON.stringify({ name: 'Bash', description: text, input_schema: (BashTool as { inputJSONSchema: unknown }).inputJSONSchema, eager_input_streaming: true })
check(`the definition with eager_input_streaming is at most 2,400 bytes (${bytes(definition)}; .28 sent 9,302, 1.0.4 sent 4,138 + the envelope)`, bytes(definition) <= 2400, `${bytes(definition)} bytes | shorten the description (getSimplePrompt in src/tools/shell/prompt.ts) or the field texts of the input schema (buildModelSchema in src/tools/shell/BashTool.tsx)`)

section('§5 the brush engine variant')
process.env.MERCURY_SHELL_ENGINE = 'brush'
const brush = resolveShellEngine()
if (brush.engine === 'brush') {
  const brushText = getSimplePrompt(new Set(POOL))
  check('under the brush engine the timeout rule says the command is killed (exit 143) and the session resets', brushText.includes('When `timeout` passes, the command is killed (exit 143) and the shell session resets.'), 'getSimplePrompt in src/tools/shell/prompt.ts must add that sentence on the engine shell | ' + brushText.slice(0, 600))
  check('…and never says it moves to the background', !brushText.includes('moves to the background'), 'remove the moves-to-the-background wording from the brush branch of getSimplePrompt in src/tools/shell/prompt.ts')
  check('the engine session paragraphs say what one session is, what resets it, and the ceiling', brushText.includes('One shell session serves the whole conversation') && brushText.includes('resets the session') && (brushText.includes('engine sessions are kept alive at once') || brushText.includes('The shell.sessions setting is 1')), 'the engine session paragraphs of getSimplePrompt in src/tools/shell/prompt.ts lost one of: what a session is, what resets it, the ceiling | ' + brushText.slice(0, 600))
  check(`the brush description is under 1,500 bytes (${bytes(brushText)})`, bytes(brushText) <= 1500, 'shorten the brush branch of getSimplePrompt in src/tools/shell/prompt.ts')
} else {
  console.log(`  [INFO] the brush engine does not resolve here (${brush.reason}); the variant is not measured on this box`)
}
delete process.env.MERCURY_SHELL_ENGINE

try {
  rmSync(proofHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
} catch {
}
console.log(`\n${failures === 0 ? `ALL GREEN (${checks} checks)` : `${failures} FAILURE(S) of ${checks}`}`)
process.exit(failures === 0 ? 0 : 1)
