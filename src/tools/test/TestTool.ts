import { existsSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { z } from 'zod/v4'
import type { ToolEffectOutcome } from '../kit/tool.js'
import { listedTool } from '../kit/listedTool.js'
import { getCwd } from '../../platform/files/cwd.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { expandPath } from '../../platform/files/path.js'
import { semanticNumber } from '../kit/semanticNumber.js'
import type { TestRunRecord } from '../../integrations/ide/pythonTests.js'
import { discoverRunnerProfiles, findRunnerRoot, resolveTestLane } from '../../integrations/ide/projectRunners.js'
import { findPythonProjectRoot } from '../../integrations/ide/pythonProject.js'
import { TEST_TOOL_META } from '../kit/meta/test.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { isDirectory } from '../../platform/files/syncFileRead.js'

const OPS = ['discover', 'run', 'rerunFailed', 'debug', 'report'] as const

const inputSchema = lazySchema(() =>
  z.strictObject({
    op: z.enum(OPS),
    framework: z
      .enum(['pytest', 'unittest', 'node-test', 'vitest', 'jest', 'cargo', 'go'])
      .optional()
      .describe('Default: pytest if importable, else unittest in Python; else manifest runner (package.json → node-test/vitest/jest · Cargo.toml → cargo · go.mod → go)'),
    path: z
      .string()
      .optional()
      .describe('run: test file/dir; outside session project selects its nearest manifest/Python root across all ops'),
    node: z
      .string()
      .optional()
      .describe('Test id (run optional, debug required) — pytest: file::test · unittest: mod.Class.test · node-test/vitest/jest: file::name or bare case name · go: TestName, TestName/sub or dir::TestName · cargo: mod::path::test'),
    changed: z
      .boolean()
      .optional()
      .describe('run: tests for changed working-tree files (vitest related · jest --findRelatedTests · changed test files for node-test/pytest · changed packages for go; unsupported on cargo)'),
    profile: z
      .string()
      .optional()
      .describe('run: rp-… id from discover'),
    session: z
      .string()
      .optional()
      .describe('debug: session name left open (default "test")'),
    file: z.string().optional().describe('debug: breakpoint source file'),
    lines: z
      .array(semanticNumber(z.number().int().positive()))
      .optional()
      .describe('debug: breakpoint lines in file'),
    runId: z.string().optional().describe('report: run id (default latest)'),
  }),
)

type SchemaType = ReturnType<typeof inputSchema>
export type Input = z.infer<SchemaType>
export type Output = {
  op: Input['op']
  result: string
  outcome: ToolEffectOutcome
  record?: TestRunRecord
}

export type Anchor = { from: string; root: string; selection: string | undefined; outside: boolean }

function isUnder(target: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function projectRootOf(dir: string): string {
  return findRunnerRoot(dir) ?? findPythonProjectRoot(dir).root
}

export function anchorOf(input: Pick<Input, 'path'>): Anchor {
  const here = resolve(getCwd())
  if (input.path === undefined) return { from: here, root: projectRootOf(here), selection: undefined, outside: false }
  const target = expandPath(input.path)
  const sessionRoot = projectRootOf(here)
  if (isUnder(target, here) || isUnder(target, sessionRoot)) return { from: here, root: sessionRoot, selection: target, outside: false }
  const dir = isDirectory(target) ? target : dirname(target)
  const root = projectRootOf(dir)
  return { from: dir, root, selection: resolve(target) === resolve(root) ? undefined : target, outside: true }
}

function isPathShapedNode(node: string, cwd: string = getCwd()): boolean {
  if (node.includes('::')) return false
  if (/^(?:[A-Za-z]:)?[\\/]/.test(node) || /^\.\.?[\\/]/.test(node) || /\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|cs)$/.test(node)) return true
  return /[\\/]/.test(node) && existsSync(resolve(cwd, node))
}

export const TestTool = listedTool({
  name: 'Test',
  searchHint: 'run, discover, rerun or debug the project\'s tests with recorded, structured results',
  maxResultSizeChars: 60_000,
  async description() {
    return 'Run project tests as structured transactions: discover, run, rerun failures, debug one test'
  },
  async prompt() {
    return `Runs project tests from framework records, returning argv, counts, failures (name, file, line), diagnostics and a record at mercury://test/run/<id> (mercury://test/latest and mercury://test/failures track the newest; overflow output becomes an artifact ref). discover lists node ids or manifest runner profiles; rerunFailed reruns the latest failures; debug stops on one test's first line and leaves the debugger session open; report reads a record. Exit-code/record disagreements appear in verdictNote; matching zero tests returns zero counts (neither pass nor failure).`
  },
  userFacingName: TEST_TOOL_META.userFacingName,
  shouldDefer: true,
  straightQuoteInputs: ['path', 'file'],
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly: TEST_TOOL_META.isReadOnly,
  async checkPermissions(input: Input) {
    if (input.op === 'report') {
      return { behavior: 'allow' as const, updatedInput: input }
    }
    let resolved = ''
    if (input.op === 'run') {
      try {
        const anchor = anchorOf(input)
        const { profiles } = discoverRunnerProfiles(anchor.from)
        const lane = input.profile ? undefined : resolveTestLane(anchor.from, input.framework)
        const profile = input.profile ? profiles.find(p => p.id === input.profile) : lane?.lane === 'runner' ? lane.profile : undefined
        const where = anchor.outside ? ` (in ${profile ? resolve(profile.root) : anchor.root})` : ''
        if (lane !== undefined && lane.lane !== 'runner' && lane.lane !== 'python') {
          resolved = ` (no single test runner at ${anchor.outside ? anchor.root : 'this root'} — the call names the options and runs nothing)`
        } else if (profile) {
          if (input.changed) {
            resolved = ` — will run: ${profile.command.join(' ')} + changed-file focus (targets resolve against the tree at execution)${where}`
          } else {
            const extra = input.node
              ? profile.selection === 'node-pattern'
                ? ` --test-name-pattern ${input.node}`
                : ` ${input.node}`
              : anchor.selection !== undefined
                ? ` ${input.path}`
                : ''
            resolved = ` — will run: ${profile.command.join(' ')}${extra}${where}`
          }
        } else if (!input.profile) {
          resolved = ` (python lane: the shared project interpreter${where})`
        }
      } catch (error) {
        passedOver(error)
      }
    }
    const message = `Test ${input.op}${input.node ? `: ${input.node}` : input.path ? `: ${input.path}` : input.changed ? ': changed files' : ''}${resolved || ' (runs project test code)'}`
    return { behavior: 'passthrough' as const, message, decisionReason: { type: 'other' as const, reason: message } }
  },
  async validateInput(input: Input) {
    if (input.op === 'debug' && !input.node) {
      return { result: false as const, message: 'debug requires node (the test id)', errorCode: 1 }
    }
    if (input.op === 'run' && input.node !== undefined && isPathShapedNode(input.node)) {
      return { result: false as const, message: `node is a test id from discover (file::name, or a bare test name), not a path — '${input.node}' names a file or folder: drop node to run the whole profile, or pass it as path`, errorCode: 1 }
    }
    return { result: true as const }
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseId: string) {
    return {
      tool_use_id: toolUseId,
      type: 'tool_result' as const,
      content: output.result,
    }
  },
  extractSearchText({ result }) {
    return result
  },
})
