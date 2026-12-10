import type { ToolCall, ToolEffect } from '../kit/tool.js'
import type { NotebookCell, NotebookCellType, NotebookContent } from '../kit/notebookShapes.js'
import { getFileModificationTime, writeTextContent } from '../../platform/files/file.js'
import { fileHistoryEnabled, fileHistoryTrackEdit } from '../engines/change-transaction/fileHistory.js'
import { readFileSyncWithMetadata } from '../../platform/files/syncFileRead.js'
import { parseCellId } from '../kit/notebook.js'
import { notebookTextAfterEdit, sourceInCellShape } from './notebookText.js'
import {
  cellRefusal,
  DEFAULT_LANGUAGE,
  readNotebookContent,
  resolveNotebookPath,
  type EditMode,
  type Input,
  type Output,
} from './NotebookEditTool.js'

function supportsCellIds(notebook: NotebookContent): boolean {
  const major = notebook.nbformat ?? 0
  const minor = notebook.nbformat_minor ?? 0
  return major > 4 || (major === 4 && minor >= 5)
}

function notebookLanguage(notebook: NotebookContent): string {
  return notebook.metadata?.language_info?.name ?? DEFAULT_LANGUAGE
}

function effectFor(
  outcome: 'succeeded' | 'failed',
  startedAt: number,
  changedPaths: string[],
  evidence: string,
): ToolEffect {
  return {
    outcome,
    operation: 'notebook.edit',
    changedPaths,
    evidence,
    startedAt,
    completedAt: Date.now(),
  }
}

function failedCall(
  input: Input,
  resolvedPath: string,
  startedAt: number,
  error: string,
  evidence: string = error,
): { data: Output; effect: ToolEffect } {
  return {
    data: {
      new_source: input.new_source,
      cell_id: input.cell_id,
      cell_type: input.cell_type ?? 'code',
      language: DEFAULT_LANGUAGE,
      edit_mode: 'replace',
      error,
      notebook_path: resolvedPath,
      original_file: '',
      updated_file: '',
    },
    effect: effectFor('failed', startedAt, [], evidence),
  }
}

export const notebookEditCall: ToolCall<Input, Output> = async (input, context, _canUseTool, parentMessage) => {
  const startedAt = Date.now()
  const resolvedPath = resolveNotebookPath(input.notebook_path)
  if (fileHistoryEnabled()) {
    await fileHistoryTrackEdit(
      context.updateFileHistoryState,
      resolvedPath,
      parentMessage.uuid,
    )
  }

  try {
    const { content, encoding, lineEndings } = readFileSyncWithMetadata(resolvedPath)
    const notebook = readNotebookContent(content, true)
    if (notebook === null) {
      return failedCall(
        input,
        resolvedPath,
        startedAt,
        'Notebook is not valid JSON.',
        'notebook is not valid JSON',
      )
    }
    if (!Array.isArray(notebook.cells)) {
      notebook.cells = []
    }

    const editMode: EditMode = input.edit_mode ?? 'replace'
    const refusal = cellRefusal(notebook.cells, input.cell_id, editMode)
    if (refusal !== null) {
      return failedCall(input, resolvedPath, startedAt, refusal.message)
    }

    const language = notebookLanguage(notebook)

    let cellIndex: number
    if (!input.cell_id) {
      cellIndex = 0
    } else {
      const byId = notebook.cells.findIndex(cell => cell.id === input.cell_id)
      if (byId !== -1) {
        cellIndex = byId
      } else {
        const parsedIndex = parseCellId(input.cell_id)
        cellIndex = parsedIndex ?? 0
      }
      if (editMode === 'insert') {
        cellIndex += 1
      }
    }

    let effectiveMode: EditMode = editMode
    if (effectiveMode === 'replace' && cellIndex === notebook.cells.length) {
      effectiveMode = 'insert'
    }

    const hasCellIds = supportsCellIds(notebook)
    let resultCellId: string | undefined
    if (hasCellIds) {
      resultCellId =
        effectiveMode === 'insert'
          ? Math.random().toString(36).substring(2, 15)
          : input.cell_id || undefined
    }

    if (effectiveMode === 'delete') {
      notebook.cells.splice(cellIndex, 1)
    } else if (effectiveMode === 'insert') {
      const neighborShape =
        cellIndex > 0
          ? notebook.cells[cellIndex - 1]?.source
          : notebook.cells[0]?.source
      const cellType: NotebookCellType = input.cell_type ?? 'code'
      const newCell: NotebookCell = {
        cell_type: cellType,
        ...(hasCellIds && resultCellId !== undefined ? { id: resultCellId } : {}),
        source: sourceInCellShape(input.new_source, neighborShape),
        metadata: {},
        ...(cellType === 'code' ? { execution_count: null, outputs: [] } : {}),
      }
      notebook.cells.splice(cellIndex, 0, newCell)
    } else {
      const target = notebook.cells[cellIndex]!
      target.source = sourceInCellShape(input.new_source, target.source)
      if (input.cell_type !== undefined) {
        target.cell_type = input.cell_type
      }
      if (target.cell_type === 'code') {
        target.execution_count = null
        target.outputs = []
      } else if (target.cell_type === 'markdown') {
        delete target.execution_count
        delete target.outputs
      }
    }

    const updatedFile = notebookTextAfterEdit(content, notebook, {
      mode: effectiveMode,
      index: cellIndex,
    })
    writeTextContent(resolvedPath, updatedFile, encoding, lineEndings)
    context.readFileState.set(resolvedPath, {
      content: updatedFile,
      timestamp: getFileModificationTime(resolvedPath),
      offset: undefined,
      limit: undefined,
    })

    return {
      data: {
        new_source: input.new_source,
        cell_id: resultCellId,
        cell_type: input.cell_type ?? 'code',
        language,
        edit_mode: effectiveMode,
        error: '',
        notebook_path: resolvedPath,
        original_file: content,
        updated_file: updatedFile,
      },
      effect: effectFor(
        'succeeded',
        startedAt,
        [resolvedPath],
        `${effectiveMode} cell in ${input.notebook_path}`,
      ),
    }
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Unknown error occurred while editing notebook'
    return failedCall(input, resolvedPath, startedAt, message)
  }
}
