import { FILE_NOT_FOUND_CWD_NOTE } from '../../src/platform/files/file.js'
import { DONT_ASK_REJECT_MESSAGE, REJECT_MESSAGE_WITH_REASON_PREFIX } from '../../src/engine/message-shapes/rejectionText.js'

export type ToolCardFixture = {
  inputs: Array<{ label: string; value: Record<string, unknown>; allowNullUse?: boolean }>
  outputs: Array<{ label: string; value: unknown; allowNullResult?: boolean }>
  errors: Array<{ label: string; value: string }>
  progress?: Array<{ label: string; items: Array<{ data: Record<string, unknown> }> }>
  grouped?: boolean
}

export const LONG_LINE = 'x'.repeat(180)
export const WIDE_PATH = '/workspace/demo-repo/中文目录/测试文件_🚀_long_name.ts'

const STD_FILE = '/workspace/demo-repo/src/index.ts'
const STD_CWD = '/workspace/demo-repo'
export const STD_REJECTED_WITH_REASON = `${REJECT_MESSAGE_WITH_REASON_PREFIX}use ripgrep on src/ only`

export const TOOL_CARD_FIXTURES: Readonly<Record<string, ToolCardFixture>> = {
  Grep: {
    inputs: [
      { label: 'with-path', value: { pattern: 'renderToolResultMessage', path: '/workspace/demo-repo/src/screen', glob: '*.tsx', output_mode: 'files_with_matches' } },
      { label: 'no-path', value: { pattern: 'findToolView', output_mode: 'files_with_matches' } },
      { label: 'wide-with-path', value: { pattern: `中文搜索_${LONG_LINE.slice(0, 60)}`, path: WIDE_PATH, output_mode: 'content' } },
    ],
    outputs: [
      { label: 'files-hit', value: { mode: 'files_with_matches', numFiles: 3, filenames: ['src/a.tsx', 'src/b.tsx', 'src/c.tsx'] } },
      { label: 'files-zero', value: { mode: 'files_with_matches', numFiles: 0, filenames: [] } },
      { label: 'files-one-truncated', value: { mode: 'files_with_matches', numFiles: 1, filenames: ['src/only.tsx'], appliedLimit: 1, appliedOffset: 5 } },
      { label: 'content-wide', value: { mode: 'content', numFiles: 2, numLines: 4, filenames: [WIDE_PATH, 'src/other.ts'], content: `${WIDE_PATH}:12:const greeting = "你好世界 🎉"\nsrc/other.ts:44:${LONG_LINE}`, appliedLimit: 250 } },
      { label: 'count-mode', value: { mode: 'count', numFiles: 2, numMatches: 7, filenames: ['src/a.tsx', 'src/b.tsx'], content: 'src/a.tsx:5\nsrc/b.tsx:2' } },
    ],
    errors: [
      { label: 'plain', value: 'ripgrep exited with code 2: regex parse error' },
      { label: 'multiline-stack', value: 'Error: regex failed\nline 2 detail\nline 3 detail\nline 4 detail\nline 5 detail\nline 6 detail\nline 7 detail\nline 8 detail\nline 9 detail\nline 10 detail\nline 11 detail\nline 12 detail\n    at search (grep.ts:10:2)\n    at run (grep.ts:20:4)' },
      { label: 'cwd-note', value: `<tool_use_error>Path does not exist: missing/dir. ${FILE_NOT_FOUND_CWD_NOTE}</tool_use_error>` },
      { label: 'denied', value: DONT_ASK_REJECT_MESSAGE('Grep') },
      { label: 'wide', value: `<tool_use_error>路径不存在: ${WIDE_PATH}</tool_use_error>` },
    ],
  },
  Glob: {
    inputs: [
      { label: 'with-path', value: { pattern: 'src/**/*.tsx', path: '/workspace/demo-repo/src' } },
      { label: 'no-path', value: { pattern: '**/*.ts' } },
      { label: 'wide-with-path', value: { pattern: `**/中文_*_🚀_${LONG_LINE.slice(0, 60)}.tsx`, path: WIDE_PATH } },
    ],
    outputs: [
      { label: 'files-hit', value: { durationMs: 14, numFiles: 3, filenames: ['src/a.tsx', 'src/b.tsx', 'src/c.tsx'], truncated: false } },
      { label: 'files-empty', value: { durationMs: 0, numFiles: 0, filenames: [], truncated: false } },
      { label: 'files-wide-truncated', value: { durationMs: 88, numFiles: 100, filenames: [WIDE_PATH, `src/${LONG_LINE.slice(0, 80)}.ts`], truncated: true, ignored: 42 } },
    ],
    errors: [
      { label: 'plain', value: 'ENOENT: no such file or directory' },
      { label: 'cwd-note', value: `<tool_use_error>Directory missing. ${FILE_NOT_FOUND_CWD_NOTE}</tool_use_error>` },
      { label: 'denied', value: 'Permission to use Glob has been denied.' },
      { label: 'wide', value: `无法读取 ${WIDE_PATH}` },
    ],
  },
  Bash: {
    inputs: [
      { label: 'simple', value: { command: 'echo hello && ls -la', description: 'List files' } },
      { label: 'no-desc-multiline', value: { command: 'git status\ngit diff --stat\necho done' } },
      { label: 'sed-inplace', value: { command: "sed -i '' 's/old/new/g' src/index.ts" } },
      { label: 'wide', value: { command: `echo "你好 🎉 ${LONG_LINE.slice(0, 50)}"`, description: '中文命令' } },
    ],
    outputs: [
      { label: 'stdout', value: { stdout: 'hello\nline2\n', stderr: '', interrupted: false, isImage: false, noOutputExpected: false } },
      { label: 'truncated-long', value: { stdout: Array.from({ length: 12 }, (_, i) => `line ${i + 1}: ${LONG_LINE.slice(0, 60)}`).join('\n'), stderr: 'warning: minor\n', interrupted: false, isImage: false, noOutputExpected: false } },
      { label: 'image', value: { stdout: '', stderr: '', interrupted: false, isImage: true, noOutputExpected: false } },
      { label: 'empty-expected', value: { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: true } },
      { label: 'empty-no-output', value: { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false } },
      { label: 'empty-return-note-persisted', value: { stdout: '', stderr: '', interrupted: false, isImage: false, returnCodeInterpretation: 'Exited with status 1', persistedOutputSize: 4096 } },
      { label: 'background', value: { stdout: '', stderr: '', interrupted: false, isImage: false, backgroundTaskId: 'bg-123' } },
      { label: 'cwd-reset', value: { stdout: 'ok', stderr: 'Shell cwd was reset to /workspace/demo-repo', interrupted: false, isImage: false } },
    ],
    errors: [
      { label: 'exit-1', value: 'Exit code 1\nfatal: error' },
      { label: 'denied', value: 'Permission to use Bash has been denied.' },
    ],
    progress: [
      { label: 'live-tail', items: [{ data: { type: 'bash_progress', output: 'building step 1\nbuilding step 2', fullOutput: 'building step 1\nbuilding step 2', elapsedTimeSeconds: 3, totalLines: 2, totalBytes: 32 } }] },
    ],
  },
  Edit: {
    inputs: [
      { label: 'replace', value: { file_path: STD_FILE, old_string: 'const a = 1', new_string: 'const a = 2' } },
      { label: 'create-empty-old', value: { file_path: STD_FILE, old_string: '', new_string: 'export const fresh = true\n' } },
      { label: 'wide', value: { file_path: WIDE_PATH, old_string: '你好', new_string: '世界 🎉' } },
    ],
    outputs: [
      { label: 'patch', value: { filePath: STD_FILE, oldString: 'const a = 1', newString: 'const a = 2', originalFile: 'const a = 1\n', structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-const a = 1', '+const a = 2'] }], userModified: false, replaceAll: false } },
      { label: 'empty-patch', value: { filePath: STD_FILE, oldString: '', newString: '', originalFile: '', structuredPatch: [], userModified: false, replaceAll: false } },
      { label: 'no-change', value: { filePath: STD_FILE, oldString: 'const a = 1', newString: 'const a = 1', originalFile: 'const a = 1\n', structuredPatch: [], userModified: false, replaceAll: false, noChange: { guidance: 'Already matches', stop: false, streak: 1 } } },
    ],
    errors: [
      { label: 'not-found', value: '<tool_use_error>String to replace not found in file.</tool_use_error>' },
      { label: 'denied', value: DONT_ASK_REJECT_MESSAGE('Edit') },
    ],
  },
  Write: {
    inputs: [
      { label: 'create', value: { file_path: '/workspace/demo-repo/src/new.ts', content: 'export const ok = true\n' } },
      { label: 'empty', value: { file_path: '/workspace/demo-repo/src/empty.ts', content: '' } },
      { label: 'wide', value: { file_path: WIDE_PATH, content: 'export const msg = "你好 🎉"\n' } },
    ],
    outputs: [
      { label: 'create', value: { type: 'create', filePath: '/workspace/demo-repo/src/new.ts', content: 'export const ok = true\n', structuredPatch: [], originalFile: null } },
      { label: 'create-empty', value: { type: 'create', filePath: '/workspace/demo-repo/src/empty.ts', content: '', structuredPatch: [], originalFile: null } },
      { label: 'create-long', value: { type: 'create', filePath: '/workspace/demo-repo/src/long.ts', content: Array.from({ length: 14 }, (_, i) => `export const line${i + 1} = ${i + 1}`).join('\n') + '\n', structuredPatch: [], originalFile: null } },
      { label: 'update', value: { type: 'update', filePath: STD_FILE, content: 'export const ok = 2\n', structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-export const ok = 1', '+export const ok = 2'] }], originalFile: 'export const ok = 1\n' } },
      { label: 'no-change', value: { type: 'no-change', filePath: STD_FILE, content: 'export const ok = 1\n', structuredPatch: [], originalFile: 'export const ok = 1\n' } },
      { label: 'sqlite-delete', value: { type: 'delete', filePath: '/workspace/demo-repo/app.db:users', content: 'id=42', structuredPatch: [], originalFile: null } },
      { label: 'sqlite-not-found', value: { type: 'not-found', filePath: '/workspace/demo-repo/app.db:users', content: '', structuredPatch: [], originalFile: null } },
    ],
    errors: [
      { label: 'eacces', value: 'EACCES: permission denied' },
      { label: 'denied', value: DONT_ASK_REJECT_MESSAGE('Write') },
    ],
  },
  Read: {
    inputs: [
      { label: 'text-range', value: { file_path: STD_FILE, offset: 1, limit: 40 } },
      { label: 'pages', value: { file_path: '/workspace/demo-repo/doc.pdf', pages: '2-6' } },
      { label: 'offset-only', value: { file_path: STD_FILE, offset: 15 } },
      { label: 'wide', value: { file_path: WIDE_PATH, offset: 1, limit: 20 } },
    ],
    outputs: [
      { label: 'text', value: { type: 'text', file: { filePath: STD_FILE, content: 'export const x = 1\nexport const y = 2\n', numLines: 2, startLine: 1, totalLines: 10 } } },
      { label: 'image', value: { type: 'image', file: { base64: 'AAAA', type: 'image/png', originalSize: 1024 } } },
      { label: 'notebook', value: { type: 'notebook', file: { filePath: '/workspace/demo-repo/nb.ipynb', cells: [{ cell: 0, cellType: 'code', source: '1+1', language: 'python' }] } } },
      { label: 'notebook-empty', value: { type: 'notebook', file: { filePath: '/workspace/demo-repo/empty.ipynb', cells: [] } } },
      { label: 'pdf', value: { type: 'pdf', file: { filePath: '/workspace/demo-repo/doc.pdf', base64: 'AAAA', originalSize: 2048 } } },
      { label: 'parts', value: { type: 'parts', file: { filePath: '/workspace/demo-repo/doc.pdf', count: 3, originalSize: 4096, outputDir: '/tmp/parts' } } },
      { label: 'file-unchanged', value: { type: 'file_unchanged', file: { filePath: STD_FILE } } },
    ],
    errors: [
      { label: 'not-found', value: `<tool_use_error>File does not exist. ${FILE_NOT_FOUND_CWD_NOTE}</tool_use_error>` },
      { label: 'generic-tag', value: '<tool_use_error>Permission denied reading file</tool_use_error>' },
      { label: 'denied', value: DONT_ASK_REJECT_MESSAGE('Read') },
    ],
  },
  Crewmate: {
    inputs: [
      { label: 'default', value: { description: 'Audit build seams', prompt: 'Check module boundaries', crewmate_type: 'research', model: 'claude-opus-5-5' } },
      { label: 'non-default-model', value: { description: 'Check non-default model tag', prompt: 'Check tag', crewmate_type: 'research', model: 'claude-sonnet-4-5' } },
      { label: 'wide', value: { description: '检查中文边界 🚀', prompt: 'Inspect paths', name: 'scout-1', run_in_background: true } },
    ],
    outputs: [
      { label: 'completed', value: { status: 'completed', agentId: 'a123', prompt: 'Check module boundaries', content: [{ type: 'text', text: 'All seams checked.' }], totalDurationMs: 1200, totalTokens: 4200, totalToolUseCount: 5, usage: { input_tokens: 3000, output_tokens: 1200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, server_tool_use: null, service_tier: null, cache_creation: null } } },
      { label: 'async-launched', value: { status: 'async_launched', agentId: 'a456', description: 'Audit build seams', prompt: 'Check module boundaries', outputFile: '/tmp/a456.output' } },
    ],
    errors: [{ label: 'failed', value: 'Crewmate failed: timeout exceeded' }],
    progress: [
      {
        label: 'nested-tool',
        items: [
          {
            data: {
              type: 'agent_progress',
              agentId: 'a123',
              prompt: 'Check module boundaries',
              message: {
                type: 'assistant',
                uuid: 'u-prog-1',
                message: {
                  id: 'm1',
                  role: 'assistant',
                  type: 'message',
                  model: 'claude-opus-5-5',
                  content: [{ type: 'tool_use', id: 'tu1', name: 'Grep', input: { pattern: 'findToolView' } }],
                  stop_reason: null,
                  stop_sequence: null,
                  usage: { input_tokens: 10, output_tokens: 5 },
                },
              },
              normalizedMessages: [],
            },
          },
        ],
      },
    ],
    grouped: true,
  },
  Skill: {
    inputs: [
      { label: 'plain', value: { skill: 'code-review', args: '--strict' } },
      { label: 'wide', value: { skill: '中文技能', args: '参数 🚀' } },
    ],
    outputs: [
      { label: 'inline', value: { success: true, commandName: 'code-review', status: 'inline', allowedTools: ['Read', 'Grep'], model: 'claude-opus-5-5' } },
      { label: 'forked', value: { success: true, commandName: 'code-review', status: 'forked', agentId: 'a99', result: 'Review complete' } },
    ],
    errors: [{ label: 'missing', value: 'Unknown skill: missing' }],
    progress: [{ label: 'running', items: [{ data: { type: 'skill_progress', prompt: 'Running skill', message: { type: 'assistant', uuid: 's1', message: { role: 'assistant', content: [{ type: 'text', text: 'checking' }] } } } }] }],
  },
  TaskStop: {
    inputs: [
      { label: 'by-id', value: { task_id: 'b12345' } },
      { label: 'wide', value: { task_id: '任务_🚀' } },
    ],
    outputs: [
      { label: 'stopped-cmd', value: { message: 'Stopped', task_id: 'b12345', task_type: 'local_bash', command: 'npm run dev', processes_ended: 2, process_survivors: 0 } },
      { label: 'already-finished', value: { message: 'Already finished', task_id: 'b12345', task_type: 'local_bash', command: 'npm test', already_finished: 'exited 0' } },
      { label: 'survivors', value: { message: 'Stopped with survivors', task_id: 'b12345', task_type: 'local_bash', command: LONG_LINE, processes_ended: 1, process_survivors: 2 } },
      { label: 'stopped-no-count', value: { message: 'Stopped', task_id: 'b12345', task_type: 'local_bash', command: 'npm run watch' } },
    ],
    errors: [{ label: 'not-found', value: 'Task b12345 not found' }],
  },
  NotebookEdit: {
    inputs: [
      { label: 'replace', value: { notebook_path: '/workspace/demo-repo/nb.ipynb', cell_id: 'cell-1', new_source: 'print("hi")', cell_type: 'code', edit_mode: 'replace' } },
      { label: 'delete', value: { notebook_path: '/workspace/demo-repo/nb.ipynb', cell_id: 'cell-2', new_source: '', cell_type: 'code', edit_mode: 'delete' } },
      { label: 'wide', value: { notebook_path: WIDE_PATH, new_source: '# 中文标题 🎉', cell_type: 'markdown', edit_mode: 'insert' } },
    ],
    outputs: [
      { label: 'replaced', value: { new_source: 'print("hi")', cell_id: 'cell-1', cell_type: 'code', language: 'python', edit_mode: 'replace', notebook_path: '/workspace/demo-repo/nb.ipynb', original_file: '{}', updated_file: '{}' } },
      { label: 'with-error', value: { new_source: '', cell_id: 'cell-1', cell_type: 'code', language: 'python', edit_mode: 'replace', notebook_path: '/workspace/demo-repo/nb.ipynb', original_file: '{}', updated_file: '{}', error: 'Invalid cell index' } },
    ],
    errors: [
      { label: 'plain', value: 'Cell not found' },
      { label: 'tag-error', value: '<tool_use_error>Cell not found</tool_use_error>' },
    ],
  },
  WebFetch: {
    inputs: [
      { label: 'url', value: { url: 'https://example.com/docs', prompt: 'Extract API summary' } },
      { label: 'wide', value: { url: 'https://example.com/中文', prompt: '总结 🚀' } },
    ],
    outputs: [
      { label: 'ok-200', value: { bytes: 4096, code: 200, codeText: 'OK', result: 'Summary text', durationMs: 210, url: 'https://example.com/docs' } },
    ],
    errors: [{ label: 'plain', value: 'HTTP 404 Not Found' }],
  },
  WebSearch: {
    inputs: [
      { label: 'query', value: { query: 'Node 26 compile cache' } },
      { label: 'wide', value: { query: '中文搜索测试 🚀', allowed_domains: ['nodejs.org'], blocked_domains: ['example.org'] } },
    ],
    outputs: [
      { label: 'hits', value: { query: 'Node 26 compile cache', results: ['Cached summary'], durationSeconds: 0.42, via: 'brave', tier: 'keyed' } },
      { label: 'structured-cached-hint', value: { query: 'Node 26 compile cache', results: [{ tool_use_id: 'ws-1', content: [{ title: 'Node 26', url: 'https://nodejs.org', snippet: 'Node 26 compile cache docs', source_type: 'brave' }] }], durationSeconds: 1.4, via: 'brave', tier: 'keyed', cached: true, hint: 'Try narrowing allowed_domains' } },
    ],
    errors: [{ label: 'plain', value: 'Search provider timed out' }],
    progress: [
      { label: 'query-update', items: [{ data: { type: 'query_update', query: 'Node 26' } }] },
      { label: 'results-received', items: [{ data: { type: 'search_results_received', resultCount: 4, query: 'Node 26' } }] },
      { label: 'unknown-progress', items: [{ data: { type: 'other_event' } }] },
    ],
  },
  ProviderSearch: {
    inputs: [
      { label: 'query', value: { query: 'Mercury CLI' } },
      { label: 'wide', value: { query: '中文查询 🚀' } },
    ],
    outputs: [
      { label: 'hits', value: { query: 'Mercury CLI', results: ['Cached summary'], durationSeconds: 0.25, via: 'anthropic-native', tier: 'native' } },
    ],
    errors: [{ label: 'plain', value: 'Provider search unavailable' }],
  },
  AskUserQuestion: {
    inputs: [
      { label: 'single-null-use-by-design', value: { questions: [{ question: 'Pick a target?', header: 'Target', options: [{ label: 'Local', description: 'Run locally' }, { label: 'Cloud', description: 'Run on cloud' }], multiSelect: false }] }, allowNullUse: true },
    ],
    outputs: [
      { label: 'answered', value: { questions: [{ question: 'Pick a target?', header: 'Target', options: [{ label: 'Local', description: 'Run locally' }, { label: 'Cloud', description: 'Run on cloud' }], multiSelect: false }], answers: { 'Pick a target?': 'Local' } } },
    ],
    errors: [{ label: 'plain', value: 'Cancelled by user' }],
  },
  ApolloReview: {
    inputs: [
      { label: 'spec-null-use-by-design', value: { summary: 'Split tool views cleanly', blockers: [], specFiles: ['docs/spec.md'] }, allowNullUse: true },
    ],
    outputs: [
      { label: 'approved', value: { summary: 'Split tool views cleanly', blockers: [], specFiles: ['docs/spec.md'], runNote: 'npm run dev', buildStarted: true, buildMode: 'default', buildModeTitle: 'Build' } },
      { label: 'blockers', value: { summary: 'Spec needs clarification', blockers: ['Missing auth choice', 'Unclear target OS'], specFiles: ['docs/spec.md'], buildStarted: false } },
      { label: 'continue', value: { summary: 'Still interviewing', blockers: [], specFiles: [], buildStarted: false, interviewContinues: true } },
    ],
    errors: [{ label: 'plain', value: 'Review declined' }],
  },
  LspRead: {
    inputs: [{ label: 'definition', value: { operation: 'definition', filePath: STD_FILE, line: 10, character: 4 } }],
    outputs: [{ label: 'found', value: { operation: 'definition', result: 'src/index.ts:10:4', filePath: STD_FILE, resultCount: 1, fileCount: 1 } }],
    errors: [{ label: 'plain', value: 'No language server for file' }],
  },
  LspRename: {
    inputs: [{ label: 'rename', value: { filePath: STD_FILE, line: 10, character: 4, newName: 'nextName', apply: false } }],
    outputs: [{ label: 'preview', value: { operation: 'rename', result: '1 file, 2 edits', filePath: STD_FILE, resultCount: 2, fileCount: 1, applied: false } }],
    errors: [{ label: 'plain', value: 'Cannot rename symbol' }],
  },
  LspMoveSymbol: {
    inputs: [{ label: 'move', value: { filePath: STD_FILE, line: 10, character: 4, targetPath: '/workspace/demo-repo/src/target.ts', apply: false } }],
    outputs: [{ label: 'preview', value: { operation: 'moveSymbol', result: 'Moved symbol', filePath: STD_FILE, resultCount: 1, fileCount: 2, applied: false } }],
    errors: [{ label: 'plain', value: 'Symbol not movable' }],
  },
  LspMoveFile: {
    inputs: [{ label: 'move', value: { filePath: STD_FILE, newPath: '/workspace/demo-repo/src/moved.ts', apply: false } }],
    outputs: [{ label: 'preview', value: { operation: 'moveFile', result: 'Updated 3 imports', filePath: STD_FILE, resultCount: 3, fileCount: 2, applied: false } }],
    errors: [{ label: 'plain', value: 'Target already exists' }],
  },
  LspCodeAction: {
    inputs: [{ label: 'list', value: { filePath: STD_FILE, line: 10, character: 4 } }],
    outputs: [{ label: 'actions', value: { operation: 'codeAction', result: 'Organize imports', filePath: STD_FILE, resultCount: 1, fileCount: 1 } }],
    errors: [{ label: 'plain', value: 'No code actions' }],
  },
  LspFormat: {
    inputs: [{ label: 'format', value: { filePath: STD_FILE, apply: false } }],
    outputs: [{ label: 'formatted', value: { operation: 'format', result: 'Formatted', filePath: STD_FILE, resultCount: 1, fileCount: 1, applied: false } }],
    errors: [{ label: 'plain', value: 'Formatter failed' }],
  },
  LspRequest: {
    inputs: [{ label: 'req', value: { filePath: STD_FILE, method: 'textDocument/hover' } }],
    outputs: [{ label: 'ok', value: { operation: 'request', result: 'const x: number', filePath: STD_FILE } }],
    errors: [{ label: 'plain', value: 'Method not supported' }],
  },
  Inspect: {
    inputs: [{ label: 'ref', value: { ref: 'mercury://seat' } }],
    outputs: [
      { label: 'ok', value: { ref: 'mercury://seat', state: 'ok', title: 'seat record', result: 'model: claude-opus-5-5' } },
      { label: 'long', value: { ref: 'mercury://seat', state: 'ok', result: Array.from({ length: 14 }, (_, i) => `row ${i + 1}`).join('\n') } },
    ],
    errors: [{ label: 'plain', value: 'Unknown reference' }],
  },
  Service: {
    inputs: [
      { label: 'list', value: { op: 'list' } },
      { label: 'start', value: { op: 'start', name: 'api', command: 'node', args: ['server.js'] } },
    ],
    outputs: [
      { label: 'listed', value: { op: 'list', name: 'api', state: 'running', result: 'pid 42\nready' } },
      { label: 'long', value: { op: 'logs', name: 'api', state: 'running', result: Array.from({ length: 16 }, (_, i) => `log line ${i + 1}`).join('\n') } },
    ],
    errors: [{ label: 'plain', value: 'Service failed to start' }],
  },
  Test: {
    inputs: [
      { label: 'run', value: { op: 'run', path: 'tests/unit.test.ts' } },
      { label: 'node-changed', value: { op: 'run', node: 'unit::add', changed: true, profile: 'fast', framework: 'vitest' } },
    ],
    outputs: [
      { label: 'passed', value: { op: 'run', outcome: 'passed', record: { counts: { passed: 5, failed: 1, errored: 1, skipped: 2 } }, result: '5 passed' } },
      { label: 'long', value: { op: 'run', outcome: 'failed', result: Array.from({ length: 16 }, (_, i) => `test case ${i + 1}`).join('\n') } },
    ],
    progress: [
      { label: 'running', items: [{ data: { type: 'test_progress', line: 'running tests/unit.test.ts' } }] },
    ],
    errors: [{ label: 'plain', value: 'Test runner crashed' }],
  },
  Eval: {
    inputs: [{ label: 'js', value: { language: 'js', code: '1 + 2', title: 'Quick sum' } }],
    outputs: [{ label: 'ok', value: { status: 'ok', language: 'js', title: 'Quick sum', resultRepr: '3', stdout: { text: '3\n', truncated: false }, stderr: { text: '', truncated: false }, displays: [], annotations: [], durationMs: 12 } }],
    errors: [{ label: 'plain', value: 'ReferenceError: x is not defined' }],
    progress: [{ label: 'running', items: [{ data: { type: 'eval_progress', phase: 'running', elapsedMs: 120, stdout: 'working...' } }] }],
  },
  Launch: {
    inputs: [
      { label: 'list', value: { op: 'list' } },
      { label: 'run', value: { op: 'run', profile: 'dev', session: 'web' } },
    ],
    outputs: [
      { label: 'ok', value: { op: 'list', outcome: 'succeeded', result: '1 profile' } },
      { label: 'long', value: { op: 'logs', outcome: 'running', result: Array.from({ length: 16 }, (_, i) => `launch line ${i + 1}`).join('\n') } },
    ],
    errors: [{ label: 'plain', value: 'Profile not found' }],
  },
  Transaction: {
    inputs: [
      { label: 'status', value: { op: 'status' } },
      { label: 'finish', value: { op: 'finish', verdict: 'completed' } },
    ],
    outputs: [
      { label: 'ok', value: { op: 'status', outcome: 'ok', result: '1 file modified' } },
      { label: 'long', value: { op: 'status', outcome: 'ok', result: Array.from({ length: 14 }, (_, i) => `tx line ${i + 1}`).join('\n') } },
    ],
    errors: [{ label: 'plain', value: 'No active transaction' }],
  },
  Structure: {
    inputs: [
      { label: 'query', value: { op: 'query', select: 'function', name: 'findToolView', callee: 'map', module: './registry.js' } },
      { label: 'preview', value: { op: 'preview', action: 'rename' } },
      { label: 'apply', value: { op: 'apply', previewId: 'pv-1' } },
      { label: 'explain', value: { op: 'explain', matchId: 'm-1' } },
    ],
    outputs: [
      { label: 'ok', value: { op: 'query', outcome: 'succeeded', result: '1 match' } },
      { label: 'preview-long', value: { op: 'preview', outcome: 'succeeded', result: Array.from({ length: 16 }, (_, i) => `match ${i + 1}`).join('\n') } },
      { label: 'apply-ok', value: { op: 'apply', outcome: 'succeeded', result: 'applied 1 edit' } },
      {
        label: 'change-view',
        value: {
          op: 'preview',
          outcome: 'succeeded',
          result: 'preview',
          changeView: {
            state: 'proposed',
            action: 'rename',
            refs: [],
            files: [{ file: STD_FILE, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-const a = 1', '+const b = 1'] }], changedLines: 2, added: 1, removed: 1 }],
          },
        },
      },
    ],
    errors: [{ label: 'plain', value: 'Parse error' }],
  },
  AstSearch: {
    inputs: [
      { label: 'pattern', value: { pattern: 'findToolView($A)', path: STD_CWD } },
      { label: 'count', value: { pattern: 'findToolView($A)', glob: '*.ts', lang: 'ts', mode: 'count' } },
    ],
    outputs: [
      { label: 'matches', value: { mode: 'matches', pattern: 'findToolView($A)', scope: STD_CWD, text: 'src/a.ts:10: findToolView(x)', matchCount: 2, fileCount: 1, filesSearched: 10, shown: 2, offset: 0, truncated: false, capped: false, parseFailures: 0 } },
      { label: 'capped', value: { mode: 'count', pattern: 'findToolView($A)', scope: STD_CWD, text: '100 matches', matchCount: 100, fileCount: 5, filesSearched: 50, shown: 100, offset: 0, truncated: true, capped: true, parseFailures: 0 } },
    ],
    errors: [
      { label: 'plain', value: 'Invalid AST pattern' },
      { label: 'not-found', value: '<tool_use_error>Path does not exist: missing.ts. (current working directory: /workspace/demo-repo)</tool_use_error>' },
      { label: 'parse', value: '<tool_use_error>The pattern could not be parsed</tool_use_error>' },
      { label: 'other', value: '<tool_use_error>Unexpected structural search failure</tool_use_error>' },
    ],
  },
  AstEdit: {
    inputs: [
      { label: 'dry-run', value: { pattern: 'foo($A)', rewrite: 'bar($A)', path: STD_CWD, apply: false } },
      { label: 'delete', value: { pattern: 'debug($A)', rewrite: '', path: STD_CWD, apply: true } },
      { label: 'single-rule', value: { rules: [{ pattern: 'old($A)', rewrite: 'new($A)' }], glob: '*.ts', apply: true } },
      { label: 'multi-rules', value: { rules: [{ pattern: 'a($X)', rewrite: '' }, { pattern: 'b($X)', rewrite: 'c($X)' }], path: STD_CWD, apply: false } },
    ],
    outputs: [
      { label: 'dry-run', value: { state: 'dry-run', pattern: 'foo($A)', rewrite: 'bar($A)', scope: STD_CWD, text: '2 matches in 1 file', matchCount: 2, fileCount: 1, changedPaths: [STD_FILE] } },
      { label: 'applied', value: { state: 'applied', pattern: 'foo($A)', rewrite: 'bar($A)', scope: STD_CWD, text: 'applied 2 matches', matchCount: 2, fileCount: 1, changedPaths: [STD_FILE] } },
      { label: 'no-matches', value: { state: 'no-matches', pattern: 'foo($A)', rewrite: 'bar($A)', scope: STD_CWD, text: 'no matches', matchCount: 0, fileCount: 0, changedPaths: [] } },
      { label: 'no-change-long', value: { state: 'no-change', pattern: 'foo($A)', rewrite: 'bar($A)', scope: STD_CWD, text: Array.from({ length: 16 }, (_, i) => `unchanged ${i + 1}`).join('\n'), matchCount: 0, fileCount: 0, changedPaths: [] } },
      {
        label: 'change-view',
        value: {
          state: 'dry-run',
          pattern: 'foo($A)',
          rewrite: 'bar($A)',
          scope: STD_CWD,
          text: 'preview',
          matchCount: 1,
          fileCount: 1,
          changedPaths: [STD_FILE],
          changeView: {
            state: 'proposed',
            action: 'structural edit',
            refs: [],
            files: [{ file: STD_FILE, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-foo(x)', '+bar(x)'] }], changedLines: 2, added: 1, removed: 1 }],
          },
        },
      },
    ],
    errors: [{ label: 'plain', value: 'Rewrite failed' }],
  },
  ChangeSet: {
    inputs: [{ label: 'status', value: { op: 'status', plan_id: 'cs-123' } }],
    outputs: [{ label: 'ok', value: { op: 'status', plan_id: 'cs-123', files: [STD_FILE], summary: '1 file staged' } }],
    errors: [{ label: 'plain', value: 'Anchor drifted' }],
  },
  Git: {
    inputs: [
      { label: 'status', value: { op: 'status' } },
      { label: 'diff', value: { op: 'diff', scope: 'staged' } },
      { label: 'show', value: { op: 'show', sha: '1234567890abcdef' } },
      { label: 'resolve-regions', value: { op: 'resolve', resolutions: [{ region: 'r1', take: 'ours' }] } },
    ],
    outputs: [
      { label: 'ok', value: { op: 'status', outcome: 'succeeded', result: 'clean on main' } },
      { label: 'plan-long', value: { op: 'plan', outcome: 'succeeded', result: Array.from({ length: 16 }, (_, i) => `file ${i + 1}`).join('\n') } },
      { label: 'apply-ok', value: { op: 'apply', outcome: 'succeeded', result: 'applied 1 commit' } },
    ],
    errors: [{ label: 'plain', value: 'Not a git repository' }],
  },
  Journey: {
    inputs: [
      { label: 'list', value: { op: 'list' } },
      { label: 'run', value: { op: 'run', objective: 'verify login flow', steps: [{ kind: 'command.run', command: 'echo ok' }] } },
      { label: 'status', value: { op: 'status', id: 'j-1' } },
    ],
    outputs: [
      { label: 'ok', value: { op: 'list', outcome: 'ok', journeyState: 'passed', result: '0 journeys' } },
      { label: 'long', value: { op: 'status', outcome: 'passed', result: Array.from({ length: 18 }, (_, i) => `step ${i + 1}`).join('\n') } },
    ],
    errors: [{ label: 'plain', value: 'Journey step failed' }],
  },
  Browser: {
    inputs: [
      { label: 'status', value: { op: 'status' } },
      { label: 'open', value: { op: 'open', url: 'https://example.com', tab: 'tab-1' } },
      { label: 'click-xy', value: { op: 'click', x: 100, y: 200 } },
      { label: 'type', value: { op: 'type', text: 'hello world', selector: '#q', enter: true } },
      { label: 'waitFor', value: { op: 'waitFor', text: 'Done' } },
      { label: 'extract', value: { op: 'extract', mode: 'text', selector: 'main' } },
      { label: 'viewport', value: { op: 'viewport', width: 1280, height: 720, emulation: { reducedMotion: 'reduce' } } },
      { label: 'upload', value: { op: 'upload', selector: 'input[type=file]', files: ['a.png', 'b.png', 'c.png', 'd.png'] } },
      { label: 'provision', value: { op: 'provision' } },
    ],
    outputs: [
      { label: 'ok', value: { op: 'status', outcome: 'succeeded', result: 'Browser ready' } },
      { label: 'long', value: { op: 'console', outcome: 'succeeded', result: Array.from({ length: 14 }, (_, i) => `console ${i + 1}`).join('\n') } },
    ],
    errors: [{ label: 'plain', value: 'Browser unavailable' }],
  },
  Computer: {
    inputs: [{ label: 'screenshot', value: { action: 'screenshot' } }],
    outputs: [{ label: 'ok', value: { action: 'screenshot', summary: 'Captured screen' } }],
    errors: [{ label: 'plain', value: 'Accessibility permission required' }],
  },
  EnterWorktree: {
    inputs: [{ label: 'named', value: { name: 'stage0' } }],
    outputs: [{ label: 'ok', value: { worktreePath: '/tmp/wt-stage0', worktreeBranch: 'stage0', message: 'Entered worktree' } }],
    errors: [{ label: 'plain', value: 'Worktree creation failed' }],
  },
  ExitWorktree: {
    inputs: [{ label: 'keep', value: { action: 'keep' } }],
    outputs: [
      { label: 'kept', value: { action: 'keep', originalCwd: STD_CWD, worktreePath: '/tmp/wt-stage0', worktreeBranch: 'stage0', worktreeKept: true, message: 'Kept worktree' } },
      { label: 'removed', value: { action: 'remove', originalCwd: STD_CWD, worktreePath: '/tmp/wt-stage0', worktreeKept: false, message: 'Removed worktree' } },
      { label: 'merged-landed', value: { action: 'merge', originalCwd: STD_CWD, worktreePath: '/tmp/wt-stage0', worktreeBranch: 'stage0', worktreeKept: false, verdict: { status: 'landed' }, message: 'Folded worktree' } },
      { label: 'merged-blocked', value: { action: 'merge', originalCwd: STD_CWD, worktreePath: '/tmp/wt-stage0', worktreeBranch: 'stage0', worktreeKept: true, verdict: { status: 'merge_blocked' }, message: 'Fold blocked' } },
      { label: 'merged-set-aside', value: { action: 'merge', originalCwd: STD_CWD, worktreePath: '/tmp/wt-stage0', worktreeKept: true, verdict: { status: 'set_aside' }, message: 'Fold set aside' } },
    ],
    errors: [{ label: 'plain', value: 'Not inside a worktree' }],
  },
  Checkpoint: {
    inputs: [{ label: 'goal', value: { goal: 'Before refactor' } }],
    outputs: [{ label: 'ok', value: { message: 'Checkpoint saved', goal: 'Before refactor', messageCount: 12, takenAt: '2026-01-01T00:00:00.000Z' } }],
    errors: [{ label: 'plain', value: 'Checkpoint failed' }],
  },
  Rewind: {
    inputs: [
      { label: 'report', value: { report: 'Rewinding to checkpoint' } },
      { label: 'long', value: { report: 'A very long handoff report that definitely exceeds the eighty character header limit so truncation is covered' } },
    ],
    outputs: [{ label: 'ok', value: { message: 'Rewound', goal: 'Before refactor', abandonedMessages: 4 } }],
    errors: [{ label: 'plain', value: 'No active checkpoint' }],
  },
  CrewBoard: {
    inputs: [
      { label: 'read', value: { op: 'read' } },
      { label: 'post', value: { op: 'post', kind: 'result', text: 'Done' } },
    ],
    outputs: [
      { label: 'events', value: { op: 'read', events: [], summary: '0 events' } },
      { label: 'posted', value: { ok: true, seq: 42, reach: { running: ['main'], wakes: [], held: [], parked: 0 } } },
      { label: 'posted-plain', value: { ok: true, seq: 43 } },
      { label: 'reason', value: { ok: false, reason: 'Seat is paused' } },
    ],
    errors: [{ label: 'plain', value: 'Board unavailable' }],
  },
  ResumeCrewmate: {
    inputs: [{ label: 'resume-null-use-by-design', value: { to: 'scout-1', message: 'Continue check' }, allowNullUse: true }],
    outputs: [{ label: 'ok', value: { success: true, message: 'Resumed scout-1' } }],
    errors: [{ label: 'plain', value: 'Seat not found' }],
  },
  Sleep: {
    inputs: [
      { label: '5s', value: { seconds: 5 } },
      { label: 'clamped', value: { seconds: 99999 } },
    ],
    outputs: [
      { label: 'slept', value: { message: 'Slept 5s', slept_seconds: 5, interrupted: false } },
      { label: 'interrupted', value: { message: 'Sleep interrupted after 2s', slept_seconds: 2, interrupted: true } },
      { label: 'settled-early', value: { message: 'Returned after 2s — the tracked work you were waiting on finished. Mercury tracks crewmate tasks and your own background commands for you; their completion arrives on its own, so a wait never needs to run its full duration to poll one.', slept_seconds: 2, interrupted: false } },
    ],
    errors: [{ label: 'plain', value: 'Interrupted' }],
  },
  CronCreate: {
    inputs: [
      { label: 'delay', value: { delayMinutes: 10, prompt: 'Check CI' } },
      { label: 'cron', value: { cron: '*/15 * * * *', prompt: 'A very long prompt that exceeds the sixty character header limit so it gets truncated neatly' } },
      { label: 'at', value: { at: '2026-12-10T10:00', prompt: 'Standup reminder' } },
    ],
    outputs: [
      { label: 'ok', value: { submitted: true, humanSchedule: 'in 10 minutes', recurring: false, note: 'Scheduled', id: 'c1', title: 'CI check' } },
      { label: 'scheduled', value: { submitted: true, state: 'scheduled', humanSchedule: 'every 15 minutes', recurring: true, note: 'Scheduled', id: 'c2', title: 'CI poll', nextFireLocal: '10:15' } },
      { label: 'queued', value: { submitted: true, state: 'queued', humanSchedule: 'at 10:00', recurring: false, note: 'Queued' } },
    ],
    errors: [{ label: 'plain', value: 'Invalid schedule' }],
  },
  CronDelete: {
    inputs: [{ label: 'id', value: { id: 'c1' } }],
    outputs: [{ label: 'ok', value: { id: 'c1', note: 'Deleted schedule c1' } }],
    errors: [{ label: 'plain', value: 'Schedule not found' }],
  },
  CronList: {
    inputs: [{ label: 'empty', value: {} }],
    outputs: [
      { label: 'ok', value: { schedules: [{ id: 'c1', when: 'in 10m', kind: 'fire', nextFireMs: 600000, title: 'Check CI' }], rosterKnown: true } },
      { label: 'unknown', value: { schedules: [], rosterKnown: false } },
      { label: 'empty', value: { schedules: [], rosterKnown: true } },
    ],
    errors: [{ label: 'plain', value: 'Daemon offline' }],
  },
  ScheduleWakeup: {
    inputs: [{ label: 'delay', value: { delaySeconds: 60, prompt: 'Poll build', reason: 'waiting for CI' } }],
    outputs: [{ label: 'ok', value: { delaySeconds: 60, humanSchedule: 'in 1 minute', road: 'session' } }],
    errors: [{ label: 'plain', value: 'Wakeup refused' }],
  },
  Monitor: {
    inputs: [{ label: 'watch', value: { description: 'Watch logs', command: 'tail -f app.log' } }],
    outputs: [{ label: 'ok-null-result-by-design', value: { taskId: 'm1', timeoutMs: 30000 }, allowNullResult: true }],
    errors: [{ label: 'plain', value: 'Monitor failed' }],
  },
  ContextLeft: {
    inputs: [{ label: 'empty-null-use-by-design', value: {}, allowNullUse: true }],
    outputs: [{ label: 'ok', value: { remainingTokens: 120000, windowTokens: 200000 } }],
    errors: [{ label: 'plain', value: 'Unavailable' }],
  },
  RecordConvention: {
    inputs: [{ label: 'rule', value: { rule: 'Always keep tool views under src/screen/tool-views/' } }],
    outputs: [
      { label: 'ok', value: { action: 'recorded', path: 'MERCURY.md', detail: 'Recorded convention' } },
      { label: 'updated', value: { action: 'updated', path: 'MERCURY.md', detail: 'Merged convention' } },
      { label: 'unchanged', value: { action: 'already-recorded', detail: 'Rule already recorded' } },
    ],
    errors: [{ label: 'plain', value: 'Write refused' }],
  },
  Retain: {
    inputs: [{ label: 'item', value: { items: [{ content: 'Prefer zstd bundled assets for large JSON', topic: 'project' }] } }],
    outputs: [
      { label: 'ok', value: { stored: 1, refused: 0, outcomes: [{ index: 0, status: 'stored', id: 'f1', topic: 'project' }] } },
      {
        label: 'refused-conflict',
        value: {
          stored: 0,
          refused: 1,
          shelf: { landed: true },
          outcomes: [
            {
              index: 0,
              status: 'refused',
              conflict: { entry: { id: 'seq:1', kind: 'rule', text: 'Never commit secrets' } },
            },
          ],
        },
      },
    ],
    errors: [{ label: 'plain', value: 'Memory store unavailable' }],
  },
  Recall: {
    inputs: [{ label: 'query', value: { query: 'bundled assets' } }],
    outputs: [
      { label: 'pointers', value: { kind: 'pointers', pointers: [{ id: 'f1', kind: 'fact', title: 'Prefer zstd bundled assets' }], total: 1 } },
      { label: 'record', value: { kind: 'record', id: 'f1', found: true, text: 'Prefer zstd bundled assets' } },
    ],
    errors: [{ label: 'plain', value: 'Memory store unavailable' }],
  },
  Reflect: {
    inputs: [{ label: 'query', value: { query: 'bundle architecture' } }],
    outputs: [
      { label: 'degraded', value: { mode: 'degraded', degradedReason: 'no synthesis model' } },
      { label: 'synthesis', value: { mode: 'synthesis', answer: 'Bundle splits by role', citedIds: ['seq:1', 'seq:2'] } },
    ],
    errors: [{ label: 'plain', value: 'Memory store unavailable' }],
  },
  Correct: {
    inputs: [{ label: 'supersede', value: { op: 'supersede', id: 'f1', content: 'Updated note', reason: 'newer measurement' } }],
    outputs: [
      { label: 'ok', value: { op: 'supersede', ok: true, targetSeq: 1, newSeq: 2 } },
      { label: 'draft', value: { op: 'retract', ok: true, draft: true, targetId: 'pending:1', newId: null } },
      { label: 'kept', value: { op: 'supersede', ok: false, code: 'user-kept-rule' } },
      {
        label: 'refused',
        value: {
          op: 'supersede',
          ok: false,
          code: 'conflict',
          conflict: { entry: { id: 'seq:1', kind: 'rule', text: 'Keep views pure' } },
        },
      },
      { label: 'refused-no-conflict', value: { op: 'supersede', ok: false, code: 'not-found' } },
    ],
    errors: [{ label: 'plain', value: 'Fact not found' }],
  },
  ListMcpResources: {
    inputs: [{ label: 'server', value: { server: 'demo' } }],
    outputs: [
      { label: 'list', value: [{ uri: 'file:///demo.txt', name: 'demo.txt', server: 'demo' }] },
      { label: 'empty', value: [] },
    ],
    errors: [{ label: 'plain', value: 'MCP server disconnected' }],
  },
  ReadMcpResource: {
    inputs: [{ label: 'uri', value: { server: 'demo', uri: 'file:///demo.txt' } }],
    outputs: [
      { label: 'text', value: { contents: [{ uri: 'file:///demo.txt', text: 'hello resource' }] } },
      { label: 'empty', value: { contents: [] } },
    ],
    errors: [{ label: 'plain', value: 'Resource not found' }],
  },
  ToolSearch: {
    inputs: [{ label: 'query-null-use-by-design', value: { query: 'select:Read' }, allowNullUse: true }],
    outputs: [{ label: 'ok-null-result-by-design', value: { matches: ['Read'], query: 'select:Read', total_deferred_tools: 10 }, allowNullResult: true }],
    errors: [{ label: 'plain', value: 'No matching tools' }],
  },
  Document: {
    inputs: [{ label: 'inspect-null-use-by-design', value: { op: 'inspect', source: '/workspace/demo-repo/doc.pdf' }, allowNullUse: true }],
    outputs: [{ label: 'ok-null-result-by-design', value: { op: 'inspect', pages: 3, summary: '3 pages' }, allowNullResult: true }],
    errors: [{ label: 'plain', value: 'Document unreadable' }],
  },
  PowerShell: {
    inputs: [
      { label: 'simple', value: { command: 'Get-ChildItem', description: 'List items' } },
      { label: 'no-desc', value: { command: 'Write-Output "hi"' } },
    ],
    outputs: [
      { label: 'stdout', value: { stdout: 'Name\nindex.ts\n', stderr: '', interrupted: false, isImage: false, noOutputExpected: false } },
      { label: 'empty-expected', value: { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: true } },
      { label: 'image', value: { stdout: '', stderr: '', interrupted: false, isImage: true, noOutputExpected: false } },
      { label: 'background', value: { stdout: '', stderr: '', interrupted: false, isImage: false, backgroundTaskId: 'ps-bg-1' } },
      { label: 'interrupted', value: { stdout: '', stderr: '', interrupted: true, isImage: false } },
      { label: 'return-note', value: { stdout: '', stderr: '', interrupted: false, isImage: false, returnCodeInterpretation: 'Exited cleanly' } },
    ],
    errors: [
      { label: 'exit-1', value: 'Exit code 1\nCommand failed' },
      { label: 'denied', value: 'Permission to use PowerShell has been denied.' },
    ],
    progress: [
      { label: 'live-tail', items: [{ data: { type: 'powershell_progress', output: 'line 1', fullOutput: 'line 1', elapsedTimeSeconds: 2, totalLines: 1, totalBytes: 6 } }] },
    ],
  },
  Debug: {
    inputs: [
      { label: 'launch', value: { op: 'launch', program: STD_FILE, args: ['--watch'], session: 'worker' } },
      { label: 'attach', value: { op: 'attach', pid: 4242 } },
      { label: 'breakpoints', value: { op: 'breakpoints', file: STD_FILE, lines: [10, 20] } },
      { label: 'functionBreakpoints', value: { op: 'functionBreakpoints', functions: ['main'] } },
      { label: 'dataBreakpoints', value: { op: 'dataBreakpoints', dataBreakpoints: [{ name: 'count', accessType: 'write' }] } },
      { label: 'instructionBreakpoints', value: { op: 'instructionBreakpoints', instructionBreakpoints: [{ instructionReference: '0x1000', offset: 4 }] } },
      { label: 'disassemble', value: { op: 'disassemble', memoryReference: '0x1000' } },
      { label: 'evaluate', value: { op: 'evaluate', expression: 'x + 1' } },
    ],
    outputs: [
      { label: 'ok', value: { op: 'launch', outcome: 'stopped', debuggee: 'node', result: 'Stopped at line 1' } },
      { label: 'long', value: { op: 'stack', outcome: 'stopped', result: Array.from({ length: 16 }, (_, i) => `frame #${i}`).join('\n') } },
    ],
    errors: [{ label: 'plain', value: 'Debugger failed to attach' }],
  },
  Video: {
    inputs: [{ label: 'gen', value: { prompt: 'A calm mountain lake at sunrise', duration: 4 } }],
    outputs: [
      { label: 'ok', value: { outcome: 'succeeded', result: 'Generated 4s video\nSaved to /tmp/out.mp4' } },
      { label: 'with-frame', value: { outcome: 'succeeded', result: 'Generated 4s video', framePath: '/workspace/demo-repo/videos/frame.png' } },
    ],
    errors: [{ label: 'plain', value: 'Video provider unavailable' }],
  },
  Godot: {
    inputs: [{ label: 'status', value: { op: 'status', args: { project: STD_CWD } } }],
    outputs: [{ label: 'ok', value: { result: 'Godot 4.3 connected' } }],
    errors: [{ label: 'plain', value: 'Godot bridge offline' }],
  },
  Unity: {
    inputs: [{ label: 'status', value: { op: 'status', args: { project: STD_CWD } } }],
    outputs: [{ label: 'ok', value: { result: 'Unity editor connected' } }],
    errors: [{ label: 'plain', value: 'Unity bridge offline' }],
  },
  Blender: {
    inputs: [{ label: 'status', value: { op: 'status', args: { scene: 'Main' } } }],
    outputs: [{ label: 'ok', value: { result: 'Blender 4.2 connected' } }],
    errors: [{ label: 'plain', value: 'Blender bridge offline' }],
  },
  Aseprite: {
    inputs: [
      { label: 'status', value: { op: 'status' } },
      { label: 'create', value: { op: 'create', file: 'hero.aseprite', output: 'hero.aseprite', width: 32, height: 32, colorMode: 'rgb' } },
      { label: 'export', value: { op: 'export', file: 'hero.aseprite', output: 'sheet.png', sheetType: 'packed', dataOutput: 'sheet.json', scale: 2, tag: 'walk' } },
      { label: 'run-script', value: { op: 'run-script', source: 'app.alert("a very long lua script line that is over sixty characters long for truncation check")' } },
    ],
    outputs: [
      { label: 'ok', value: { op: 'status', result: 'Aseprite ready' } },
      { label: 'long', value: { op: 'info', result: Array.from({ length: 16 }, (_, i) => `layer ${i + 1}`).join('\n') } },
    ],
    errors: [{ label: 'plain', value: 'Aseprite not installed' }],
  },
  Copyedit: {
    inputs: [{ label: 'prose', value: { text: 'This is a draft sentence.' } }],
    outputs: [{ label: 'ok', value: [{ type: 'text', text: 'This is a clear sentence.' }, { type: 'text', text: '0 changes flagged' }] }],
    errors: [{ label: 'plain', value: 'Copyedit engine unavailable' }],
  },
  Paraphrase: {
    inputs: [{ label: 'prose', value: { text: 'This is a draft sentence.' } }],
    outputs: [
      { label: 'ok', value: [{ type: 'text', text: 'Here is a revised sentence.' }] },
      { label: 'empty-array', value: [] },
      { label: 'image-and-other-blocks', value: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } }, { type: 'text', text: 'captioned' }, { type: 'tool_reference', tool_name: 'Read' }] },
    ],
    errors: [{ label: 'plain', value: 'Paraphrase is switched off' }],
  },
  ParaphraseStatus: {
    inputs: [{ label: 'offline', value: { offline: true } }],
    outputs: [{ label: 'ok', value: 'Paraphrase ready' }],
    errors: [{ label: 'plain', value: 'Status check failed' }],
  },
  JevEval: {
    inputs: [{ label: 'check', value: { goal: 'Verify boundary', evidence: [{ kind: 'text', text: '0 errors' }], questions: [{ id: 'passed', kind: 'noul', ask: 'Did all checks pass?' }] } }],
    outputs: [{ label: 'ok', value: { verdict: 'pass', summary: 'All checks pass' } }],
    errors: [{ label: 'plain', value: 'Eval unavailable' }],
  },
  AskAdvisor: {
    inputs: [{ label: 'ask', value: { question: 'Should we split this leaf?' } }],
    outputs: [{ label: 'ok', value: { answer: 'Yes, keep leaves pure.' } }],
    errors: [{ label: 'plain', value: 'Advisor unavailable' }],
  },
  Journal: {
    inputs: [{ label: 'entry', value: { entry: 'Completed Stage 0 boundary verification.' } }],
    outputs: [
      { label: 'staged', value: { staged: true, replaced: false } },
      { label: 'replaced', value: { staged: true, replaced: true } },
      { label: 'refused', value: { staged: false, reason: 'entry too long' } },
    ],
    errors: [{ label: 'plain', value: 'Journal write failed' }],
  },
  TestingPermission: {
    inputs: [{ label: 'empty-null-use-by-design', value: {}, allowNullUse: true }],
    outputs: [{ label: 'ok-null-result-by-design', value: { ok: true }, allowNullResult: true }],
    errors: [{ label: 'plain', value: 'Denied' }],
  },
  TaskCreate: {
    inputs: [{ label: 'create-null-use-by-design', value: { subject: 'Audit views', description: 'Check all tool views', activeForm: 'Auditing views' }, allowNullUse: true }],
    outputs: [{ label: 'ok-null-result-by-design', value: { task: { id: 't1', subject: 'Audit views' } }, allowNullResult: true }],
    errors: [{ label: 'plain', value: 'Task creation failed' }],
  },
  TaskGet: {
    inputs: [{ label: 'get-null-use-by-design', value: { taskId: 't1' }, allowNullUse: true }],
    outputs: [{ label: 'ok-null-result-by-design', value: { task: { id: 't1', subject: 'Audit views', description: 'Check all tool views', status: 'in_progress', blocks: [], blockedBy: [] } }, allowNullResult: true }],
    errors: [{ label: 'plain', value: 'Task not found' }],
  },
  TaskUpdate: {
    inputs: [{ label: 'complete-null-use-by-design', value: { taskId: 't1', status: 'completed' }, allowNullUse: true }],
    outputs: [{ label: 'ok-null-result-by-design', value: { success: true, taskId: 't1', updatedFields: ['status'], statusChange: { from: 'in_progress', to: 'completed' } }, allowNullResult: true }],
    errors: [{ label: 'plain', value: 'Task update failed' }],
  },
  TaskList: {
    inputs: [{ label: 'list-null-use-by-design', value: {}, allowNullUse: true }],
    outputs: [{ label: 'ok-null-result-by-design', value: { tasks: [{ id: 't1', subject: 'Audit views', status: 'in_progress', owner: 'main', blockedBy: [] }] }, allowNullResult: true }],
    errors: [{ label: 'plain', value: 'Task list unavailable' }],
  },
  StructuredOutput: {
    inputs: [
      { label: 'payload', value: { outcome: 'done' } },
      { label: 'empty', value: {} },
      { label: 'many', value: { a: 1, b: 2, c: 3, d: 4 } },
    ],
    outputs: [{ label: 'ok', value: 'Structured output recorded' }],
    errors: [{ label: 'plain', value: 'Invalid schema' }],
  },
  mcp: {
    inputs: [
      { label: 'args', value: { query: 'mercury', limit: 5 } },
      { label: 'empty', value: {} },
    ],
    outputs: [
      { label: 'plain', value: 'match 1\nmatch 2' },
      { label: 'empty', value: '' },
      { label: 'craft-attached', value: JSON.stringify({ app: 'FilmCraft', version: '1.2', state: 'installed', destination: '/Applications', bytes: 1024, attached: { project: 'Demo', headless: false } }) },
      { label: 'slack-link', value: JSON.stringify({ message_link: 'https://demo.slack.com/archives/C12345/p1700000000' }) },
      { label: 'large-warning', value: 'x'.repeat(45_000) },
    ],
    errors: [
      { label: 'plain', value: 'MCP server error' },
      { label: 'denied', value: 'Permission to use mcp has been denied.' },
    ],
    progress: [
      { label: 'bar', items: [{ data: { type: 'mcp_progress', progress: 3, total: 10, progressMessage: 'Indexing…' } }] },
      { label: 'count-only', items: [{ data: { type: 'mcp_progress', progress: 7 } }] },
      { label: 'message-no-total', items: [{ data: { type: 'mcp_progress', progress: 4, progressMessage: 'Fetching rows…' } }] },
    ],
  },
}
