import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runToolCardDump } from './dump-tool-cards.ts'

test('dump-tool-cards covers all declared tools and screen wrappers with 0 errors', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'tool-cards-cov-'))
  try {
    const result = await runToolCardDump({ outDir })
    if (result.errorCount > 0) console.error('FATAL:', result.fatalErrors)
    expect(result.errorCount).toBe(0)
    expect(result.toolCount).toBeGreaterThanOrEqual(77)
  } finally {
    rmSync(outDir, { recursive: true, force: true })
  }
}, 120_000)
