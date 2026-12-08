import { posix } from 'node:path'
import { strFromU8, strToU8, zipSync } from 'fflate'
import { readZipEntries, extractZipEntryBuffer, RICH_CONTAINER_MAX_BYTES } from '../read/readRichFormats.js'

export const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
export const DRAW_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main'
export const SLIDE_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main'

export function elements(node: Document | Element, namespace: string, name: string): Element[] {
  return Array.from(node.getElementsByTagNameNS(namespace, name))
}

function readEntries(bytes: Uint8Array): Record<string, Uint8Array> {
  if (bytes.byteLength > RICH_CONTAINER_MAX_BYTES) throw new Error('Document exceeds the 16 MiB container limit.')
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const entries: Record<string, Uint8Array> = Object.create(null)
  let total = 0
  for (const entry of readZipEntries(buffer)) {
    const name = entry.name
    if (name.startsWith('/') || name.split(/[\\/]/).includes('..')) throw new Error(`Invalid document archive entry: ${name}`)
    total += entry.uncompressedSize
    if (total > RICH_CONTAINER_MAX_BYTES) throw new Error('Document contents exceed the 16 MiB extraction limit.')
    entries[name] = extractZipEntryBuffer(buffer, entry)
  }
  return entries
}

export async function openDocumentArchive(bytes: Uint8Array) {
  const entries = readEntries(bytes)
  const { DOMParser, XMLSerializer } = await import('@xmldom/xmldom')
  function parseXml(xml: string): Document {
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Document XML must not contain a document type or entity declaration')
    const errors: string[] = []
    const doc = new DOMParser({ errorHandler: { warning: message => errors.push(message), error: message => errors.push(message), fatalError: message => errors.push(message) } }).parseFromString(xml, 'application/xml')
    if (errors.length) throw new Error(`Invalid document XML: ${errors.join('; ')}`)
    return doc
  }
  function xmlPart(name: string): Document {
    const bytes = entries[name]
    if (!bytes) throw new Error(`Document archive lacks ${name}`)
    return parseXml(strFromU8(bytes))
  }
  function setXmlPart(name: string, doc: Node): void {
    entries[name] = strToU8(new XMLSerializer().serializeToString(doc))
  }
  function safeForOffice(): boolean {
    return Object.entries(entries).every(([name, content]) => {
      if (/\.(bin|vba)$/i.test(name)) return false
      if (!/\.(xml|rels)$/i.test(name)) return true
      const doc = parseXml(strFromU8(content))
      const nodes = Array.from(doc.getElementsByTagName('*'))
      if (nodes.some(node => node.getAttribute('TargetMode')?.toLowerCase() === 'external')) return false
      const instructions = (doc.documentElement.textContent ?? '') + nodes.flatMap(node => Array.from(node.attributes).map(attr => attr.value)).join(' ')
      return !/\b(?:DDEAUTO|DDE|INCLUDETEXT|INCLUDEPICTURE)\b/i.test(instructions)
    })
  }
  function presentationSlides(): string[] {
    const presentation = xmlPart('ppt/presentation.xml')
    const relationships = xmlPart('ppt/_rels/presentation.xml.rels')
    const map = new Map(Array.from(relationships.documentElement.childNodes).filter(n => n.nodeType === 1).map(n => { const e = n as Element; return [e.getAttribute('Id'), e] }))
    return elements(presentation, SLIDE_NS, 'sldId').map(slide => {
      const relation = map.get(slide.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'))
      if (!relation || relation.getAttribute('TargetMode') === 'External') throw new Error('Invalid presentation slide relationship')
      const path = posix.normalize(posix.join('ppt', relation.getAttribute('Target') ?? ''))
      if (!entries[path] || !path.startsWith('ppt/')) throw new Error('Presentation slide is absent or outside its package')
      return path
    })
  }
  return { entries, xmlPart, setXmlPart, safeForOffice, presentationSlides, pack: () => zipSync(entries) }
}
