import { extname } from 'node:path'
import type { ToolUseContext } from '../kit/tool.js'
import { listedTool } from '../kit/listedTool.js'
import { documentSchema, type DocumentInput } from './schema.js'
import { documentPaths, documentPermission } from './files.js'
import { DOCUMENT_TOOL_META } from '../kit/meta/document.js'
import { DOCUMENT_TOOL_NAME } from '../kit/names/document.js'

const DOCUMENT_WIRE = 'Create and handle local research documents. Ops: create, convert, merge, split, inspect, cite. output selects the format; source names an input. Writes use file permissions; replacing an output needs its expectedSha256 from inspect. DOI resolution contacts Crossref only when dois is supplied.'

const DOCUMENT_MANUAL = `Inputs, templates and images use read permissions; destinations use write permissions. Replacing an existing file requires expectedSha256 keyed by absolute path from inspect; changed destinations refuse.

create: output (.docx, .pdf, .pptx, .xlsx, .html, .md) with markdown or blocks (local PNG/JPEG images; [^id] footnotes). csv, json or sheets create XLSX. titlePage, header, footer, metadata, paper, margin and pageNumbers configure paged outputs. template + replacements fills {{key}} in a DOCX preserving styles (never combine with blocks).

convert: source + output. Converts among DOCX, PDF, HTML and Markdown; PPTX → PDF; XLSX to CSV and back. PDF → PDF with pages extracts ranges in order (omitted keeps all); rotate turns selected pages clockwise. append:true appends markdown/blocks to source DOCX; metadata sets title/author; use a distinct output to keep source unchanged.

merge: ordered PDF sources → PDF output. split: PDF source → parts:[{pages,output}]. All destinations are checked before writing.

inspect: source only. Returns page count (where known), outline, table dimensions, image counts, metadata, word count, sha256 and per-page PDF text-layer/image presence — not body text (DOCX pagination is layout-dependent; PDF tables are not inferred from positioned text).

cite: bibtex, references or dois; returns reference list and in-text keys (optional .md/.html/.docx output; basic article/book formats, Chicago author-date). Only dois contacts api.crossref.org (no redirects or retries; abstracts unused).

Renderers: PDF create uses bundled browser (renderer:"browser") or plain pdf-lib ("plain", limited script coverage). convert uses installed LibreOffice or pandoc in a temporary profile when suitable ("libreoffice"|"pandoc"), keeping external links/fields/embedded programs off external converters; JS fallback reflows content without slide layout. Results report the road and warnings. Check the exported pages before handing over a report.`

export type DocumentIO = { read: (path: string) => Promise<Buffer>; signal: AbortSignal; owner?: import('../../engine/run-owner/ownerKey.js').OwnerKey }

export const DocumentTool = listedTool({
  name: DOCUMENT_TOOL_NAME,
  userFacingName: DOCUMENT_TOOL_META.userFacingName,
  shouldDefer: true,
  searchHint: 'create, convert, merge, split and inspect local documents, and format citations',
  searchKeywords: ['create', 'convert', 'inspect', 'documents', 'spreadsheets', 'slides', 'PDFs', 'citations', 'docx', 'xlsx', 'pptx', 'pdf', 'bibtex', 'doi'],
  wireDescription() { return DOCUMENT_WIRE },
  inputSchema: documentSchema,
  maxResultSizeChars: 60_000,
  capability: {
    intents: ['create research documents', 'convert office files', 'assemble PDF pages', 'format bibliographies'],
    units: ['text-mutation', 'source-reading'],
    class: 'mutation',
    operations: ['create', 'convert', 'merge', 'split', 'inspect', 'cite'],
    transaction: { kind: 'file', receipts: true },
    evidence: ['change', 'artifact'],
    resources: ['file', 'receipt'],
    cancellation: 'cooperative',
    latency: 'interactive',
  },
  async description() { return DOCUMENT_WIRE },
  async prompt() { return DOCUMENT_MANUAL },
  isReadOnly: DOCUMENT_TOOL_META.isReadOnly,
  isConcurrencySafe(input: DocumentInput) { return input?.op === 'inspect' },
  isOpenWorld(input: DocumentInput) { return input?.op === 'cite' && Boolean(input.dois?.length) },
  getPath(input?: Partial<DocumentInput>) { return input?.output ?? input?.source },
  async checkPermissions(input: DocumentInput, context: ToolUseContext) { return documentPermission(input, context.getAppState().toolPermissionContext) },
  async validateInput(input: DocumentInput) {
    try {
      documentPaths(input)
      if (input.op !== 'inspect' && input.op !== 'cite' && input.op !== 'split' && !input.output) throw new Error('Document requires output')
      if (['inspect', 'convert', 'split'].includes(input.op) && !input.source) throw new Error(`${input.op} requires source`)
      if (input.op === 'inspect' && input.output) throw new Error('inspect does not write an output')
      if (input.op === 'create' && input.source) throw new Error('Use convert to create a document from a source file')
      if (input.op === 'create' && ['libreoffice', 'pandoc'].includes(input.renderer ?? '')) throw new Error('LibreOffice and pandoc are convert renderers')
      if (input.op === 'merge' && !input.sources?.length) throw new Error('merge requires PDF sources')
      if (input.op === 'split' && (!input.parts?.length || input.output)) throw new Error('split requires parts, each with pages and output')
      if (input.op === 'merge' || input.op === 'split') {
        const paths = documentPaths(input)
        if ([...paths.reads, ...paths.writes].some(path => extname(path).toLowerCase() !== '.pdf')) throw new Error('merge and split take PDF files')
      }
      return { result: true as const }
    } catch (error) { return { result: false as const, message: String(error), errorCode: 1 } }
  },
  extractSearchText(data: unknown) {
    const out = data as { op?: unknown; road?: unknown; detail?: unknown; files?: Array<{ path?: unknown }> } | null
    return [out?.op, out?.road, out?.detail, ...(out?.files ?? []).map(file => file?.path)].filter((part): part is string => typeof part === 'string' && part !== '').join(' ')
  },
  mapToolResultToToolResultBlockParam(data: unknown, toolUseId: string) { return { type: 'tool_result' as const, tool_use_id: toolUseId, content: JSON.stringify(data, null, 2) } },
})
