export const LSP_TOOL_NAMES = ['LspRead', 'LspRename', 'LspMoveSymbol', 'LspMoveFile', 'LspCodeAction', 'LspFormat', 'LspRequest'] as const

export type LspToolName = typeof LSP_TOOL_NAMES[number]

export const LSP_SEARCH_HINTS: Record<LspToolName, string> = {
  LspRead: 'language server questions: definition, references, hover, symbols, callers, type, diagnostics, project check, package impact, related tests',
  LspRename: 'rename a symbol in every file through the language server: preview the edits, then apply them',
  LspMoveSymbol: 'move a declaration between files with its uses',
  LspMoveFile: 'move or rename a file or directory and update its imports through the language server',
  LspCodeAction: 'extract, inline, change parameters, or list and apply code actions',
  LspFormat: 'format a file or a range of its lines, or organize its imports, through the language server',
  LspRequest: 'send one raw language-server protocol request and read the raw answer',
}

export const LSP_DESCRIPTIONS: Record<LspToolName, string> = {
  LspRead: `Reads definitions, references, types, callers, symbols, diagnostics and server status. Impact groups uses, dependent packages and suggested tests. Only check runs compilers, under Bash permissions.`,
  LspRename: `Renames a symbol and its references across the language server workspace. Preview returns edits and a plan. apply: true with the plan or current read coverage writes atomically and reports diagnostics.`,
  LspMoveSymbol: `Moves a declaration with its uses: TS/JS, Python (Rope), Rust to an existing or new child module in its crate, Go to another file in the package, or across packages with gopls v0.25+, C++ bodies between source and header. Preview returns edits and a plan. apply: true with the plan or current read coverage writes atomically and reports diagnostics.`,
  LspMoveFile: `Moves or renames a file or a directory and updates every import of it that a language server knows about; a file type no server covers moves without import updates, and the preview says so. Without apply it returns the import edits and, when there are any, a plan token, and moves nothing; with apply: true and that plan it writes the edits and moves the path.`,
  LspCodeAction: `Name a refactor at a range (extract with newName, inline or change parameters where supported in Rust, Go, C++ or Python), or list actions and select by id. Server commands run in a read-only sandbox. Preview returns edits and a plan. apply: true with the plan or current read coverage writes atomically and reports diagnostics.`,
  LspFormat: `Formats a file, or only a range of its lines, with the language server that owns formatting for its type — ruff for Python when it is installed — or sorts and prunes its imports. Without apply it returns the edits (file, line:character range, old → new text, up to 40 per file with the rest counted) and a plan token and writes nothing; with apply: true and that plan it writes exactly those edits.`,
  LspRequest: `Sends one raw request to the language server for a file — any method, with params as JSON text — and returns its raw answer; nothing it returns is applied.`,
}
