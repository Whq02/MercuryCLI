import type { LspDiagnostic } from '../lsp.js'
import type { DocContext } from '../needs.js'

export function diagnosticRequest(params: unknown, docContext: DocContext, diagnosticsOf: (file: string) => LspDiagnostic[] | Promise<LspDiagnostic[]>): unknown {
  const { file } = docContext(params)
  const items = diagnosticsOf(file)
  return Array.isArray(items) ? { kind: 'full', items } : items.then(list => ({ kind: 'full', items: list }))
}
