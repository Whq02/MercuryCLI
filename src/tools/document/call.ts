import { readFileSync, statSync } from 'node:fs'
import { PDF_MAX_EXTRACT_SIZE } from '../../models/roads/mediaLimits.js'
import { extname } from 'node:path'
import { findEocdOffset, readZipEntries, extractZipEntryBuffer, RICH_CONTAINER_MAX_BYTES, RICH_ENTRY_MAX_BYTES } from '../read/readRichFormats.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import type { ToolCall } from '../kit/tool.js'
import { checkReadPermissionForTool } from '../../permissions/rules/filesystem.js'
import type { DocumentInput, DocumentProduct } from './schema.js'
import { captureDestinations, commitDocuments, digest, documentPath, documentPaths, documentPermission } from './files.js'
import { type DocumentIO, DocumentTool } from './DocumentTool.js'

async function renderDocument(input: DocumentInput, io: DocumentIO): Promise<DocumentProduct> {
  if (input.op === 'create') return (await import('./create.js')).createDocument(input, io)
  if (input.op === 'convert') return (await import('./convert.js')).convertDocument(input, io)
  if (input.op === 'merge' || input.op === 'split') return (await import('./convert.js')).handlePdf(input, io)
  if (input.op === 'cite') return (await import('./cite.js')).citeDocument(input, io)
  if (input.op === 'inspect') return (await import('./inspect.js')).inspectDocument(input, io)
  throw new Error(`Document ${input.op} needs a supported input and output format`)
}

export const documentCall: ToolCall<DocumentInput, unknown> = async (input, context, canUseTool, parent) => {
  const startedAt = Date.now()
  const checked = documentPermission(input, context.getAppState().toolPermissionContext)
  if (checked.behavior === 'deny') throw new Error(checked.message)
  const paths = documentPaths(input)
  const approved = new Set(paths.reads)
  const io: DocumentIO = {
    signal: context.abortController.signal,
    owner: ownerFromToolUseContext(context),
    read: async path => {
      io.signal.throwIfAborted()
      const file = documentPath(path)
      const decision = checkReadPermissionForTool({ name: 'Read', getPath: () => file }, input, context.getAppState().toolPermissionContext)
      if (decision.behavior === 'deny') throw new Error(decision.message)
      if (!approved.has(file) && decision.behavior !== 'allow') {
        const result = await canUseTool(DocumentTool, { op: 'inspect', source: file }, context, parent, context.toolUseId ?? parent.uuid, decision)
        if (result.behavior !== 'allow') throw new Error(result.message)
      }
      approved.add(file)
      const max = extname(file).toLowerCase() === '.pdf' ? PDF_MAX_EXTRACT_SIZE : RICH_CONTAINER_MAX_BYTES
      const info = statSync(file)
      if (!info.isFile()) throw new Error(`${file}: not a regular file.`)
      if (info.size > max) throw new Error(`${file}: exceeds the ${max / 1024 / 1024} MiB document limit. Split the document and read one part at a time.`)
      const bytes = readFileSync(file)
      if (bytes.length > max) throw new Error(`${file}: exceeds the ${max / 1024 / 1024} MiB document limit.`)
      if (/^\.(?:docx|xlsx|pptx|odt|ods|odp|epub)$/i.test(extname(file))) {
        if (findEocdOffset(bytes) === -1) throw new Error(`${file}: truncated ZIP; central directory is missing.`)
        let total = 0
        for (const entry of readZipEntries(bytes, file)) {
          total += entry.uncompressedSize
          if (entry.uncompressedSize > RICH_ENTRY_MAX_BYTES) throw new Error(`${file}: archive entry ${entry.name} exceeds the 4 MiB entry limit.`)
          if (total > RICH_CONTAINER_MAX_BYTES) throw new Error(`${file}: document contents exceed the 16 MiB extraction limit.`)
          extractZipEntryBuffer(bytes, entry)
        }
      }
      return bytes
    },
  }
  const targets = captureDestinations(input)
  const product = await renderDocument(input, io).catch(error => {
    const raw = error instanceof Error ? error.message : 'Document could not be read.'
    const message = raw.startsWith('Input document to `PDFDocument.load` is encrypted.') ? 'The PDF is encrypted. Open it with its password in a PDF reader and save an unencrypted copy.' : raw
    throw new Error(input.source && !message.includes(input.source) ? `${input.source}: ${message}` : message)
  })
  io.signal.throwIfAborted()
  const changedPaths = commitDocuments(product, targets, io.signal)
  const files = product.files.map(file => ({ path: file.path, bytes: file.bytes.byteLength, sha256: digest(file.bytes) }))
  const data = { op: input.op, road: product.road, files, detail: product.detail }
  return { data, effect: { outcome: 'succeeded' as const, operation: `document.${input.op}`, changedPaths, evidence: JSON.stringify(files), startedAt, completedAt: Date.now() } }
}
