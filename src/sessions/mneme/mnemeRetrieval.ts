
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { pendingRows, recentObservations } from './mnemeBuffer.js'
import { mnemeLibraryDir } from './mnemeGates.js'
import { listArchivePages, listTopicDocs, listTopicPages, type LibraryPage } from './mnemeLibrary.js'
import { ARCHIVE_PREFIX, archiveFileName, computeDocTokens, docFileName, parseEntryLine, type MnemeEntry } from './mnemeTopicDocs.js'

export function pageFileForSlug(slug: string): string {
  return slug.startsWith(ARCHIVE_PREFIX) ? archiveFileName(slug.slice(ARCHIVE_PREFIX.length)) : docFileName(slug)
}

interface MnemeCatalogRow {
  id: string
  slug: string
  summary: string
  tokenCount: number
  updated: string
}

export function catalogDocs(dir: string = mnemeLibraryDir()): MnemeCatalogRow[] {
  return listTopicDocs(dir).map(d => ({
    id: d.id,
    slug: d.slug,
    summary: d.summary,
    tokenCount: computeDocTokens(d),
    updated: d.updated,
  }))
}

interface MnemeGrepHit {
  slug: string
  line: number
  text: string
  entry?: MnemeEntry
}

const GREP_BUDGET_MS = 2_000

type LineAt = [page: number, line: number]

function scanLines(re: RegExp, pages: ReadonlyArray<readonly string[]>, room: number): LineAt[] {
  const hits: LineAt[] = []
  for (let page = 0; page < pages.length; page++) {
    const lines = pages[page]!
    for (let line = 0; line < lines.length && hits.length < room; line++) {
      if (re.test(lines[line]!)) hits.push([page, line])
    }
  }
  return hits
}

function matchingLines(pattern: string, pages: ReadonlyArray<readonly string[]>, room: number): LineAt[] {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const literal = new RegExp(escaped, 'i')
  if (escaped === pattern) return scanLines(literal, pages, room)
  let re: RegExp
  try {
    re = new RegExp(pattern, 'i')
  } catch {
    return scanLines(literal, pages, room)
  }
  try {
    return runInNewContext('scan()', { scan: () => scanLines(re, pages, room) }, { timeout: GREP_BUDGET_MS }) as LineAt[]
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw error
    return scanLines(literal, pages, room)
  }
}

function hitLimit(maxHits: number | undefined): number {
  return maxHits === Infinity ? Infinity : Math.min(Math.max(maxHits ?? 20, 1), 100)
}

interface GrepPage {
  slug: string
  lines: string[]
}

function grepPages(pattern: string, pages: readonly GrepPage[], maxHits: number): MnemeGrepHit[] {
  return matchingLines(pattern, pages.map(page => page.lines), maxHits).map(([page, at]) => {
    const line = pages[page]!.lines[at]!
    const entry = parseEntryLine(line.trim())
    return { slug: pages[page]!.slug, line: at + 1, text: line.slice(0, 240), ...(entry ? { entry } : {}) }
  })
}

function pageText(dir: string, page: LibraryPage, fileName: string): string | null {
  if (page.name === fileName) return page.raw
  const p = join(dir, fileName)
  return existsSync(p) ? readFileSync(p, 'utf8') : null
}

export function libraryGrepPages(dir: string = mnemeLibraryDir()): GrepPage[] {
  const pages: GrepPage[] = []
  for (const page of listTopicPages(dir)) {
    const raw = pageText(dir, page, docFileName(page.doc.slug))
    if (raw !== null) pages.push({ slug: page.doc.slug, lines: raw.split('\n') })
  }
  for (const page of listArchivePages(dir)) {
    const raw = pageText(dir, page, archiveFileName(page.doc.slug))
    if (raw !== null) pages.push({ slug: `${ARCHIVE_PREFIX}${page.doc.slug}`, lines: raw.split('\n') })
  }
  return pages
}

export function grepLibrary(pattern: string, opts: { maxHits?: number; dir?: string; pages?: readonly GrepPage[] } = {}): MnemeGrepHit[] {
  return grepPages(pattern, opts.pages ?? libraryGrepPages(opts.dir ?? mnemeLibraryDir()), hitLimit(opts.maxHits))
}

export const PENDING_SLUG = '(recent)'

export function grepPending(pattern: string, opts: { maxHits?: number; dir?: string } = {}): MnemeGrepHit[] {
  const dir = opts.dir ?? mnemeLibraryDir()
  const rows = pendingRows(dir)
  return matchingLines(pattern, [rows.map(row => row.text)], hitLimit(opts.maxHits)).map(([, at]) => {
    const r = rows[at]!
    return { slug: PENDING_SLUG, line: at + 1, text: `${r.text.slice(0, 200)} [unconsolidated, ${r.ts}, ${r.source}]` }
  })
}

export function grepAll(pattern: string, opts: { maxHits?: number; dir?: string } = {}): MnemeGrepHit[] {
  const docHits = grepLibrary(pattern, opts)
  const pending = grepPending(pattern, opts).filter(h => {
    const bare = h.text.replace(/ \[unconsolidated.*$/, '')
    return !docHits.some(d => d.text.includes(bare))
  })
  return [...docHits, ...pending].slice(0, hitLimit(opts.maxHits))
}

export function grepDoc(slug: string, pattern: string, opts: { maxHits?: number; dir?: string } = {}): MnemeGrepHit[] {
  const dir = opts.dir ?? mnemeLibraryDir()
  const p = join(dir, pageFileForSlug(slug))
  if (!existsSync(p)) return []
  return grepPages(pattern, [{ slug, lines: readFileSync(p, 'utf8').split('\n') }], Math.min(Math.max(opts.maxHits ?? 20, 1), 100))
}

interface MnemeReadResult {
  slug: string
  from: number
  to: number
  content: string
  recent: Array<{ ts: string; source: string; text: string }>
}

export function readDocLines(
  slug: string,
  opts: { from?: number; to?: number; dir?: string; recent?: number } = {},
): MnemeReadResult | null {
  const dir = opts.dir ?? mnemeLibraryDir()
  const p = join(dir, pageFileForSlug(slug))
  if (!existsSync(p)) return null
  const lines = readFileSync(p, 'utf8').split('\n')
  const nf = Number.isFinite(opts.from ?? 1) ? Math.floor(opts.from ?? 1) : 1
  const nt = Number.isFinite(opts.to ?? lines.length) ? Math.floor(opts.to ?? lines.length) : lines.length
  let from = Math.min(Math.max(1, nf), lines.length)
  let to = Math.min(lines.length, Math.max(from, nt))
  for (let i = from - 1; i >= 1; i--) {
    if (/^##\s/.test(lines[i - 1]!)) {
      from = i
      break
    }
    if (i === 1) from = 1
  }
  for (let i = to + 1; i <= lines.length; i++) {
    if (/^##\s/.test(lines[i - 1]!)) {
      to = i - 1
      break
    }
    if (i === lines.length) to = lines.length
  }
  return {
    slug,
    from,
    to,
    content: lines.slice(from - 1, to).join('\n'),
    recent: recentObservations(opts.recent ?? 5, dir).map(r => ({ ts: r.ts, source: r.source, text: r.text })),
  }
}
