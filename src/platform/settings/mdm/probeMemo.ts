import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getMercuryHome } from '../../environment/envUtils.js'
import type { RawReadResult } from './rawRead.js'
import { passedOver } from '../../errors/passedOver.js'

interface MdmProbeMemoV1 {
  schema: 1
  present: boolean
  checkedAt: number
}

function mdmProbeMemoPath(): string {
  return join(getMercuryHome(), 'mdm-probe.json')
}

function readMdmProbeMemo(): MdmProbeMemoV1 | null {
  try {
    const raw = JSON.parse(readFileSync(mdmProbeMemoPath(), 'utf8')) as Partial<MdmProbeMemoV1> | null
    if (!raw || raw.schema !== 1 || typeof raw.present !== 'boolean' || typeof raw.checkedAt !== 'number') return null
    return { schema: 1, present: raw.present, checkedAt: raw.checkedAt }
  } catch (error) {
    passedOver(error)
    return null
  }
}

function writeMdmProbeMemo(present: boolean): void {
  try {
    const path = mdmProbeMemoPath()
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${JSON.stringify({ schema: 1, present, checkedAt: Date.now() } satisfies MdmProbeMemoV1)}\n`)
  } catch (error) {
    passedOver(error)
  }
}

export function recordMdmProbeOutcome(raw: RawReadResult): void {
  if (process.platform !== 'win32') return
  const present = raw.hklmStdout !== null || raw.hkcuStdout !== null
  if (readMdmProbeMemo()?.present === present) return
  writeMdmProbeMemo(present)
}

export function mdmBootAwaitsRawRead(): boolean {
  if (process.platform !== 'win32') return true
  const memo = readMdmProbeMemo()
  return memo === null || memo.present !== false
}
