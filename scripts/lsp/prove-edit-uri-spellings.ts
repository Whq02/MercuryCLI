#!/usr/bin/env bun
import { noteProofSkip } from '../lib/captureDriver.ts'
import { normalizeWorkspaceEdit, type WorkspaceEditLike } from '../../src/integrations/lsp/workspaceEditApply.ts'

const PROOF = 'prove-edit-uri-spellings'
const HINT = 'normalizeWorkspaceEdit in src/integrations/lsp/workspaceEditApply.ts gives a file URI that names a Windows drive one spelling through documentPath in src/platform/host-os/paths.ts and pathToFileURL, refuses one it cannot read, and passes every other URI through as the server sent it'
let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail: string): void => {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} | ${HINT}`}`)
}
const at = (line: number) => ({ start: { line, character: 0 }, end: { line, character: 1 } })
const edit = (line: number) => ({ range: at(line), newText: `edit ${line}` })
const outcome = (workspaceEdit: WorkspaceEditLike): string[] => {
  try {
    const normalized = normalizeWorkspaceEdit(workspaceEdit, { allowCreate: true })
    return normalized.ok ? normalized.files.map(file => `${file.uri} ${file.edits.length}${file.create ? ' create' : ''}`) : [`refused: ${normalized.reason}`]
  } catch (error) {
    return [`threw: ${error instanceof Error ? error.message : String(error)}`]
  }
}
const urisOf = (changes: Record<string, number[]>, create?: string): string[] =>
  outcome({ changes: Object.fromEntries(Object.entries(changes).map(([uri, lines]) => [uri, lines.map(edit)])), ...(create ? { documentChanges: [{ kind: 'create', uri: create }] } : {}) })

for (const uri of ['file:///home/user/My%20Proj%C3%A9t%20%5Blsp%5D%20%28one%29/lib.rs', 'file:///home/user/My%20Proj%C3%A9t%20[lsp]%20(one)/lib.rs', 'file://server/share/My%20Dir/a.ts', 'untitled:Untitled-1']) {
  const kept = urisOf({ [uri]: [1] })
  check(`${uri} passes through byte for byte`, kept.length === 1 && kept[0] === `${uri} 1`, kept.join(' , '))
}

const spelled = urisOf({ 'file:///c:/project/lib.rs': [1], 'file:///c%3A/project/lib.rs': [2], 'file://localhost/c:/project/lib.rs': [3], 'file:/c:/project/lib.rs': [4] })
check('file:///c:/, file:///c%3A/, file://localhost/c:/ and file:/c:/ name one document', spelled.length === 1 && spelled[0]!.endsWith('/project/lib.rs 4'), spelled.join(' , '))
const drives = urisOf({ 'file:///c:/project/lib.rs': [1], 'file:///d:/project/lib.rs': [2] })
check('c: and d: stay two files', drives.length === 2 && drives.some(line => /^file:\/\/\/[cC]:\/project\/lib\.rs 1$/.test(line)) && drives.some(line => /^file:\/\/\/[dD]:\/project\/lib\.rs 1$/.test(line)), drives.join(' , '))
const escaped = urisOf({ 'file:///c:/project/a%2520b.rs': [1], 'file:///c:/project/a%20b.rs': [2] })
check('a file named a%20b.rs (a%2520b in its URI) stays apart from one named "a b.rs", each keeping its spelling', escaped.length === 2 && escaped.some(line => line.endsWith('/project/a%2520b.rs 1')) && escaped.some(line => line.endsWith('/project/a%20b.rs 1')), escaped.join(' , '))
for (const [label, workspaceEdit] of [
  ['an edit under a URI with %ZZ', { changes: { 'file:///c:/project/a%ZZ.rs': [edit(1)] } }],
  ['a document edit under a URI with a truncated UTF-8 escape %E0%A4', { documentChanges: [{ textDocument: { uri: 'file:///c:/project/%E0%A4.rs', version: 1 }, edits: [edit(1)] }] }],
  ['a created file under a URI with %ZZ', { documentChanges: [{ kind: 'create', uri: 'file:///c:/project/new%ZZ.rs' }] }],
] as Array<[string, WorkspaceEditLike]>) {
  const refused = outcome(workspaceEdit)
  check(`${label} is refused as malformed, never thrown`, refused.length === 1 && refused[0]!.startsWith('refused: malformed file URI'), refused.join(' , '))
}

if (process.platform !== 'win32') {
  noteProofSkip(PROOF, 'a drive letter folds to upper case only on Windows')
} else {
  const own = 'file:///C:/My%20Proj%C3%A9t%20%5Blsp%5D%20(one)/lib.rs'
  const merged = urisOf({ 'file:///c%3A/My%20Proj%C3%A9t%20%5Blsp%5D%20%28one%29/lib.rs': [1], 'file:///c:/My%20Proj%C3%A9t%20[lsp]%20(one)/lib.rs': [2], [own]: [3] })
  check('three spellings of one spaced, accented, bracketed drive path give one file with all three edits', merged.length === 1 && merged[0] === `${own} 3`, merged.join(' , '))
  const created = urisOf({ 'file:///c:/project/lib.rs': [1] }, 'file:///c%3a/project/helpers.rs')
  check('a created file names its drive the same way', created.length === 2 && created.includes('file:///C:/project/lib.rs 1') && created.includes('file:///C:/project/helpers.rs 0 create'), created.join(' , '))
}

console.log(`${PROOF}: ${checks - failures}/${checks} passed`)
process.exit(failures === 0 ? 0 : 1)
