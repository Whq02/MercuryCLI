#!/usr/bin/env bun
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { builtDist, fixtureCli } from '../lib/builtProduct.ts'
import { copyInstalledBuild } from '../lib/copyInstalledBuild.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'

const WHERE = 'the Document tool is src/tools/document/DocumentTool.ts with create.ts and inspect.ts beside it; the document libraries and their licences are vendored by scripts/vendor/documentLibraries.ts; rebuild with bun run build.ts after a change'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}

const blocks = [{ kind: 'heading', text: 'Artifact fixture', level: 1 }, { kind: 'paragraph', text: 'Seven ships before breakfast.' }]
const outputs = { docx: 'report.docx', pdf: 'report.pdf', xlsx: 'evidence.xlsx', pptx: 'deck.pptx' } as const
const create = (output: string, extra: Record<string, unknown>): ScriptedTurn => ({ kind: 'tool_use', name: 'Document', input: { op: 'create', output, ...extra } })
const inspect = (source: string): ScriptedTurn => ({ kind: 'tool_use', name: 'Document', input: { op: 'inspect', source } })
const turns: ScriptedTurn[] = [
  create(outputs.docx, { blocks }),
  create(outputs.pdf, { blocks }),
  create(outputs.xlsx, { sheets: [{ name: 'Evidence', rows: [['ship', 'hour'], ['first', 6]] }] }),
  create(outputs.pptx, { blocks }),
  inspect(outputs.docx),
  inspect(outputs.pdf),
  inspect(outputs.xlsx),
  inspect(outputs.pptx),
  { kind: 'text', text: 'Four documents made and read back.' },
]

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'document-artifact-')))
try {
  console.log('the Document tool of a build copied outside the checkout makes and reads back each format')
  const copied = copyInstalledBuild(dirname(builtDist()), join(scratch, 'build'), 'document-artifact')
  process.env.MERCURY_PROOF_DIST = join(copied, 'mercury.mjs')
  const licences = join(copied, 'vendor', 'document-libs', 'licences')
  const licensed = readdirSync(licences).filter(name => existsSync(join(licences, name, 'LICENSE')))
  check('the build carries a licence file for each document library it bundles', licensed.length >= 7 && licensed.some(name => name.startsWith('docx@')) && licensed.some(name => name.startsWith('exceljs@')), licensed.join(', '))

  const run = await fixtureCli(turns, ['run', 'Make the four documents and read them back.', '--format', 'rows', '--allowed-tools', 'Document'], { timeoutMs: 60_000 })
  const results = run.stdout.split('\n').flatMap(line => {
    try {
      const row = JSON.parse(line) as { type?: string; status?: string; output?: unknown }
      return row.type === 'tool_result' ? [{ status: row.status ?? '', output: typeof row.output === 'string' ? row.output : JSON.stringify(row.output) }] : []
    } catch {
      return []
    }
  })
  check('the run ends 0 with every Document call answered', run.status === 0 && results.length === 8, `rc=${run.status} results=${results.length} ${run.stderr.slice(-400)}`)
  const made = results.slice(0, 4)
  check('each create call succeeds', made.every(result => result.status !== 'error'), JSON.stringify(made))
  type Read = { detail?: { format?: string; pages?: number | null; wordCount?: number | null; outline?: Array<{ title?: string }>; tables?: Array<{ name?: string; rows?: number; columns?: number }> } }
  const read = results.slice(4).map(result => {
    try {
      return { text: result.output, detail: (JSON.parse(result.output) as Read).detail ?? {} }
    } catch {
      return { text: result.output, detail: {} as NonNullable<Read['detail']> }
    }
  })
  const [docx, pdf, xlsx, pptx] = read
  check('the DOCX reads back with its heading and its six words', docx?.detail.format === 'docx' && docx.detail.outline?.[0]?.title === 'Artifact fixture' && docx.detail.wordCount === 6, docx?.text ?? '')
  check('the PDF reads back as one page of six words', pdf?.detail.format === 'pdf' && pdf.detail.pages === 1 && pdf.detail.wordCount === 6, pdf?.text ?? '')
  check('the XLSX reads back with its Evidence sheet of two rows and two columns', xlsx?.detail.format === 'xlsx' && xlsx.detail.tables?.[0]?.name === 'Evidence' && xlsx.detail.tables[0].rows === 2 && xlsx.detail.tables[0].columns === 2, xlsx?.text ?? '')
  check('the PPTX reads back as one slide of six words', pptx?.detail.format === 'pptx' && pptx.detail.pages === 1 && pptx.detail.wordCount === 6, pptx?.text ?? '')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nprove-slow-artifact: ALL HOLD' : `\nprove-slow-artifact: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
