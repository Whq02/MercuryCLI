import { z } from 'zod/v4'
import type { ToolEffectOutcome } from '../kit/tool.js'
import { listedCheck, listedTool } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { semanticNumber } from '../kit/semanticNumber.js'
import type { TestRunRecord } from '../../integrations/ide/pythonTests.js'
import { TEST_TOOL_META } from '../kit/meta/test.js'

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
  checkPermissions: listedCheck('Test', 'checkPermissions'),
  validateInput: listedCheck('Test', 'validateInput'),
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
