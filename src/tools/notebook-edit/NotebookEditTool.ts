import { extname, isAbsolute, resolve } from 'node:path'
import { z } from 'zod/v4'

import type { ToolUseContext, ValidationResult } from '../kit/tool.js'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import type { NotebookCell, NotebookContent } from '../kit/notebookShapes.js'
import { getCwd } from '../../platform/files/cwd.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { getCheckedFileModificationTime } from '../../platform/files/file.js'
import { readFileSyncWithMetadata } from '../../platform/files/syncFileRead.js'
import { safeParseJSON } from '../../platform/storage/json.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { parseCellId } from '../kit/notebook.js'
import { controlCharacterPathRefusal } from '../../platform/files/path.js'
import { checkWritePermissionForTool } from '../../permissions/rules/filesystem.js'
import { EDIT_TOOL_NAME } from '../kit/names/edit.js'
import { NOTEBOOK_EDIT_TOOL_META } from '../kit/meta/notebookEdit.js'
import { NOTEBOOK_EDIT_TOOL_NAME } from '../kit/names/notebookEdit.js'
import { DESCRIPTION, PROMPT } from './prompt.js'


const EDIT_MODES = ['replace', 'insert', 'delete'] as const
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

export const DEFAULT_LANGUAGE = 'python'

export function resolveNotebookPath(notebookPath: string): string {
  return isAbsolute(notebookPath) ? notebookPath : resolve(getCwd(), notebookPath)
}

function isUncShaped(resolvedPath: string): boolean {
  return resolvedPath.startsWith('\\\\') || resolvedPath.startsWith('//')
}

function refuse(message: string, errorCode: number): ValidationResult {
  return { result: false, message, errorCode }
}

export function cellRefusal(cells: NotebookCell[], cellId: string | undefined, editMode: EditMode | undefined): { message: string; errorCode: number } | null {
  if (!cellId) return editMode === 'insert' ? null : { message: 'cell_id is required for edit_mode=replace and edit_mode=delete.', errorCode: 7 }
  if (cells.some(cell => cell.id === cellId)) return null
  const index = parseCellId(cellId)
  if (index === undefined) return { message: `Cell with ID "${cellId}" not found in notebook.`, errorCode: 8 }
  return index < 0 || index >= cells.length ? { message: `Cell index ${index} is out of range for this notebook.`, errorCode: 7 } : null
}

function isNotebookContent(value: unknown): value is NotebookContent {
  return typeof value === 'object' && value !== null
}

export function readNotebookContent(content: string, mutable = false): NotebookContent | null {
  const parsed = safeParseJSON(content, false)
  if (!isNotebookContent(parsed)) return null
  return mutable ? structuredClone(parsed) : parsed
}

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
  async checkPermissions(input: Input, context: ToolUseContext) {
    return checkWritePermissionForTool(
      { name: NOTEBOOK_EDIT_TOOL_NAME, getPath: () => input.notebook_path },
      input,
      context.getAppState().toolPermissionContext,
    )
  },
  async validateInput(input: Input, context: ToolUseContext): Promise<ValidationResult> {
    const control = controlCharacterPathRefusal(input.notebook_path)
    if (control !== null) return refuse(control, 1)

    const resolvedPath = resolveNotebookPath(input.notebook_path)
    if (isUncShaped(resolvedPath)) return { result: true }

    if (extname(resolvedPath) !== '.ipynb') {
      return refuse(
        `File must be a Jupyter notebook (.ipynb file). For other file types, use the ${EDIT_TOOL_NAME} tool.`,
        2,
      )
    }

    if (input.edit_mode !== undefined && !EDIT_MODES.includes(input.edit_mode)) {
      return refuse('Edit mode must be replace, insert, or delete.', 4)
    }

    if (input.edit_mode === 'insert' && !input.cell_type) {
      return refuse('Cell type is required when using edit_mode=insert.', 5)
    }

    const readState = context.readFileState.get(resolvedPath)
    if (!readState) {
      return refuse('File has not been read yet. Read it first before editing it.', 9)
    }
    const currentMtime = getCheckedFileModificationTime(resolvedPath)
    if (currentMtime > readState.timestamp) {
      return refuse(
        'The notebook has been modified since it was last read, either by the user or by a linter or formatter. Read it again before attempting to edit it.',
        10,
      )
    }

    let content: string
    try {
      content = readFileSyncWithMetadata(resolvedPath).content
    } catch (error) {
      if (isENOENT(error)) return refuse('Notebook does not exist.', 1)
      throw error
    }

    const notebook = readNotebookContent(content)
    if (notebook === null) {
      return refuse('Notebook is not valid JSON.', 6)
    }
    const cells = Array.isArray(notebook.cells) ? notebook.cells : []
    const refusal = cellRefusal(cells, input.cell_id, input.edit_mode)
    if (refusal !== null) return refuse(refusal.message, refusal.errorCode)

    return { result: true }
  },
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
