#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { enableConfigs } = await import('../../../src/platform/settings/config.ts')
enableConfigs()
const files = await import('../../../src/tools/copyedit/engines/local/files.ts')
const { HUMANIZER_RECIPE, GOHUMANIZE_RECIPE } = await import('../../../src/tools/copyedit/engines/local/recipes.ts')
type LocalRow = import('../../../src/tools/copyedit/engine.ts').CopyeditLocalRow
type Step = { op: 'bank' } | { op: 'state' | 'install' | 'place' | 'spoil' | 'sums'; row: string }

const made = (id: string, repo: string, file: string, recipe: LocalRow['recipe']): LocalRow & { data: Buffer } => {
  const data = Buffer.from(`GGUF fixture weights for ${id}`)
  return { kind: 'local', id, label: `Fixture ${id}`, group: 'humanizer', repo, revision: 'a'.repeat(40), file, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), cacheBytes: 0, recipe, data }
}
const rows = [made('a', 'fixture/humanizer', 'humanizer-a.gguf', HUMANIZER_RECIPE), made('b', 'fixture/humanizer', 'humanizer-b.gguf', HUMANIZER_RECIPE), made('c', 'fixture/light', 'gguf/light-c.gguf', GOHUMANIZE_RECIPE)]
const rowOf = (id: string): LocalRow & { data: Buffer } => rows.find(row => row.id === id)!
let downloads = 0
const runner = {
  tunnel() {
    throw new Error('no tunnel')
  },
  async run(_command: string, args: string[]) {
    downloads++
    const script = args.join(' ')
    const row = rows.find(candidate => script.includes(candidate.file))
    if (row === undefined || !script.includes(row.revision) || !script.includes(row.repo)) throw new Error(`the download command names no pinned file: ${script.slice(0, 200)}`)
    const target = join(files.copyeditFilePath(row, files.copyeditBank()))
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, row.data)
    return ''
  },
}
const out: unknown[] = []
for (const step of JSON.parse(process.argv[2]!) as Step[]) {
  const bank = files.copyeditBank()
  if (step.op === 'bank') {
    out.push(bank)
    continue
  }
  const row = rowOf(step.row)
  const path = files.copyeditFilePath(row, bank)
  if (step.op === 'state') out.push(files.copyeditFileState(row, bank))
  if (step.op === 'place' || step.op === 'spoil') {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, step.op === 'place' ? row.data : Buffer.from(row.data.toString('latin1').toUpperCase(), 'latin1'))
    out.push(path)
  }
  if (step.op === 'sums') out.push(readFileSync(join(bank, row.repo.replaceAll('/', '--'), 'SHA256SUMS'), 'utf8'))
  if (step.op === 'install') {
    const before = downloads
    try {
      await files.installCopyeditFile(row, bank, { signal: new AbortController().signal, runner: runner as never })
      out.push({ ok: true, downloads: downloads - before })
    } catch (error) {
      out.push({ ok: false, downloads: downloads - before, words: error instanceof Error ? error.message : String(error) })
    }
  }
}
console.log('\nRESULT ' + JSON.stringify(out))
