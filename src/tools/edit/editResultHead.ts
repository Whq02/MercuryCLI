import { plural } from '../../platform/text/strings.js'
import type { EditedLines } from './editResult.js'

export const EDIT_RESULT_CLOSE = 'Checking this edit needs no Read; Read only lines this result does not show.'

function sizeWords(lineCount: number, endsWithNewline: boolean): string {
  if (lineCount === 0) return 'the file is now empty'
  return `the file has ${lineCount} ${plural(lineCount, 'line')}${endsWithNewline ? '' : ' and does not end with a newline'}`
}

export function editResultHead(path: string, modifiedClause: string, edited: EditedLines): string {
  const where = edited.where === '' ? '' : `; ${edited.where}`
  return `The file ${path} has been updated successfully${modifiedClause}: ${edited.what}${where} (${sizeWords(edited.lineCount, edited.endsWithNewline)}).`
}
