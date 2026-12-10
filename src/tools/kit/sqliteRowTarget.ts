const SQLITE_SUBTARGET_RE = /^.+?\.(?:sqlite3|sqlite|db)(?:::|!\/|!|:)([\s\S]+)$/i
const SQLITE_TABLE_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

export function isSqliteRowTarget(path: string): boolean {
  const stripped = path.endsWith('#delete') ? path.slice(0, -7) : path
  const match = SQLITE_SUBTARGET_RE.exec(stripped)
  if (match === null) return false
  const subtarget = match[1]!.trim()
  if (subtarget === '') return false
  const cut = subtarget.indexOf('/')
  return cut > 0 && SQLITE_TABLE_RE.test(subtarget.slice(0, cut)) && subtarget.length > cut + 1
}

export const SQLITE_ROW_NOT_CHECKPOINTED = 'Not checkpointed: a rewind will not restore this row.'
