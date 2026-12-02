import { receiptsFor } from '../../tools/engines/change-transaction/receipts.js'
import { evidenceFor } from '../../engine/runtime-kernel/evidencePlane.js'
import { processOwnerForLane } from '../../engine/run-owner/resolveOwner.js'
import { evidenceRecordsFor } from '../../platform/verification/verificationState.js'
import { renderCrewPayloads, withoutRecordHeads, type CrewPayload } from '../payloads/contracts.js'
import { CREWMATE_ENVELOPE_VERSION, type CrewmateResultEnvelope, type DeclaredOutcome, type EnvelopeCheck } from './contracts.js'
import { observedPayloadsOf } from './observe.js'
import type { ToolPermissionContext } from '../../tools/kit/tool.js'

const SUMMARY_CLIP = 500
const DECLARED_SUMMARY_CLIP = 2000
const DECLARED_ITEMS = 20
const DECLARED_ITEM_CLIP = 500
const DECLARED_CHECK_CLIP = 200

export interface NormalizeInput {
  agentId: string
  agentType?: string
  status: 'completed' | 'failed' | 'stopped' | 'paused'
  finalText: string
  declared?: DeclaredOutcome
  usage?: { totalTokens?: number; toolUseCount?: number; durationMs?: number }
  permission?: ToolPermissionContext
}

export function proseForCaller(prose: string): string {
  return withoutRecordHeads(prose).replace(/<(\/?)envelope\b/g, '<$1(prose) envelope')
}

const said = (text: string, clip: number): string => {
  const collapsed = proseForCaller(text.replace(/\s+/g, ' ').trim())
  return collapsed.length > clip ? `${collapsed.slice(0, clip)}…` : collapsed
}
const saidEach = (items: readonly string[] | undefined, clip: number): string[] => (items ?? []).slice(0, DECLARED_ITEMS).map(item => said(item, clip)).filter(item => item !== '')

function testCheckOf(name: string, payloads: readonly CrewPayload[]): EnvelopeCheck | null {
  const wanted = name.toLowerCase()
  const runs = payloads.filter((payload): payload is CrewPayload<'test_results'> => payload.kind === 'test_results')
  const run = runs.find(candidate => wanted.includes(candidate.framework.toLowerCase())) ?? (/\btests?\b/.test(wanted) ? runs[0] : undefined)
  if (run === undefined) return null
  const record = `mercury://test/run/${run.runId}`
  const counts = `${run.passed} passed, ${run.failed} failed, ${run.skipped} skipped${run.errored ? `, ${run.errored} errored` : ''}`
  if (run.failed > 0 || (run.errored ?? 0) > 0) return { name, state: 'failed', origin: 'observed', detail: counts, record }
  if (run.verdict !== undefined || run.passed === 0) return { name, state: 'skipped', origin: 'observed', detail: `${run.verdict ?? 'no test ran'}: ${counts}`, record }
  return run.exitCode === 0 || run.exitCode === undefined ? { name, state: 'observed', origin: 'observed', detail: counts, record } : { name, state: 'failed', origin: 'observed', detail: `exit ${run.exitCode ?? 'none'}: ${counts}`, record }
}

function reconciledChecks(declared: readonly string[], owner: ReturnType<typeof processOwnerForLane>, payloads: readonly CrewPayload[]): EnvelopeCheck[] {
  const evidence = evidenceRecordsFor(owner)
  const checks: EnvelopeCheck[] = []
  const matched = new Set<number>()
  for (const name of declared) {
    const idx = evidence.findIndex((r, i) => !matched.has(i) && (r.command.includes(name) || r.coverage.includes(name)))
    if (idx !== -1) {
      matched.add(idx)
      const r = evidence[idx]!
      checks.push({ name, state: r.ok ? 'observed' : 'failed', origin: 'observed', detail: r.coverage })
      continue
    }
    checks.push(testCheckOf(name, payloads) ?? { name, state: 'unknown', origin: 'declared', detail: 'declared but not observed' })
  }
  evidence.forEach((r, i) => {
    if (!matched.has(i)) checks.push({ name: r.coverage, state: r.ok ? 'observed' : 'failed', origin: 'observed', detail: r.command.slice(0, 120) })
  })
  return checks
}

export async function buildCrewmateResultEnvelope(input: NormalizeInput): Promise<CrewmateResultEnvelope> {
  const owner = processOwnerForLane(input.agentId)
  const receipts = receiptsFor(owner)
  const changedPaths = [...new Set(receipts.filter(r => r.effect.outcome === 'succeeded').flatMap(r => r.effect.changedPaths))]
  const failedAttempts = receipts.filter(r => r.effect.outcome === 'failed' || r.effect.outcome === 'indeterminate').length
  const declared = input.declared
  const saidText = [input.finalText, declared?.summary ?? '', ...(declared?.findings ?? []), ...(declared?.unresolved ?? []), declared?.recommendedNextAction ?? ''].filter(Boolean).join('\n')
  const payloads = await observedPayloadsOf(input.agentId, { text: saidText, ...(input.permission === undefined ? {} : { permission: input.permission }) })
  const summary = declared?.summary === undefined ? '' : said(declared.summary, DECLARED_SUMMARY_CLIP)
  const next = declared?.recommendedNextAction === undefined ? '' : said(declared.recommendedNextAction, DECLARED_ITEM_CLIP)
  const refs = evidenceFor(owner).filter(r => r.origin === 'observed' && r.state === 'present').slice(-16).map(r => `mercury://evidence/${r.id}`)
  return {
    version: CREWMATE_ENVELOPE_VERSION,
    agentId: input.agentId,
    ...(input.agentType ? { agentType: input.agentType } : {}),
    status: input.status,
    summary: summary !== '' ? summary : said(input.finalText, SUMMARY_CLIP) || '(no output)',
    findings: saidEach(declared?.findings, DECLARED_ITEM_CLIP),
    changedPaths,
    failedAttempts,
    checks: reconciledChecks(saidEach(declared?.checks, DECLARED_CHECK_CLIP), owner, payloads),
    unresolved: saidEach(declared?.unresolved, DECLARED_ITEM_CLIP),
    ...(next !== '' ? { recommendedNextAction: next } : {}),
    ...(input.usage ? { usage: input.usage } : {}),
    fullOutputRef: `mercury://agent/${input.agentId}`,
    ...(refs.length > 0 ? { evidenceRefs: refs } : {}),
    payloads,
  }
}

const checkWords = (check: EnvelopeCheck): string => (check.origin === 'declared' ? `${check.name}:declared, no record` : `${check.name}:${check.state}`)

export function formatEnvelopeBlock(envelope: CrewmateResultEnvelope): string {
  const lines: string[] = [
    `<envelope v="${envelope.version}" status="${envelope.status}">`,
    `summary: ${envelope.summary}`,
  ]
  if (envelope.findings.length > 0) {
    lines.push(`findings: ${envelope.findings.map(f => `· ${f}`).join(' ')}`)
  }
  lines.push(
    envelope.changedPaths.length > 0
      ? `changed (observed): ${envelope.changedPaths.slice(0, 20).join(', ')}${envelope.changedPaths.length > 20 ? ` (+${envelope.changedPaths.length - 20} more)` : ''}`
      : 'changed (observed): none',
  )
  if (envelope.failedAttempts > 0) {
    lines.push(`failed/indeterminate attempts (observed): ${envelope.failedAttempts}`)
  }
  if (envelope.checks.length > 0) {
    lines.push(`checks: ${envelope.checks.map(checkWords).join(' · ')}`)
  }
  if (envelope.unresolved.length > 0) {
    lines.push(`unresolved: ${envelope.unresolved.map(u => `· ${u}`).join(' ')}`)
  }
  if (envelope.recommendedNextAction) {
    lines.push(`next: ${envelope.recommendedNextAction}`)
  }
  if (envelope.payloads.length > 0) {
    lines.push(renderCrewPayloads(envelope.payloads))
  }
  lines.push(
    `full output: ${envelope.fullOutputRef} · final report: Inspect ${envelope.fullOutputRef}?child=report`,
    '</envelope>',
  )
  return lines.join('\n')
}
