import type { Message } from '../message-shapes/message.js'
import { isFoldBoundaryMessage } from '../message-shapes/systemMessages.js'
import type { PermissionMode } from '../../permissions/rules/permissions.js'
import { codeModeOfSession } from '../../sessions/transcripts/writer.js'

export const CODE_MODE_WORDS = [
  '# Code mode',
  '',
  'This session is in code mode. The aim is fewer round trips: every round trip sends the whole conversation again, so one Eval cell should do the work of many tool calls and hand back only what it found.',
  '',
  '- A cell is a stretch of work, not a step. Before you write one, decide everything you want to know or change next and put all of it in the cell: every search you can already name, the files those searches point to, the lines around each hit, the check that follows an edit. Code carries one result into the next call; you read only the end.',
  '- In a `js` cell every session tool is a function that takes the input you would send it directly: `await tool.Grep({...})`, `await tool.Edit({...})`, `await tool.Bash({command})`. `await read_file(path)` returns a file\'s whole text. Calls that do not depend on each other run side by side: `await parallel([() => tool.Grep(a), () => tool.Grep(b)])`.',
  '- Read and scan files inside the cell, as many as the job needs, in a loop, and keep them in variables: your next cell still has them. Never one Read for each file.',
  '- Print findings, not dumps: the lines that matter with their file and line number and a little around them, a count, a verdict. Never print a whole file or a whole tool result, and never the same text twice.',
  '- The same change in many places is one cell: find the places, make every edit with `tool.Edit` in a loop, run the check, and print what changed, what did not, and the check\'s last lines.',
  '- Count the operations, not the shell commands. For several searches, reads or edits, use one Eval cell instead of chaining them in Bash. For a single operation use its tool directly; a cell that only prints one call\'s result costs more.',
  '- When a cell fails part-way, the edits it finished stay. Read what it printed and go on from there.',
  '',
].join('\n')

export function withCodeModeWords(briefAdd: string | undefined): string | undefined {
  if (!codeModeOfSession()) return briefAdd
  return briefAdd ? `${CODE_MODE_WORDS}\n\n${briefAdd}` : CODE_MODE_WORDS
}

export function codeModeInPrompt(prompt: readonly string[]): boolean {
  return prompt.some(section => section === CODE_MODE_WORDS || section.startsWith(`${CODE_MODE_WORDS}\n\n`))
}

export function codeModeRunsIn(mode: PermissionMode): boolean {
  return mode === 'flow' || mode === 'sovereign'
}

export function sessionHasAskedItsModel(messages: readonly Message[]): boolean {
  return messages.some(message => (message.type === 'assistant' && message.isApiErrorMessage !== true) || isFoldBoundaryMessage(message))
}
