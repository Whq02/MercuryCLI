import { z } from 'zod/v4'
import type { ToolEffectOutcome } from '../kit/tool.js'
import { listedCheck, listedTool } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { semanticNumber } from '../kit/semanticNumber.js'
import type { TestRunRecord } from '../../integrations/ide/pythonTests.js'
import type { RunComparison } from '../../integrations/ide/runComparison.js'
import { TEST_TOOL_META } from '../kit/meta/test.js'

const OPS = ['discover', 'run', 'rerunFailed', 'debug', 'report', 'reproduce', 'compare'] as const

const inputSchema = lazySchema(() => {
  const behaviour = z.union(
    [
      z.strictObject({ returns: z.unknown().describe('JSON result') }),
      z.strictObject({ throws: z.string().describe('error text: type name or part of the message') }),
    ],
    { error: 'pass exactly one of returns (the JSON result) or throws (the error text)' },
  )
  return z.strictObject({
    op: z.enum(OPS),
    framework: z
      .enum(['pytest', 'unittest', 'node-test', 'vitest', 'jest', 'cargo', 'go'])
      .optional()
      .describe('Default: pytest if importable, else unittest in Python; else manifest runner (package.json → node-test/vitest/jest · Cargo.toml → cargo · go.mod → go)'),
    path: z
      .string()
      .optional()
      .describe('run: test file/dir; reproduce: new test file (default follows the runner); outside session project selects its nearest manifest/Python root across all ops'),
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
    runId: z.string().optional().describe('report, compare: run id (default latest)'),
    baseline: z.string().optional().describe('compare: earlier run id (default: newest earlier run of the same tests on another tree)'),
    example: z
      .strictObject({
        module: z.string().describe('source file exercised (.py, .js/.mjs/.cjs/.ts/.mts/.cts, .go or .rs)'),
        call: z.string().describe('exported name; dotted for a member (Cart.total); "default" for the default export'),
        construct: z.array(z.unknown()).optional().describe('Python or JS/TS constructor arguments: the first name is a class and the call is made on its instance'),
        args: z.array(z.unknown()).optional(),
        expected: behaviour.describe('the right behaviour: returns or throws'),
        observed: behaviour.optional().describe('the reported wrong behaviour: returns or throws'),
      })
      .optional()
      .describe('reproduce: one behavioural example as JSON data'),
    name: z.string().optional().describe('reproduce: test name (default "<call> regression")'),
  })
})

type SchemaType = ReturnType<typeof inputSchema>
export type Input = z.infer<SchemaType>
export type RunInput = Input & { op: Exclude<Input['op'], 'reproduce' | 'compare'> }
export type Output = {
  op: Input['op']
  result: string
  outcome: ToolEffectOutcome
  record?: TestRunRecord
  written?: string
  comparison?: RunComparison
}

export const TestTool = listedTool({
  name: 'Test',
  searchHint: 'run, discover, rerun, debug or compare the project\'s tests; write a regression test from an example',
  searchKeywords: ['reproducer'],
  maxResultSizeChars: 60_000,
  async description() {
    return 'Run project tests as structured transactions: discover, run, rerun failures, debug one test, write a reproducer from an example, compare two runs'
  },
  async prompt() {
    return `Runs project tests from framework records, returning argv, counts, failures (name, file, line), diagnostics and a record at mercury://test/run/<id> (mercury://test/latest and mercury://test/failures track the newest; overflow output becomes an artifact ref). discover lists node ids or manifest runner profiles; rerunFailed reruns the latest failures; debug stops on one test's first line and leaves the debugger session open; report reads a record. reproduce writes one new test file from a JSON example of a call and its expected result or error, through the Write tool's own approval, for node --test, Vitest, Jest, Python (unittest or pytest), Go or Rust (cargo test), and runs nothing; the test's failure text says whether it saw the example's observed behaviour. compare reads two recorded runs of the same tests (the earlier one recorded before the change) and reports each test's transition; it runs nothing, records no check, and names what the pair does not show: the same tree in both runs, an unidentified tree, a test file that changed or was not pinned (a run pins the file its path or node names), a run that carries a verdictNote. Exit-code/record disagreements appear in verdictNote; matching zero tests returns zero counts (neither pass nor failure).`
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
