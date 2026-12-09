import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { cutForModel, readFileCall } from '../../platform/text/cutOutput.js'
import { getToolResultsDir } from '../../engine/tool-dispatch/toolResultStorage.js'

const HOOK_CONTEXT_CAP_CHARS = 24_000
const HEAD_SHARE = 0.7

interface BoundedHookContext {
  text: string
  truncated: boolean
  omittedChars: number
  spilledTo?: string
}

function shapeBoundedContext(
  text: string,
  cap: number,
  spill: { path?: string; error?: string },
): BoundedHookContext {
  if (text.length <= cap) return { text, truncated: false, omittedChars: 0 }
  const totalBytes = Buffer.byteLength(text, 'utf8')
  const cut = cutForModel(text, {
    maxChars: cap,
    headShare: HEAD_SHARE,
    noun: 'hook output',
    road: spill.path === undefined ? undefined : info => readFileCall(spill.path!, { bytes: totalBytes, offset: info.headLines + 1 }),
    note: spill.path === undefined && spill.error ? `could not be saved: ${spill.error}` : undefined,
  })
  return {
    text: cut.text,
    truncated: cut.cut,
    omittedChars: cut.omittedChars,
    ...(spill.path !== undefined ? { spilledTo: spill.path } : {}),
  }
}

function spillSeamContext(text: string, fileLabel: string): { path?: string; error?: string } {
  try {
    const dir = getToolResultsDir()
    mkdirSync(dir, { recursive: true })
    const digest = createHash('sha1').update(text).digest('hex').slice(0, 12)
    const safeLabel = fileLabel.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 40) || 'seam'
    const path = join(dir, `${safeLabel}-${digest}.txt`)
    writeFileSync(path, text, 'utf8')
    return { path }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

export function boundSeamContext(text: string | null | undefined, fileLabel: string, cap: number = HOOK_CONTEXT_CAP_CHARS): BoundedHookContext {
  const whole = text ?? ''
  if (whole.length <= cap) return { text: whole, truncated: false, omittedChars: 0 }
  return shapeBoundedContext(whole, cap, spillSeamContext(whole, fileLabel))
}

export function boundHookContext(text: string | null | undefined, label: string, cap: number = HOOK_CONTEXT_CAP_CHARS): BoundedHookContext {
  return boundSeamContext(text, `hook-${label}`, cap)
}
