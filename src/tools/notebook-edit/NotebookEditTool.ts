import { z } from 'zod/v4'

import { listedCheck, listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { NOTEBOOK_EDIT_TOOL_META } from '../kit/meta/notebookEdit.js'
import { NOTEBOOK_EDIT_TOOL_NAME } from '../kit/names/notebookEdit.js'
import { DESCRIPTION, PROMPT } from './prompt.js'


export const EDIT_MODES = ['replace', 'insert', 'delete'] as const
export type EditMode = (typeof EDIT_MODES)[number]

const inputSchema = lazySchema(() =>
  z.strictObject({
    notebook_path: z
      .string()
      .describe('.ipynb path (relative paths resolve against working directory)'),
    cell_id: z
      .string()
      .optional()
      .describe(
        'Target cell id; insert places after this cell (omit to insert at start)',
      ),
    new_source: z.string().describe('New cell source'),
    cell_type: z
      .enum(['code', 'markdown'])
      .optional()
      .describe(
        'Required for insert; omitted keeps existing cell type',
      ),
    edit_mode: z
      .enum(EDIT_MODES)
      .optional()
      .describe('Default replace'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>
export type Input = z.infer<InputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    new_source: z.string().describe('The source written into the cell'),
    cell_id: z.string().optional().describe('The id of the edited or inserted cell'),
    cell_type: z.enum(['code', 'markdown']).describe('The cell type reported for the edit'),
    language: z.string().describe("The notebook's language"),
    edit_mode: z.string().describe('The edit mode actually applied'),
    error: z.string().optional().describe('The error message when the edit failed'),
    notebook_path: z.string().describe('The resolved notebook path'),
    original_file: z.string().describe('The notebook content before the edit'),
    updated_file: z.string().describe('The notebook content after the edit'),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

export const NotebookEditTool = listedTool({
  name: NOTEBOOK_EDIT_TOOL_NAME,
  isReadOnly: NOTEBOOK_EDIT_TOOL_META.isReadOnly,
  userFacingName: NOTEBOOK_EDIT_TOOL_META.userFacingName,
  searchHint: 'edit Jupyter notebook .ipynb cells',
  shouldDefer: true,
  maxResultSizeChars: 100_000,
  straightQuoteInputs: ['notebook_path'],
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return PROMPT
  },
  getToolUseSummary: NOTEBOOK_EDIT_TOOL_META.getToolUseSummary,
  getPath(input?: Partial<Input>) {
    return input?.notebook_path
  },
  getActivityDescription: NOTEBOOK_EDIT_TOOL_META.getActivityDescription,
  checkPermissions: listedCheck(NOTEBOOK_EDIT_TOOL_NAME, 'checkPermissions'),
  validateInput: listedCheck(NOTEBOOK_EDIT_TOOL_NAME, 'validateInput'),
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    if (output.error) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result' as const,
        content: output.error,
        is_error: true,
      }
    }
    let content: string
    switch (output.edit_mode) {
      case 'replace':
        content = `Updated cell ${output.cell_id} with ${output.new_source}`
        break
      case 'insert':
        content = `Inserted cell ${output.cell_id} with ${output.new_source}`
        break
      case 'delete':
        content = `Deleted cell ${output.cell_id}`
        break
      default:
        content = 'Unknown edit mode'
    }
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content,
    }
  },
} satisfies ListedToolDef<InputSchema, Output>)
