
import { readFileSync } from 'node:fs'
import { decodeLastCertSummary } from '../../../platform/health/healthCertCore.js'
import { lastCertPath } from '../../../platform/health/healthReport.js'
import type {
  ParsedRef,
  ResourceAdapter,
  ResourceResult,
} from '../contracts.js'

export const healthAdapter: ResourceAdapter = {
  kind: 'health',
  describe: 'the last health certificate (mercury://health/cert)',
  async resolve(ref: ParsedRef): Promise<ResourceResult> {
    if (ref.id !== '' && ref.id !== 'cert' && ref.id !== 'box') {
      return {
        state: 'absent',
        note: 'health refs: mercury://health/cert (last certificate) · mercury://health/box (this box now: load, memory, the box lock)',
      }
    }
    if (ref.id === 'box') {
      const { boxLoadWords, boxLockStateWords, boxReading, refreshBoxReading } = await import('../../../platform/storage/boxLock.js')
      await refreshBoxReading()
      const reading = boxReading()
      const lockWords = reading.lock === null ? (reading.lockNote ?? 'no box lock directory is named') : `${reading.lock.dir}: ${boxLockStateWords(reading.lock)}`
      return {
        state: 'ok',
        resource: {
          ref: 'mercury://health/box',
          kind: 'health',
          title: 'the box now',
          summary: `${boxLoadWords(reading)} · lock: ${lockWords}`,
          mutable: true,
          structured: reading,
          text: [
            `load and memory: ${boxLoadWords(reading)}`,
            `box lock: ${lockWords}`,
            '',
            'A live reading of this machine; the session facts carry the same box row. Nothing here schedules or throttles.',
          ].join('\n'),
        },
      }
    }
    let summary
    try {
      summary = decodeLastCertSummary(JSON.parse(readFileSync(lastCertPath(), 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
        summary = null
      } else {
        throw error
      }
    }
    if (!summary) {
      return { state: 'absent', note: 'no certificate has been issued (run /health)' }
    }
    const counts = Object.entries(summary.counts)
      .filter(([, n]) => (n as number) > 0)
      .map(([k, n]) => `${k} ${n}`)
      .join(' · ')
    return {
      state: 'ok',
      resource: {
        ref: 'mercury://health/cert',
        kind: 'health',
        title: `certificate: ${summary.verdict}`,
        summary: `${summary.verdict} · issued ${summary.ranAt} @ ${summary.head.sha?.slice(0, 8) ?? '?'} · ${counts}`,
        version: `${summary.head.sha ?? '?'}-${summary.ranAt}`,
        mutable: false,
        structured: summary as unknown,
        text: [
          `verdict: ${summary.verdict}`,
          `issued: ${summary.ranAt}`,
          `head: ${summary.head.sha ?? '?'}${summary.head.dirty ? ' (dirty tree)' : ''}`,
          `counts: ${counts}`,
          '',
          'Re-run /health for live truth — this is the persisted summary the Helm chip reads.',
        ].join('\n'),
      },
    }
  },
}
