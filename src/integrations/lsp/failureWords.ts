import { existsSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { formatSecondsShort } from '../../platform/text/format.js'

import type { LSPServerInstance, LspStartFailure } from './LSPServerInstance.js'
import { lspLedgerNow } from './failureLedger.js'
import { passedOver } from '../../platform/errors/passedOver.js'

const LANGUAGE_LABELS: Record<string, string> = {
  typescript: 'TypeScript',
  typescriptreact: 'TypeScript',
  javascript: 'JavaScript',
  javascriptreact: 'JavaScript',
  python: 'Python',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  gdscript: 'GDScript',
  html: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  json: 'JSON',
  jsonc: 'JSON',
  yaml: 'YAML',
  rust: 'Rust',
  go: 'Go',
  java: 'Java',
  kotlin: 'Kotlin',
  swift: 'Swift',
  ruby: 'Ruby',
  php: 'PHP',
  lua: 'Lua',
  shellscript: 'shell',
  markdown: 'Markdown',
  terraform: 'Terraform',
  dockerfile: 'Dockerfile',
  elixir: 'Elixir',
  vue: 'Vue',
  svelte: 'Svelte',
  astro: 'Astro',
  zig: 'Zig',
}

const TS_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])

function languageLabel(id: string | undefined): string {
  if (id === undefined || id === '') return 'this'
  return LANGUAGE_LABELS[id] ?? id
}

function serverLanguage(server: Pick<LSPServerInstance, 'config'>, path: string): string {
  const ext = extname(path).toLowerCase()
  const map = server.config.extensionToLanguage as Record<string, string>
  for (const [key, language] of Object.entries(map)) {
    if (key.toLowerCase() === ext) return languageLabel(language)
  }
  const first = Object.values(map)[0]
  return languageLabel(first)
}

export function serverTitle(server: Pick<LSPServerInstance, 'name' | 'config'>, path: string): string {
  return `the ${serverLanguage(server, path)} language server (${server.name})`
}

function typecheckCommand(cwd: string): string {
  try {
    const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
    const script = pkg.scripts ?? {}
    const name = ['typecheck', 'type-check', 'check-types', 'tsc'].find(candidate => typeof script[candidate] === 'string')
    if (name !== undefined) {
      const runner = existsSync(join(cwd, 'bun.lock')) || existsSync(join(cwd, 'bun.lockb')) ? 'bun run' : 'npm run'
      return `${runner} ${name}`
    }
  } catch (error) {
    passedOver(error)
    return 'npx tsc --noEmit'
  }
  return 'npx tsc --noEmit'
}

function secondsOf(ms: number): string {
  return formatSecondsShort(ms, { space: true, hideTrailingZeros: ms % 1000 === 0 })
}

function mentionsMissingTypescript(message: string): boolean {
  return /typescript/i.test(message) && /no resolvable|not found|cannot find|does not exist|missing/i.test(message)
}

export function startFailureCause(serverName: string, error: unknown): string {
  const raw = (error instanceof Error ? error.message : String(error)).trim()
  const timeout = /did not initialize within (\d+)ms/.exec(raw)
  if (timeout) return `did not start within ${secondsOf(Number(timeout[1]))}`
  const repeated = /did not start \((\d+) attempts? this session\): (.*)$/s.exec(raw)
  if (repeated) return repeated[2]!.trim()
  const stripped = raw.replace(new RegExp(`^LSP server ${serverName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} `), '')
  return stripped.replace(/^failed to start:?\s*/i, '').replace(/^crashed/, 'exited').trim()
}

export function missingRustAnalyzerComponent(cause: string): boolean {
  return /Unknown binary ['"]rust-analyzer['"] in (?:official )?toolchain/i.test(cause)
}

export function remedyForLanguageServer(server: Pick<LSPServerInstance, 'name' | 'config'>, path: string, cause: string, cwd: string): string {
  const language = serverLanguage(server, path)
  if (language === 'Rust' && missingRustAnalyzerComponent(cause)) return 'install the Rust component with rustup component add rust-analyzer'
  if (language === 'TypeScript' || language === 'JavaScript') {
    const typecheck = typecheckCommand(cwd)
    if (mentionsMissingTypescript(cause)) {
      return `install typescript in the project (npm install -D typescript), or check the files with ${typecheck}`
    }
    return `check the files with ${typecheck}; LspRead serverStatus shows the server's state`
  }
  return `check the files with the project's own ${language} tooling; LspRead serverStatus shows the server's state`
}

export function unclaimedCause(extension: string, cwd: string): { cause: string; remedy: string } {
  if (TS_EXTENSIONS.has(extension)) {
    const typecheck = typecheckCommand(cwd)
    try {
      const { probeBuiltinTsServer } = require('./builtinServers.js') as typeof import('./builtinServers.js')
      const probe = probeBuiltinTsServer()
      if (probe.available) {
        return {
          cause: 'the TypeScript language server was not configured when this session started (typescript resolves now)',
          remedy: `start a new session to use it, or check the files with ${typecheck}`,
        }
      }
      return {
        cause: probe.reason ?? `no typescript found from ${cwd} and none beside the bundle`,
        remedy: `install typescript in the project (npm install -D typescript), or check the files with ${typecheck}`,
      }
    } catch {
      return {
        cause: `no typescript found from ${cwd} and none beside the bundle`,
        remedy: `install typescript in the project (npm install -D typescript), or check the files with ${typecheck}`,
      }
    }
  }
  return { cause: `no language server in this session claims '${extension}' files`, remedy: '' }
}

export const LSP_ONE_LINE_MAX = 160

export function retryTimeWords(retryAt: number, now = lspLedgerNow()): string {
  const date = new Date(retryAt)
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(value => String(value).padStart(2, '0')).join(':')
  return `${time} (in ${Math.max(0, Math.ceil((retryAt - now) / 1000))} s)`
}

export function lspStartFailureWords(error: LspStartFailure, title: string, remedy: string, attempted: string): string {
  if (missingRustAnalyzerComponent(error.lspCause)) return attempted
  const when = retryTimeWords(error.retryAt ?? lspLedgerNow())
  if (error.refused) {
    return `Not tried: ${title} did not start ${error.attempts} time${error.attempts === 1 ? '' : 's'} in a row — ${error.lspCause}. It will be started again on the first call after ${when}, or at once after the operator runs /extensions reload.${remedy ? ` What helps: ${remedy}.` : ''}`
  }
  return `${attempted} It will be started again on the first call after ${when}.`
}