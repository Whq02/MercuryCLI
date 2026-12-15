
export type HealthStatus = 'ok' | 'warn' | 'fail' | 'stale' | 'unknown' | 'off' | 'info'

type CertVerdict = 'certified' | 'caution' | 'fault'

type RemedyClass = 'safe' | 'destructive'

export interface RemedyOutcome {
  ok: boolean
  note: string
}

interface HealthRemedy {
  plan: string
  class: RemedyClass
  apply: () => Promise<RemedyOutcome>
  verify: () => Promise<RemedyOutcome>
}

type HealthProbeKind = 'functional' | 'configuration'
type HealthDepth = 'fast' | 'deep'

export interface HealthCheck {
  id: string
  label: string
  status: HealthStatus
  evidence: string
  detail?: string
  fix?: string
  link?: string
  remedy?: HealthRemedy
  probe?: HealthProbeKind
  depth?: HealthDepth
  durationMs?: number
  evidenceAt?: number
}

export interface HealthSection {
  id: string
  title: string
  checks: HealthCheck[]
}

export interface CertHead {
  sha: string | null
  branch: string | null
  dirty: boolean | null
}

interface NodeRuntimeFacts {
  observed: string | null
  label: string
  range: string
  verdict: 'supported' | 'too-old' | 'unqualified-major' | 'prerelease' | 'invalid'
}

export interface HealthCertificate {
  verdict: CertVerdict
  sections: HealthSection[]
  ranAt: string
  head: CertHead
  version: string
  durationMs: number
  depth?: HealthDepth
  nodeRuntime?: NodeRuntimeFacts
}


export function verdictFromStatuses(statuses: readonly HealthStatus[]): CertVerdict {
  if (statuses.includes('fail')) return 'fault'
  if (statuses.some(s => s === 'warn' || s === 'stale' || s === 'unknown')) return 'caution'
  return 'certified'
}

export function flattenChecks(cert: Pick<HealthCertificate, 'sections'>): HealthCheck[] {
  return cert.sections.flatMap(s => s.checks)
}

export function filterCertificateToCheck<
  T extends Pick<HealthCertificate, 'sections' | 'verdict'>,
>(cert: T, checkId: string): T | null {
  const sections = cert.sections
    .map(section => ({ ...section, checks: section.checks.filter(c => c.id === checkId) }))
    .filter(section => section.checks.length > 0)
  if (sections.length === 0) return null
  return {
    ...cert,
    sections,
    verdict: verdictFromStatuses(sections.flatMap(s => s.checks.map(c => c.status))),
  }
}

export function countByStatus(checks: readonly HealthCheck[]): Record<HealthStatus, number> {
  const counts: Record<HealthStatus, number> = {
    ok: 0,
    warn: 0,
    fail: 0,
    stale: 0,
    unknown: 0,
    off: 0,
    info: 0,
  }
  for (const c of checks) counts[c.status]++
  return counts
}

export function isFixable(check: Pick<HealthCheck, 'status' | 'remedy'>): boolean {
  return (
    check.remedy !== undefined &&
    (check.status === 'fail' || check.status === 'warn' || check.status === 'stale')
  )
}

export function remedyPermitted(remedy: Pick<HealthRemedy, 'class'>, opts: { yes: boolean }): boolean {
  return remedy.class === 'safe' || opts.yes
}

const ACTION_SEVERITY: readonly HealthStatus[] = ['fail', 'stale', 'warn', 'unknown']

export function nextActions(
  checks: readonly HealthCheck[],
  max = 3,
): Array<Pick<HealthCheck, 'label' | 'fix' | 'status'>> {
  const ranked: HealthCheck[] = []
  for (const sev of ACTION_SEVERITY) {
    for (const c of checks) if (c.status === sev && c.fix) ranked.push(c)
  }
  return ranked.slice(0, max).map(({ label, fix, status }) => ({ label, fix, status }))
}


export function formatAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'clock skew'
  const s = Math.round(ms / 1000)
  if (s < 90) return `${s}s ago`
  const m = Math.round(s / 60)
  if (m < 90) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 36) return `${h}h ago`
  return `${Math.round(h / 24)}d ago`
}

export function sha7(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : '???????'
}


export interface LastCertSummary {
  verdict: CertVerdict
  ranAt: string
  head: CertHead
  version: string
  counts: Record<HealthStatus, number>
  attention: Array<{ id: string; label: string; status: HealthStatus; evidence: string; depth?: HealthDepth; ranAt?: string }>
  depth?: HealthDepth
}

const ATTENTION_ROWS_MAX = 12
const ATTENTION_SEVERITY: readonly HealthStatus[] = ['fail', 'stale', 'warn']

export function attentionRows(
  checks: readonly HealthCheck[],
): LastCertSummary['attention'] {
  const rows: LastCertSummary['attention'] = []
  for (const sev of ATTENTION_SEVERITY) {
    for (const c of checks) {
      if (c.status === sev) rows.push({ id: c.id, label: c.label, status: c.status, evidence: c.evidence, ...(c.depth !== undefined ? { depth: c.depth } : {}) })
    }
  }
  return rows.slice(0, ATTENTION_ROWS_MAX)
}

export function summarizeCert(cert: HealthCertificate): LastCertSummary {
  const checks = flattenChecks(cert)
  return {
    verdict: cert.verdict,
    ranAt: cert.ranAt,
    head: cert.head,
    version: cert.version,
    counts: countByStatus(checks),
    attention: attentionRows(checks),
    ...(cert.depth !== undefined ? { depth: cert.depth } : {}),
  }
}

const VERDICT_RANK: Record<CertVerdict, number> = { certified: 0, caution: 1, fault: 2 }

function worseVerdict(a: CertVerdict, b: CertVerdict): CertVerdict {
  return VERDICT_RANK[a] >= VERDICT_RANK[b] ? a : b
}

export function carryDeepReadings(
  fresh: LastCertSummary,
  previous: LastCertSummary | null,
  freshCheckIds: ReadonlySet<string>,
): LastCertSummary {
  if (fresh.depth === 'deep' || previous === null) return fresh
  const carried = previous.attention
    .filter(row => row.depth === 'deep' && !freshCheckIds.has(row.id))
    .map(row => ({ ...row, ranAt: row.ranAt ?? previous.ranAt }))
  if (carried.length === 0) return fresh
  const counts = { ...fresh.counts }
  for (const row of carried) counts[row.status]++
  const merged = [...fresh.attention, ...carried]
  const attention: LastCertSummary['attention'] = []
  for (const sev of ATTENTION_SEVERITY) for (const row of merged) if (row.status === sev) attention.push(row)
  return {
    ...fresh,
    verdict: worseVerdict(fresh.verdict, verdictFromStatuses(carried.map(row => row.status))),
    counts,
    attention: attention.slice(0, ATTENTION_ROWS_MAX),
  }
}

export function decodeLastCertSummary(raw: unknown): LastCertSummary | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (o.verdict !== 'certified' && o.verdict !== 'caution' && o.verdict !== 'fault') return null
  if (typeof o.ranAt !== 'string' || Number.isNaN(Date.parse(o.ranAt))) return null
  const head =
    o.head && typeof o.head === 'object'
      ? (o.head as Record<string, unknown>)
      : ({} as Record<string, unknown>)
  const counts =
    o.counts && typeof o.counts === 'object' ? (o.counts as Record<string, unknown>) : {}
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  const isStatus = (v: unknown): v is HealthStatus =>
    v === 'ok' || v === 'warn' || v === 'fail' || v === 'stale' || v === 'unknown' || v === 'off' || v === 'info'
  const attention = Array.isArray(o.attention)
    ? o.attention.flatMap(row => {
        const r = row as Record<string, unknown>
        return r &&
          typeof r === 'object' &&
          typeof r.id === 'string' &&
          typeof r.label === 'string' &&
          isStatus(r.status) &&
          typeof r.evidence === 'string'
          ? [{
              id: r.id,
              label: r.label,
              status: r.status,
              evidence: r.evidence,
              ...(r.depth === 'fast' || r.depth === 'deep' ? { depth: r.depth as HealthDepth } : {}),
              ...(typeof r.ranAt === 'string' && !Number.isNaN(Date.parse(r.ranAt)) ? { ranAt: r.ranAt } : {}),
            }]
          : []
      })
    : []
  return {
    ...(o.depth === 'fast' || o.depth === 'deep' ? { depth: o.depth as HealthDepth } : {}),
    verdict: o.verdict,
    ranAt: o.ranAt,
    head: {
      sha: typeof head.sha === 'string' ? head.sha : null,
      branch: typeof head.branch === 'string' ? head.branch : null,
      dirty: typeof head.dirty === 'boolean' ? head.dirty : null,
    },
    version: typeof o.version === 'string' ? o.version : '?',
    counts: {
      ok: num(counts.ok),
      warn: num(counts.warn),
      fail: num(counts.fail),
      stale: num(counts.stale),
      unknown: num(counts.unknown),
      off: num(counts.off),
      info: num(counts.info),
    },
    attention,
  }
}

const CERT_CHIP_STALE_MS = 24 * 60 * 60 * 1000

export interface CertChip {
  verdict: CertVerdict | null
  ageMs: number | null
  ageLabel: string
  stale: boolean
}

export function chipFromLastCert(summary: LastCertSummary | null, nowMs: number): CertChip {
  if (summary === null) {
    return { verdict: null, ageMs: null, ageLabel: 'never', stale: false }
  }
  const ageMs = nowMs - Date.parse(summary.ranAt)
  return {
    verdict: summary.verdict,
    ageMs,
    ageLabel: formatAge(ageMs),
    stale: !Number.isFinite(ageMs) || ageMs < 0 || ageMs > CERT_CHIP_STALE_MS,
  }
}
