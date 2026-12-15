import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..', '..')
const OXLINT_BIN = join(REPO, 'node_modules', '.bin', 'oxlint')
const CONFIG_PATH = join(import.meta.dirname, 'oxlint.json')

type OxlintDiag = {
  code?: string
  filename?: string
  message?: string
  labels?: { span?: { line: number; column: number } }[]
  help?: string
}

type OxlintRun = { status: number; diagnostics: OxlintDiag[]; files: number; ms: number }

function runOxlint(configPath: string, targets: string[]): OxlintRun {
  const t0 = performance.now()
  const r = spawnSync(
    OXLINT_BIN,
    ['-c', configPath, '--disable-nested-config', '--ignore-pattern', 'src/integrations/extensions/bundled/**', '--format', 'json', ...targets],
    { cwd: REPO, encoding: 'utf8', timeout: 60_000 },
  )
  const ms = Math.round(performance.now() - t0)
  if (r.error) throw r.error
  if (r.stderr) process.stderr.write(r.stderr)
  let parsed: { diagnostics: OxlintDiag[]; number_of_files: number }
  try {
    parsed = JSON.parse(r.stdout)
  } catch {
    throw new Error(`oxlint returned no JSON (rc=${r.status}): ${r.stdout}`)
  }
  if (!Array.isArray(parsed.diagnostics) || !(parsed.number_of_files > 0)) {
    throw new Error(`oxlint returned no file results: ${r.stdout}`)
  }
  return { status: r.status ?? 1, diagnostics: parsed.diagnostics, files: parsed.number_of_files, ms }
}

if (import.meta.main) {
  const result = runOxlint(CONFIG_PATH, ['src'])
  for (const d of result.diagnostics) {
    const span = d.labels?.[0]?.span
    const location = span ? `:${span.line}:${span.column}` : ''
    console.error(`${d.filename}${location} ${d.code ?? ''} ${d.message}`)
    if (d.help) console.error(`  ${d.help}`)
  }
  console.log(`oxlint src/ — ${result.files} files, ${result.diagnostics.length} diagnostics (${result.ms} ms, rc=${result.status})`)
  if (result.status !== 0 || result.diagnostics.length !== 0) process.exitCode = 1
}
