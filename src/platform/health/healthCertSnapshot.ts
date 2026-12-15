import { readFileSync } from 'node:fs'
import { chipFromLastCert, decodeLastCertSummary, type CertChip } from './healthCertCore.js'
import { healthCertEnabled, lastCertPath } from './healthReport.js'
import { type Snapshot } from '../../screen/cockpit/types.js'
import { isENOENT } from '../errors/errors.js'

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if (isENOENT(error)) return null
    throw error
  }
}

export function healthCertSnapshot(): Snapshot<{ data: CertChip }> {
  const none: CertChip = {
    verdict: null,
    ageMs: null,
    ageLabel: 'never',
    stale: false,
  }
  try {
    if (!healthCertEnabled()) {
      return { state: 'off', reason: 'certificate surface gated off', source: 'health', data: none }
    }
    const summary = decodeLastCertSummary(readJson(lastCertPath()))
    const chip = chipFromLastCert(summary, Date.now())
    if (chip.verdict === null) {
      return {
        state: 'unavailable',
        reason: 'no certificate issued — run /health',
        source: 'health',
        data: chip,
      }
    }
    return { state: 'live', source: 'health', data: chip }
  } catch {
    return { state: 'unavailable', reason: 'certificate unreadable', source: 'health', data: none }
  }
}
