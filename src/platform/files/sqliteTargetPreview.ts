import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { formatFileSize } from '../text/format.js'
import { expandPath } from './path.js'
import { getMercuryTempDir } from './mercuryTempDir.js'

const ARCHIVE_EXTENSIONS = new Set(['zip', 'tar', 'tgz'])
const SQLITE_EXTENSIONS = new Set(['sqlite', 'sqlite3', 'db'])
const DOCUMENT_EXTENSIONS = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'epub', 'rtf'])

export const RICH_CONTAINER_MAX_BYTES = 16 * 1024 * 1024
export const RICH_ENTRY_MAX_BYTES = 4 * 1024 * 1024

type RichFormatKind = 'archive' | 'sqlite' | 'document'

export interface ParsedRichTarget {
  kind: RichFormatKind
  containerPath: string
  ext: string
  subtarget?: string
}

function lowerName(filePath: string): string {
  return (filePath.split(/[\\/]/).pop() ?? '').toLowerCase()
}

function classifyRichFormatExtension(filePath: string): { kind: RichFormatKind; ext: string } | null {
  const name = lowerName(filePath)
  if (name.endsWith('.tar.gz')) return { kind: 'archive', ext: 'tar.gz' }
  const dot = name.lastIndexOf('.')
  if (dot === -1) return null
  const ext = name.slice(dot + 1)
  if (ARCHIVE_EXTENSIONS.has(ext)) return { kind: 'archive', ext }
  if (SQLITE_EXTENSIONS.has(ext)) return { kind: 'sqlite', ext }
  if (DOCUMENT_EXTENSIONS.has(ext)) return { kind: 'document', ext }
  return null
}

const CONTAINER_SUBTARGET_RE = /^(.+?\.(?:tar\.gz|zip|tar|tgz|sqlite3|sqlite|db))(?:::|!\/|!|:)([\s\S]+)$/i

export function parseRichFormatTarget(filePath: string): ParsedRichTarget | null {
  const m = CONTAINER_SUBTARGET_RE.exec(filePath)
  if (m) {
    const containerPath = m[1]!
    const subtarget = m[2]!.trim()
    if (subtarget !== '') {
      const container = classifyRichFormatExtension(containerPath)
      if (container && (container.kind === 'archive' || container.kind === 'sqlite')) {
        return {
          kind: container.kind,
          containerPath,
          ext: container.ext,
          subtarget,
        }
      }
    }
  }
  const direct = classifyRichFormatExtension(filePath)
  if (direct !== null) {
    return { kind: direct.kind, containerPath: filePath, ext: direct.ext }
  }
  return null
}

export function statBoundedContainer(filePath: string, maximum = RICH_CONTAINER_MAX_BYTES): number {
  const st = statSync(filePath)
  if (!st.isFile()) {
    throw new Error(`Not a regular file: ${filePath}`)
  }
  if (st.size > maximum) {
    throw new Error(
      `Container file (${formatFileSize(st.size)}) exceeds the maximum allowed container size (${formatFileSize(maximum)}): ${filePath}`,
    )
  }
  return st.size
}

export type SqliteStmt = {
  all(...params: unknown[]): Record<string, unknown>[]
  safeIntegers?(on: boolean): SqliteStmt
  setReadBigInts?(on: boolean): void
  finalize?(): void
}

export type SqliteDb = {
  prepare(sql: string): SqliteStmt
  close(): unknown
}

const SQLITE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/

export type SqliteRowSelector = { column: string | null; value: string }

export function parseSqliteSubtarget(
  subtarget: string,
): { ok: true; table: string; selector: SqliteRowSelector | null } | { ok: false; reason: string } {
  const slash = subtarget.indexOf('/')
  const table = (slash === -1 ? subtarget : subtarget.slice(0, slash)).trim()
  if (!SQLITE_IDENTIFIER.test(table)) {
    return {
      ok: false,
      reason: `"${table}" is not a table name: a table is named with letters, digits and underscores only (db.sqlite:table or db.sqlite:table/key).`,
    }
  }
  if (slash === -1) return { ok: true, table, selector: null }
  const rest = subtarget.slice(slash + 1).trim()
  if (rest === '') {
    return { ok: false, reason: `The row selector after "${table}/" is empty: name the row as ${table}/<key> or ${table}/<column>=<value>.` }
  }
  const eq = rest.indexOf('=')
  const column = eq === -1 ? null : rest.slice(0, eq).trim()
  const value = (eq === -1 ? rest : rest.slice(eq + 1)).trim()
  const sqlLike = (s: string): boolean =>
    /[;'"`\u0000-\u001f]|--|\/\*|\s+(?:OR|AND|UNION|SELECT|INSERT|UPDATE|DELETE|DROP|WHERE)\b/i.test(s)
  if (column !== null && !SQLITE_IDENTIFIER.test(column)) {
    if (/\s|--|\/\*|;/.test(column)) {
      return { ok: false, reason: `The row selector "${rest}" is a key value, never SQL: quotes, SQL clauses, semicolons and control characters are refused.` }
    }
    return { ok: false, reason: `"${column}" is not a column name: a column is named with letters, digits and underscores only (${table}/<column>=<value>).` }
  }
  if (value === '') {
    return { ok: false, reason: `The row selector "${rest}" names no value: write ${table}/<key> or ${table}/<column>=<value>.` }
  }
  if (sqlLike(value)) {
    return { ok: false, reason: `The row selector "${rest}" is a key value, never SQL: quotes, SQL clauses, semicolons and control characters are refused.` }
  }
  return { ok: true, table, selector: { column, value } }
}

export type SqliteColumnInfo = { cid: number; name: string; type: string; notnull: number; dflt_value: unknown; pk: number }

export type SqliteRowAddress =
  | { kind: 'column'; column: string }
  | { kind: 'rowid'; column: string }
  | { kind: 'composite'; columns: string[] }

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

export function sqliteTableShape(db: SqliteDb, table: string): { columns: SqliteColumnInfo[]; address: SqliteRowAddress } {
  const columns = db.prepare(`PRAGMA table_xinfo(${quoteIdent(table)})`).all() as SqliteColumnInfo[]
  const keyed = columns.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk)
  if (keyed.length === 1) return { columns, address: { kind: 'column', column: keyed[0]!.name } }
  if (keyed.length > 1) return { columns, address: { kind: 'composite', columns: keyed.map(c => c.name) } }
  const column = ['rowid', '_rowid_', 'oid'].find(alias => !columns.some(c => c.name.toLowerCase() === alias))
  if (column === undefined) throw new Error(`Table "${table}" shadows rowid, _rowid_ and oid; no hidden row id is addressable.`)
  return { columns, address: { kind: 'rowid', column } }
}

export function sqliteKeyBinding(value: string): bigint | string {
  if (/^(?:0|-?[1-9]\d{0,19})$/.test(value)) {
    const big = BigInt(value)
    if (big >= -9223372036854775808n && big <= 9223372036854775807n) return big
  }
  return value
}

function sqliteRows(db: SqliteDb, sql: string, params: unknown[]): Record<string, unknown>[] {
  const stmt = db.prepare(sql)
  stmt.setReadBigInts?.(true)
  return (stmt.safeIntegers?.(true) ?? stmt).all(...params)
}

export function selectSqliteRows(
  db: SqliteDb,
  table: string,
  shape: { columns: SqliteColumnInfo[]; address: SqliteRowAddress },
  selector: SqliteRowSelector,
): { matchColumn: string; rows: Record<string, unknown>[] } {
  const { address } = shape
  let matchColumn: string
  if (selector.column === null) {
    if (address.kind === 'composite') {
      throw new Error(
        `Table "${table}" has a composite primary key (${address.columns.join(', ')}); select a row with ${table}/<column>=<value>.`,
      )
    }
    matchColumn = address.column
  } else {
    const known = shape.columns.some(c => c.name === selector.column) || (address.kind === 'rowid' && selector.column === address.column)
    if (!known) {
      throw new Error(`Table "${table}" has no column "${selector.column}" (columns: ${shape.columns.map(c => c.name).join(', ')}).`)
    }
    matchColumn = selector.column
  }
  const projection = address.kind === 'rowid' ? `${quoteIdent(address.column)} AS ${quoteIdent(address.column)}, *` : '*'
  const rows = sqliteRows(
    db,
    `SELECT ${projection} FROM ${quoteIdent(table)} WHERE ${quoteIdent(matchColumn)} = ? LIMIT 3`,
    [sqliteKeyBinding(selector.value)],
  )
  return { matchColumn, rows }
}

export function renderSqliteValue(v: unknown): string {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'bigint') {
    return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? String(v) : JSON.stringify(String(v))
  }
  if (v instanceof Uint8Array || Buffer.isBuffer(v)) return JSON.stringify(`<BLOB ${v.byteLength}B>`)
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v)
  return JSON.stringify(String(v))
}

export function sqliteRowIdentity(row: Record<string, unknown>, shape: ReturnType<typeof sqliteTableShape>): string {
  const hash = createHash('sha256')
  const columns = shape.columns.map(column => column.name)
  if (shape.address.kind === 'rowid') columns.unshift(shape.address.column)
  for (const column of columns) {
    const name = Buffer.from(column)
    hash.update(`${name.byteLength}:`).update(name)
    const value = row[column]
    if (value === null) hash.update('null;')
    else if (value instanceof Uint8Array) hash.update(`blob:${value.byteLength}:`).update(value)
    else if (typeof value === 'bigint') hash.update(`integer:${value};`)
    else if (typeof value === 'number') {
      const bytes = Buffer.allocUnsafe(8)
      bytes.writeDoubleBE(value)
      hash.update('real:').update(bytes)
    } else {
      const bytes = Buffer.from(String(value))
      hash.update(`${typeof value}:${bytes.byteLength}:`).update(bytes)
    }
  }
  return hash.digest('hex')
}

export function renderSqliteRow(row: Record<string, unknown>): string {
  const fields = Object.keys(row).map(key => `  ${JSON.stringify(key)}: ${renderSqliteValue(row[key])}`)
  return `{\n${fields.join(',\n')}\n}\n`
}

export function sqliteRowAmbiguousMessage(table: string, matchColumn: string, value: string): string {
  return `More than one row of table "${table}" has ${matchColumn} = ${value}; select the row by its key column instead.`
}

export type StructuredWriteTarget =
  | { kind: 'zip-entry'; hostPath: string; entryName: string; rawPath: string; canonicalPath: string }
  | { kind: 'sqlite-row'; hostPath: string; table: string; selector: SqliteRowSelector; rawPath: string; canonicalPath: string; deleting?: true }
  | { kind: 'refused'; hostPath: string; rawPath: string; canonicalPath: string; reason: string }

function zipEntryNameRefusal(name: string): string | null {
  const decoded = name.replace(/%[0-9a-fA-F]{2}/g, m => String.fromCharCode(Number.parseInt(m.slice(1), 16)))
  if (/[\u0000-\u001f]/.test(name) || /[\u0000-\u001f]/.test(decoded)) return `The zip entry name "${name}" carries a control character.`
  if (name.includes('\\') || decoded.includes('\\')) return `The zip entry name "${name}" uses a backslash: entry paths inside an archive are separated by "/".`
  if (name.startsWith('/') || decoded.startsWith('/')) return `The zip entry name "${name}" is absolute: an entry path is relative to the archive root.`
  if (/^[A-Za-z]:/.test(name) || /^[A-Za-z]:/.test(decoded)) return `The zip entry name "${name}" starts with a drive letter: an entry path is relative to the archive root.`
  if (name.endsWith('/') || decoded.endsWith('/')) return `The zip entry name "${name}" names a directory: write a file entry (${name}<file>).`
  if (/(?:^|\/)\.\.(?:\/|$)/.test(name) || /(?:^|\/)\.\.(?:\/|$)/.test(decoded)) return `The zip entry name "${name}" climbs out of the archive with "..".`
  if (/(?:^|\/)\.?(?:\/|$)/.test(name) || /(?:^|\/)\.?(?:\/|$)/.test(decoded)) return `The zip entry name "${name}" has an empty or "." segment.`
  if (Buffer.byteLength(name, 'utf8') > 0xffff) return 'The zip entry name is longer than an archive can store (65535 bytes).'
  return null
}

const EMPTY_SUBTARGET = /^(.+?\.(?:tar\.gz|zip|tar|tgz|sqlite3|sqlite|db))(?:::|!\/|!|:)\s*$/i

export function parseStructuredWriteTarget(rawPath: string): StructuredWriteTarget | null {
  const empty = EMPTY_SUBTARGET.exec(rawPath)
  if (empty !== null) {
    const hostPath = expandPath(empty[1]!)
    return {
      kind: 'refused',
      hostPath,
      rawPath,
      canonicalPath: `${hostPath}:`,
      reason: `${rawPath} names a container but no entry or row inside it: write archive.zip:path/inside.txt or db.sqlite:table/key.`,
    }
  }
  const deletion = rawPath.endsWith('#delete') ? parseRichFormatTarget(rawPath.slice(0, -7)) : null
  const deleting = deletion?.kind === 'sqlite' && deletion.subtarget !== undefined
  const rich = deleting ? deletion : parseRichFormatTarget(rawPath)
  if (rich === null || rich.subtarget === undefined) return null
  const hostPath = expandPath(rich.containerPath)
  const canonicalPath = `${hostPath}:${rich.subtarget}${deleting ? '#delete' : ''}`
  const refuse = (reason: string): StructuredWriteTarget => ({ kind: 'refused', hostPath, rawPath, canonicalPath, reason })
  if (rich.kind === 'archive') {
    if (rich.ext !== 'zip') {
      return refuse(
        `Writing inside a .${rich.ext} archive is not supported: entries can be written inside .zip archives (archive.zip:path/inside.txt) and rows inside SQLite databases (db.sqlite:table/key).`,
      )
    }
    const problem = zipEntryNameRefusal(rich.subtarget)
    if (problem !== null) return refuse(problem)
    return { kind: 'zip-entry', hostPath, entryName: rich.subtarget, rawPath, canonicalPath }
  }
  if (rich.kind === 'sqlite') {
    const parsed = parseSqliteSubtarget(rich.subtarget)
    if (!parsed.ok) return refuse(parsed.reason)
    if (parsed.selector === null) {
      return refuse(
        `Writes inside a SQLite database address one row: name it as ${rich.containerPath}:${parsed.table}/<key> (or ${parsed.table}/<column>=<value>). Read ${rich.containerPath}:${parsed.table} for the table's rows.`,
      )
    }
    return { kind: 'sqlite-row', hostPath, table: parsed.table, selector: parsed.selector, rawPath, canonicalPath, ...(deleting ? { deleting: true } : {}) }
  }
  return null
}

export function hostPathOfWriteTarget(rawPath: string): string {
  const target = parseStructuredWriteTarget(rawPath)
  return target ? target.hostPath : expandPath(rawPath)
}

export function expandStructuredTargetPath(rawPath: string): string {
  const target = parseStructuredWriteTarget(rawPath)
  return target ? target.canonicalPath : expandPath(rawPath)
}

export type SqliteRowState = {
  schema: string
  identity: string | null
  shape: ReturnType<typeof sqliteTableShape>
  matchColumn: string
  row: Record<string, unknown> | null
  text: string
}

export function readSqliteRowState(db: SqliteDb, hostPath: string, table: string, selector: SqliteRowSelector): SqliteRowState {
  const object = db.prepare(`SELECT type, sql FROM sqlite_master WHERE name = ? AND type IN ('table', 'view')`).all(table)[0] as
    | { type: string; sql: string | null }
    | undefined
  if (object === undefined) throw new Error(`SQLite table "${table}" not found in ${hostPath}.`)
  if (object.type === 'view') throw new Error(`"${table}" is a view of ${hostPath}: a view has no writable rows.`)
  if (/^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(object.sql ?? '')) {
    throw new Error(`"${table}" is a virtual table of ${hostPath}: a virtual table has no writable rows.`)
  }
  const shape = sqliteTableShape(db, table)
  const { matchColumn, rows } = selectSqliteRows(db, table, shape, selector)
  if (rows.length > 1) throw new Error(sqliteRowAmbiguousMessage(table, matchColumn, selector.value))
  const row = rows[0] ?? null
  const schema = JSON.stringify([object.sql, db.prepare('PRAGMA schema_version').all()])
  return { schema, identity: row === null ? null : sqliteRowIdentity(row, shape), shape, matchColumn, row, text: row === null ? '' : renderSqliteRow(row) }
}

export interface SqliteDeletionPreview {
  path: string
  exists: boolean
  content: string
  schema: string
  identity: string | null
  reach: string
}

export function sqliteDeletionReach(db: SqliteDb, table: string): string {
  const objects = db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table', 'trigger')`).all() as { type: string; name: string; tbl_name: string; sql: string | null }[]
  const edges = objects.filter(object => object.type === 'table').flatMap(object => (db.prepare(`PRAGMA foreign_key_list("${object.name.replaceAll('"', '""')}")`).all() as { table: string; on_delete: string }[]).map(key => ({ child: object.name, parent: key.table.toLowerCase(), action: key.on_delete.toUpperCase() })))
  const tables: string[] = [], emptied = [table.toLowerCase()]
  for (let at = 0; at < emptied.length; at++) {
    for (const edge of edges) {
      if (edge.parent !== emptied[at] || !['CASCADE', 'SET NULL', 'SET DEFAULT'].includes(edge.action)) continue
      if (!tables.includes(edge.child)) tables.push(edge.child)
      if (edge.action === 'CASCADE' && !emptied.includes(edge.child.toLowerCase())) emptied.push(edge.child.toLowerCase())
    }
  }
  const triggers = objects.filter(object => object.type === 'trigger' && emptied.includes(object.tbl_name.toLowerCase()) && /\bDELETE\s+ON\b/i.test((object.sql ?? '').split(/\bBEGIN\b/i)[0]!)).map(object => object.name)
  const named = (names: string[]) => names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]!
  const parts = [...(tables.length ? [`foreign keys in ${named(tables)}`] : []), ...(triggers.length ? [`${triggers.length === 1 ? 'trigger' : 'triggers'} ${named(triggers)}`] : [])]
  return parts.length ? `Other rows may change with it: ${parts.join('; ')}.` : ''
}

function openSqliteReadOnly(hostPath: string): SqliteDb {
  statBoundedContainer(hostPath, Infinity)
  const load = createRequire(import.meta.url)
  const url = pathToFileURL(hostPath)
  const immutable = (!existsSync(`${hostPath}-wal`) || statSync(`${hostPath}-wal`).size <= 32) && !existsSync(`${hostPath}-journal`)
  url.search = `?mode=ro${immutable ? '&immutable=1' : ''}`
  if (process.versions.bun) {
    const { Database, constants } = load('bun:sqlite') as {
      Database: new (file: string, opts?: number) => SqliteDb & { run(sql: string): unknown }
      constants: { SQLITE_OPEN_READONLY: number; SQLITE_OPEN_URI: number }
    }
    const db = new Database(url.href, constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI)
    db.run('PRAGMA foreign_keys=ON')
    return db
  }
  const { DatabaseSync } = load('node:sqlite') as typeof import('node:sqlite')
  const db = new DatabaseSync(url.href, { readOnly: true, enableForeignKeyConstraints: true, allowExtension: false })
  const bound = (params: unknown[]) => params.map(value => typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : value) as never[]
  return {
    prepare(sql) {
      const statement = db.prepare(sql)
      const wrapped: SqliteStmt = {
        all: (...params: unknown[]) => statement.all(...bound(params)) as Record<string, unknown>[],
        safeIntegers(enabled = true) { statement.setReadBigInts(enabled); return wrapped },
      }
      return wrapped
    },
    close: () => db.close(),
  }
}

export function previewSqliteDeletion(rawPath: string): SqliteDeletionPreview {
  const target = parseStructuredWriteTarget(rawPath)
  if (target?.kind !== 'sqlite-row' || !target.deleting) throw new Error('A SQLite deletion names one row followed by #delete.')
  let file = realpathSync(target.hostPath), scratch: string | null = null
  try {
    if (existsSync(`${file}-wal`) && statSync(`${file}-wal`).size > 32 && !existsSync(`${file}-shm`)) {
      const root = join(getMercuryTempDir(), 'sqlite-views')
      mkdirSync(root, { recursive: true, mode: 0o700 })
      scratch = mkdtempSync(join(root, 'preview-'))
      const copy = join(scratch, 'database.sqlite')
      copyFileSync(file, copy)
      copyFileSync(`${file}-wal`, `${copy}-wal`)
      file = copy
    }
    const db = openSqliteReadOnly(file)
    try {
      const state = readSqliteRowState(db, target.hostPath, target.table, target.selector)
      return { path: target.canonicalPath.slice(0, -7), exists: state.row !== null, content: state.text, schema: state.schema, identity: state.identity, reach: state.row === null ? '' : sqliteDeletionReach(db, target.table) }
    } finally { db.close() }
  } finally { if (scratch !== null) rmSync(scratch, { recursive: true, force: true }) }
}
