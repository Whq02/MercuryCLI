#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import React from 'react'

;(globalThis as Record<string, unknown>).MACRO = {
  VERSION: '1.1.6',
  PACKAGE_URL: 'https://github.com/Whq02/MercuryCLI',
  NATIVE_PACKAGE_URL: 'https://github.com/Whq02/MercuryCLI/releases',
  FEEDBACK_CHANNEL: '/feedback',
  BUILD_TIME: '2026-01-01T00:00:00.000Z',
  VERSION_CHANGELOG: '',
  ISSUES_EXPLAINER: 'report the issue with /feedback',
}

const { mkdtempSync } = await import('node:fs')
const { tmpdir } = await import('node:os')
const dumpHome = mkdtempSync(join(tmpdir(), 'dump-cards-home-'))
process.env.MERCURY_CONFIG_DIR = dumpHome
process.env.HOME = dumpHome
process.on('exit', () => { try { rmSync(dumpHome, { recursive: true, force: true }) } catch {} })

const { enableConfigs } = await import('../../src/platform/settings/config.js')
enableConfigs()
const { runWithCwdOverride } = await import('../../src/platform/files/cwd.js')

const { getAllBaseTools } = await import('../../src/tools/kit/toolList.js')
const { renderToAnsiString } = await import('../../src/screen/renderer/staticRender.js')
const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.js')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.js')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.js')
const { FILE_NOT_FOUND_CWD_NOTE } = await import('../../src/platform/files/file.js')

let findToolView: ((name: string) => Record<string, unknown> | undefined) | undefined
try {
  const regPath = resolve(import.meta.dir, '../../src/screen/tool-views/registry.ts')
  const reg = await import(regPath)
  if (typeof reg.findToolView === 'function') findToolView = reg.findToolView
} catch {
}

const args = process.argv.slice(2)
const outIdx = args.indexOf('--out')
const outDir = outIdx >= 0 && args[outIdx + 1] ? resolve(args[outIdx + 1]!) : '/private/tmp/mw/tool-cards-dump'
const toolsIdx = args.indexOf('--tools')
const onlyTools = toolsIdx >= 0 && args[toolsIdx + 1] ? new Set(args[toolsIdx + 1]!.split(',').map(s => s.trim()).filter(Boolean)) : null

type FixtureSet = {
  input: Record<string, unknown>
  wideInput: Record<string, unknown>
  outputs: Array<{ label: string; value: Record<string, unknown> }>
  errors: Array<{ label: string; value: string }>
  progress?: Array<{ data: Record<string, unknown> }>
}

const LONG_LINE = 'x'.repeat(180)
const WIDE_PATH = '/workspace/demo-repo/中文目录/测试文件_🚀_long_name.ts'

const TOOL_FIXTURES: Record<string, FixtureSet> = {
  Grep: {
    input: { pattern: 'renderToolResultMessage', path: '/workspace/demo-repo/src/screen', glob: '*.tsx', output_mode: 'files_with_matches' },
    wideInput: { pattern: `中文搜索_${LONG_LINE.slice(0, 60)}`, path: WIDE_PATH, output_mode: 'content' },
    outputs: [
      {
        label: 'files-hit',
        value: {
          mode: 'files_with_matches',
          numFiles: 3,
          filenames: ['src/a.tsx', 'src/b.tsx', 'src/c.tsx'],
        },
      },
      {
        label: 'files-zero',
        value: {
          mode: 'files_with_matches',
          numFiles: 0,
          filenames: [],
        },
      },
      {
        label: 'files-one-truncated',
        value: {
          mode: 'files_with_matches',
          numFiles: 1,
          filenames: ['src/only.tsx'],
          appliedLimit: 1,
          appliedOffset: 5,
        },
      },
      {
        label: 'content-wide',
        value: {
          mode: 'content',
          numFiles: 2,
          numLines: 4,
          filenames: [WIDE_PATH, 'src/other.ts'],
          content: `${WIDE_PATH}:12:const greeting = "你好世界 🎉"\nsrc/other.ts:44:${LONG_LINE}`,
          appliedLimit: 250,
        },
      },
      {
        label: 'count-mode',
        value: {
          mode: 'count',
          numFiles: 2,
          numMatches: 7,
          filenames: ['src/a.tsx', 'src/b.tsx'],
          content: 'src/a.tsx:5\nsrc/b.tsx:2',
        },
      },
    ],
    errors: [
      { label: 'plain', value: 'ripgrep exited with code 2: regex parse error' },
      { label: 'cwd-note', value: `<tool_use_error>Path does not exist: missing/dir. ${FILE_NOT_FOUND_CWD_NOTE}</tool_use_error>` },
      { label: 'denied', value: 'Permission to use Grep has been denied.' },
      { label: 'wide', value: `<tool_use_error>路径不存在: ${WIDE_PATH}</tool_use_error>` },
    ],
  },
  Glob: {
    input: { pattern: 'src/**/*.tsx', path: '/workspace/demo-repo/src' },
    wideInput: { pattern: `**/中文_*_🚀_${LONG_LINE.slice(0, 60)}.tsx`, path: WIDE_PATH },
    outputs: [
      {
        label: 'files-hit',
        value: {
          durationMs: 14,
          numFiles: 3,
          filenames: ['src/a.tsx', 'src/b.tsx', 'src/c.tsx'],
          truncated: false,
        },
      },
      {
        label: 'files-empty',
        value: {
          durationMs: 0,
          numFiles: 0,
          filenames: [],
          truncated: false,
        },
      },
      {
        label: 'files-wide-truncated',
        value: {
          durationMs: 88,
          numFiles: 100,
          filenames: [WIDE_PATH, `src/${LONG_LINE.slice(0, 80)}.ts`],
          truncated: true,
        },
      },
    ],
    errors: [
      { label: 'plain', value: 'ENOENT: no such file or directory' },
      { label: 'cwd-note', value: `<tool_use_error>Directory missing. ${FILE_NOT_FOUND_CWD_NOTE}</tool_use_error>` },
      { label: 'wide', value: `无法读取 ${WIDE_PATH}` },
    ],
  },
  Read: {
    input: { file_path: '/workspace/demo-repo/src/index.ts', offset: 1, limit: 40 },
    wideInput: { file_path: WIDE_PATH, offset: 1, limit: 20 },
    outputs: [
      {
        label: 'text',
        value: {
          type: 'text',
          file: { filePath: '/workspace/demo-repo/src/index.ts', content: 'export const x = 1\n', numLines: 1, startLine: 1, totalLines: 10 },
        },
      },
    ],
    errors: [{ label: 'plain', value: 'File does not exist.' }],
  },
  Bash: {
    input: { command: 'echo hello && ls -la', description: 'List files' },
    wideInput: { command: `echo "你好 🎉 ${LONG_LINE.slice(0, 50)}"`, description: '中文命令' },
    outputs: [
      {
        label: 'stdout',
        value: { stdout: 'hello\nline2\n', stderr: '', interrupted: false, isImage: false, noOutputExpected: false },
      },
    ],
    errors: [{ label: 'plain', value: 'Exit code 1\nfatal: error' }],
  },
  Edit: {
    input: { file_path: '/workspace/demo-repo/src/index.ts', old_string: 'const a = 1', new_string: 'const a = 2' },
    wideInput: { file_path: WIDE_PATH, old_string: '你好', new_string: '世界 🎉' },
    outputs: [
      {
        label: 'patch',
        value: {
          filePath: '/workspace/demo-repo/src/index.ts',
          oldString: 'const a = 1',
          newString: 'const a = 2',
          originalFile: 'const a = 1\n',
          structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-const a = 1', '+const a = 2'] }],
          userModified: false,
          replaceAll: false,
        },
      },
    ],
    errors: [{ label: 'plain', value: 'String to replace not found in file.' }],
  },
  Write: {
    input: { file_path: '/workspace/demo-repo/src/new.ts', content: 'export const ok = true\n' },
    wideInput: { file_path: WIDE_PATH, content: 'export const msg = "你好 🎉"\n' },
    outputs: [
      {
        label: 'create',
        value: { type: 'create', filePath: '/workspace/demo-repo/src/new.ts', content: 'export const ok = true\n', structuredPatch: [], originalFile: null },
      },
    ],
    errors: [{ label: 'plain', value: 'EACCES: permission denied' }],
  },
}

const DEFAULT_FIXTURE: FixtureSet = {
  input: { path: '/workspace/demo-repo/src/index.ts', query: 'sample', command: 'check', name: 'demo', pattern: 'foo' },
  wideInput: { path: WIDE_PATH, query: '中文查询 🎉', command: 'echo 你好', name: '中文', pattern: '中文*' },
  outputs: [{ label: 'generic', value: { ok: true, count: 2, result: 'done', content: 'sample output\nline 2', filenames: ['a.ts', 'b.ts'], numFiles: 2, durationMs: 12 } }],
  errors: [{ label: 'plain', value: '<tool_use_error>sample failure: 中文错误</tool_use_error>' }],
}

async function renderNode(node: unknown, cols: number): Promise<string> {
  if (node === null || node === undefined || node === false) return '<null>'
  if (typeof node === 'string' || typeof node === 'number') return `STR:${JSON.stringify(String(node))}`
  const wrapped = React.createElement(
    AppStateProvider,
    { initialState: getDefaultAppState() },
    React.createElement(ThemeProvider, { initialState: 'dark' }, node as React.ReactElement),
  )
  return await renderToAnsiString(wrapped, cols)
}

function safeCall<T>(fn: () => T): { ok: true; value: T } | { ok: false; error: string } {
  try {
    return { ok: true, value: fn() }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function resolveMember(tool: Record<string, unknown>, view: Record<string, unknown> | undefined, key: string): unknown {
  if (view && key in view && view[key] !== undefined) return view[key]
  return tool[key]
}

async function dumpTool(tool: Record<string, unknown>): Promise<string> {
  const name = String(tool.name)
  const view = findToolView?.(name)
  const fix = TOOL_FIXTURES[name] ?? DEFAULT_FIXTURE
  const sections: string[] = [`### TOOL: ${name} (view=${view ? 'registry' : 'tool'})`]

  const record = async (label: string, fn: () => unknown, renderCols?: number[]) => {
    const called = safeCall(fn)
    if (!called.ok) {
      sections.push(`== ${label} ==\nTHREW: ${called.error}`)
      return
    }
    if (!renderCols) {
      sections.push(`== ${label} ==\n${JSON.stringify(called.value)}`)
      return
    }
    for (const cols of renderCols) {
      const rendered = await safeCall(async () => await renderNode(called.value, cols))
      if (!rendered.ok) {
        sections.push(`== ${label} [cols=${cols}] ==\nRENDER_THREW: ${rendered.error}`)
      } else {
        try {
          const text = await rendered.value
          sections.push(`== ${label} [cols=${cols}] ==\n${text}`)
        } catch (err) {
          sections.push(`== ${label} [cols=${cols}] ==\nRENDER_THREW: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    }
  }

  const ufn = resolveMember(tool, view, 'userFacingName') as ((input?: unknown) => string) | undefined
  if (typeof ufn === 'function') {
    await record('userFacingName(default)', () => ufn(fix.input))
    await record('userFacingName(wide)', () => ufn(fix.wideInput))
    await record('userFacingName(undefined)', () => ufn(undefined))
  }

  const sum = resolveMember(tool, view, 'getToolUseSummary') as ((input?: unknown) => string | null) | undefined
  if (typeof sum === 'function') {
    await record('getToolUseSummary(default)', () => sum(fix.input))
    await record('getToolUseSummary(wide)', () => sum(fix.wideInput))
    await record('getToolUseSummary(undefined)', () => sum(undefined))
  }

  const act = resolveMember(tool, view, 'getActivityDescription') as ((input?: unknown) => string | null) | undefined
  if (typeof act === 'function') {
    await record('getActivityDescription(default)', () => act(fix.input))
    await record('getActivityDescription(wide)', () => act(fix.wideInput))
  }

  const trunc = resolveMember(tool, view, 'isResultTruncated') as ((out?: unknown) => boolean) | undefined
  if (typeof trunc === 'function') {
    for (const out of fix.outputs) {
      await record(`isResultTruncated(${out.label})`, () => trunc(out.value))
    }
    await record('isResultTruncated(undefined)', () => trunc(undefined))
  }

  const head = resolveMember(tool, view, 'settledToolUseHead') as ((inp?: unknown, out?: unknown) => unknown) | undefined
  if (typeof head === 'function') {
    for (const out of fix.outputs) {
      await record(`settledToolUseHead(${out.label})`, () => head(fix.input, out.value))
    }
  }

  const rUse = resolveMember(tool, view, 'renderToolUseMessage') as ((inp?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rUse === 'function') {
    await record('renderToolUseMessage(collapsed)', () => rUse(fix.input, { verbose: false, theme: 'dark', commands: [] }), [120, 44])
    await record('renderToolUseMessage(expanded)', () => rUse(fix.input, { verbose: true, theme: 'dark', commands: [] }), [120, 44])
    await record('renderToolUseMessage(wide-collapsed)', () => rUse(fix.wideInput, { verbose: false, theme: 'dark', commands: [] }), [120, 44])
    await record('renderToolUseMessage(wide-expanded)', () => rUse(fix.wideInput, { verbose: true, theme: 'dark', commands: [] }), [120, 44])
  }

  const rTag = resolveMember(tool, view, 'renderToolUseTag') as ((inp?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rTag === 'function') {
    await record('renderToolUseTag(collapsed)', () => rTag(fix.input, { verbose: false }), [120])
    await record('renderToolUseTag(expanded)', () => rTag(fix.input, { verbose: true }), [120])
  }

  const rRes = resolveMember(tool, view, 'renderToolResultMessage') as ((out?: unknown, prog?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rRes === 'function') {
    for (const out of fix.outputs) {
      await record(`renderToolResultMessage(${out.label},collapsed)`, () => rRes(out.value, [], { verbose: false, isTranscriptMode: false, theme: 'dark', tools: [] }), [120, 44])
      await record(`renderToolResultMessage(${out.label},expanded)`, () => rRes(out.value, [], { verbose: true, isTranscriptMode: true, theme: 'dark', tools: [] }), [120, 44])
    }
  }

  const rErr = resolveMember(tool, view, 'renderToolUseErrorMessage') as ((err?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rErr === 'function') {
    for (const err of fix.errors) {
      await record(`renderToolUseErrorMessage(${err.label},collapsed)`, () => rErr(err.value, { verbose: false, progressMessagesForMessage: [], tools: [] }), [120, 44])
      await record(`renderToolUseErrorMessage(${err.label},expanded)`, () => rErr(err.value, { verbose: true, progressMessagesForMessage: [], tools: [] }), [120, 44])
    }
  }

  const rRej = resolveMember(tool, view, 'renderToolUseRejectedMessage') as ((inp?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rRej === 'function') {
    await record('renderToolUseRejectedMessage(default)', () => rRej(fix.input, { columns: 120, verbose: false, progressMessagesForMessage: [], tools: [], style: 'condensed' }), [120, 44])
    await record('renderToolUseRejectedMessage(wide)', () => rRej(fix.wideInput, { columns: 44, verbose: true, progressMessagesForMessage: [], tools: [], style: 'condensed' }), [44])
  }

  const rProg = resolveMember(tool, view, 'renderToolUseProgressMessage') as ((prog?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rProg === 'function') {
    await record('renderToolUseProgressMessage(empty)', () => rProg([], { verbose: false, tools: [] }), [120])
  }

  const rQueue = resolveMember(tool, view, 'renderToolUseQueuedMessage') as ((inp?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rQueue === 'function') {
    await record('renderToolUseQueuedMessage(default)', () => rQueue(fix.input, { verbose: false }), [120])
  }

  const rGroup = resolveMember(tool, view, 'renderGroupedToolUse') as ((items?: unknown, opts?: unknown) => unknown) | undefined
  if (typeof rGroup === 'function') {
    const items = [
      { param: { id: 'u1', name, input: fix.input }, isResolved: true, isError: false, isInProgress: false, progressMessages: [], result: { content: 'ok', toolUseResult: fix.outputs[0]?.value } },
      { param: { id: 'u2', name, input: fix.wideInput }, isResolved: true, isError: false, isInProgress: false, progressMessages: [], result: { content: 'ok', toolUseResult: fix.outputs[0]?.value } },
    ]
    await record('renderGroupedToolUse(collapsed)', () => rGroup(items, { verbose: false, isTranscriptMode: false, shouldAnimate: false }), [120, 44])
    await record('renderGroupedToolUse(expanded)', () => rGroup(items, { verbose: true, isTranscriptMode: true, shouldAnimate: false }), [120, 44])
  }

  const rComp = resolveMember(tool, view, 'renderCompactSummary') as ((...args: unknown[]) => unknown) | undefined
  if (typeof rComp === 'function') {
    await record('renderCompactSummary(default)', () => rComp(fix.input, fix.outputs[0]?.value), [120])
  }

  return sections.join('\n\n') + '\n'
}

rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })

const allTools = getAllBaseTools() as unknown as Array<Record<string, unknown>>
const selected = onlyTools ? allTools.filter(t => onlyTools.has(String(t.name))) : allTools
const hashes: Record<string, { bytes: number; sha256: string; source: string }> = {}

await runWithCwdOverride('/workspace/demo-repo', async () => {
  for (const tool of selected) {
    const name = String(tool.name)
    const text = await dumpTool(tool)
    const normalized = text.replace(/\(view=(registry|tool)\)/, '(view=*)')
    writeFileSync(join(outDir, `${name}.txt`), normalized)
    hashes[name] = {
      bytes: Buffer.byteLength(normalized),
      sha256: createHash('sha256').update(normalized).digest('hex'),
      source: findToolView?.(name) ? 'registry' : 'tool',
    }
  }
})

writeFileSync(join(outDir, '_summary.json'), JSON.stringify({ toolCount: selected.length, tools: hashes }, null, 2) + '\n')
console.log(`DUMPED ${selected.length} tool(s) to ${outDir} (total ${Object.values(hashes).reduce((a, b) => a + b.bytes, 0).toLocaleString()} B)`)
process.exit(0)
