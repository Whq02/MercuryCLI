import { posix, win32 } from 'node:path'

export const DEVIN_API_HOSTS: readonly string[] = ['server.codeium.com', 'server.enterprise.windsurf.com']

export function credentialPaths(env: Readonly<Record<string, string | undefined>>, home: string, platform: string = process.platform): readonly string[] {
  const windows = platform === 'win32'
  const path = windows ? win32 : posix
  const folders = [windows ? env.APPDATA : undefined, env.XDG_DATA_HOME, path.join(home, '.local', 'share'), windows ? undefined : path.join(home, 'Library', 'Application Support')]
  return [...new Set(folders.filter((folder): folder is string => folder !== undefined && folder.trim() !== '').map(folder => path.join(folder, 'devin', 'credentials.toml')))]
}

const ESCAPES: Readonly<Record<string, string>> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' }

function basicString(body: string): string | undefined {
  let out = ''
  for (let at = 0; at < body.length; at++) {
    const char = body[at]!
    if (char !== '\\') {
      out += char
      continue
    }
    const next = body[at + 1]
    if (next === 'u' || next === 'U') {
      const width = next === 'u' ? 4 : 8
      const hex = body.slice(at + 2, at + 2 + width)
      if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== width) return undefined
      out += String.fromCodePoint(Number.parseInt(hex, 16))
      at += 1 + width
    } else if (next !== undefined && ESCAPES[next] !== undefined) {
      out += ESCAPES[next]
      at += 1
    } else return undefined
  }
  return out
}

export function topLevelStrings(text: string): Record<string, string> | undefined {
  const found: Record<string, string> = {}
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    if (line.startsWith('[')) break
    const pair = /^([A-Za-z0-9_-]+|"[^"]*")\s*=\s*(.*)$/.exec(line)
    if (pair === null) return undefined
    const key = pair[1]!.startsWith('"') ? pair[1]!.slice(1, -1) : pair[1]!
    const value = pair[2]!
    const basic = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(value)
    const literal = /^'([^']*)'\s*(?:#.*)?$/.exec(value)
    if (basic !== null) {
      const decoded = basicString(basic[1]!)
      if (decoded === undefined) return undefined
      found[key] = decoded
    } else if (literal !== null) found[key] = literal[1]!
    else if (value.startsWith('"') || value.startsWith("'") || value === '') return undefined
  }
  return found
}
