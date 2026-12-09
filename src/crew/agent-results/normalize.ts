import { CREW_FRAMES, proseForCaller } from '../../engine/message-shapes/crewFrames.js'
import { dirname, resolve } from 'node:path'
import { receiptsFor } from '../../tools/engines/change-transaction/receipts.js'
import { evidenceFor } from '../../engine/runtime-kernel/evidencePlane.js'
import { parseOwnerKey, type OwnerKey } from '../../engine/run-owner/ownerKey.js'
import { processOwnerForLane } from '../../engine/run-owner/resolveOwner.js'
import { findGitRoot } from '../../platform/git/gitRoot.js'
import { evidenceRecordsFor, type EvidenceRecord } from '../../platform/verification/verificationState.js'
import { renderCrewPayloads, type CrewPayload } from '../payloads/contracts.js'
import { repositoryPath } from '../payloads/observed.js'
import { CREWMATE_ENVELOPE_VERSION, type CrewmateResultEnvelope, type DeclaredOutcome, type EnvelopeCheck } from './contracts.js'
import { observedPayloadsOf } from './observe.js'
import { testRunStanding, testRunTakenAt } from './observedLedger.js'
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

const said = (text: string, clip: number): string => {
  const collapsed = proseForCaller(text.replace(/\s+/g, ' ').trim())
  return collapsed.length > clip ? `${collapsed.slice(0, clip)}…` : collapsed
}
const saidEach = (items: readonly string[] | undefined, clip: number): string[] => (items ?? []).slice(0, DECLARED_ITEMS).map(item => said(item, clip)).filter(item => item !== '')

type Passed = (name: string, takenAt: number | undefined, detail: string, record?: string) => EnvelopeCheck

function writtenAfter(owner: OwnerKey, takenAt: number): string[] {
  const workspace = parseOwnerKey(owner).workspace
  const written = new Set<string>()
  for (const receipt of receiptsFor(owner)) {
    if (receipt.effect.outcome !== 'succeeded' || receipt.completedAt <= takenAt) continue
    for (const changed of receipt.effect.changedPaths) {
      const absolute = resolve(changed)
      const path = repositoryPath(findGitRoot(dirname(absolute)) ?? workspace, absolute)
      if (path !== null) written.add(path)
    }
  }
  return [...written]
}

function passedOn(owner: OwnerKey): Passed {
  return (name, takenAt, detail, record) => {
    const written = takenAt === undefined ? [] : writtenAfter(owner, takenAt)
    const standing = written.length === 0
    return {
      name,
      state: standing ? 'observed' : 'stale',
      origin: 'observed',
      detail: standing ? detail : `written after it passed: ${written.slice(0, 3).join(', ')}${written.length > 3 ? ` +${written.length - 3}` : ''}`,
      ...(record === undefined ? {} : { record }),
    }
  }
}

function testCheckOf(name: string, payloads: readonly CrewPayload[], owner: OwnerKey, passed: Passed): EnvelopeCheck | null {
  const wanted = name.toLowerCase()
  const runs = payloads.filter((payload): payload is CrewPayload<'test_results'> => payload.kind === 'test_results')
  const named = runs.filter(candidate => wanted.includes(candidate.framework.toLowerCase()))
  const matching = named.length > 0 ? named : /\btests?\b/.test(wanted) ? runs : []
  const run = matching.find(candidate => testRunStanding(candidate) !== 'passed') ?? matching[0]
  if (run === undefined) return null
  const record = `mercury://test/run/${run.runId}`
  const counts = `${run.passed} passed, ${run.failed} failed, ${run.skipped} skipped${run.errored ? `, ${run.errored} errored` : ''}`
  const standing = testRunStanding(run)
  if (standing === 'passed') return passed(name, testRunTakenAt(owner, run.runId), counts, record)
  if (standing === 'skipped') return { name, state: 'skipped', origin: 'observed', detail: `${run.verdict ?? 'no test ran'}: ${counts}`, record }
  return { name, state: 'failed', origin: 'observed', detail: run.failed > 0 || (run.errored ?? 0) > 0 ? counts : `exit ${run.exitCode ?? 'none'}: ${counts}`, record }
}

function latestOfEachCommand(owner: OwnerKey): EvidenceRecord[] {
  const latest = new Map<string, EvidenceRecord>()
  for (const record of evidenceRecordsFor(owner)) {
    latest.delete(record.command)
    latest.set(record.command, record)
  }
  return [...latest.values()]
}

function reconciledChecks(declared: readonly string[], owner: OwnerKey, payloads: readonly CrewPayload[]): EnvelopeCheck[] {
  const evidence = latestOfEachCommand(owner)
  const passed = passedOn(owner)
  const checks: EnvelopeCheck[] = []
  const matched = new Set<number>()
  for (const name of declared) {
    const idx = evidence.findIndex((r, i) => !matched.has(i) && (r.command.includes(name) || r.coverage.includes(name)))
    if (idx !== -1) {
      matched.add(idx)
      const r = evidence[idx]!
      checks.push(r.ok ? passed(name, r.startedAt ?? r.ranAt, r.coverage) : { name, state: 'failed', origin: 'observed', detail: r.coverage })
      continue
    }
    checks.push(testCheckOf(name, payloads, owner, passed) ?? { name, state: 'unknown', origin: 'declared', detail: 'declared but not observed' })
  }
  evidence.forEach((r, i) => {
    if (matched.has(i)) return
    checks.push(r.ok ? passed(r.coverage, r.startedAt ?? r.ranAt, r.command.slice(0, 120)) : { name: r.coverage, state: 'failed', origin: 'observed', detail: r.command.slice(0, 120) })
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

function checkWords(check: EnvelopeCheck): string {
  if (check.origin === 'declared') return `${check.name}:declared, no record`
  return check.state === 'stale' && check.detail !== undefined ? `${check.name}:stale, ${check.detail}` : `${check.name}:${check.state}`
}

export function formatEnvelopeBlock(envelope: CrewmateResultEnvelope): string {
  const lines: string[] = [
    `<${CREW_FRAMES.tags.envelope} v="${envelope.version}" status="${envelope.status}">`,
    proseForCaller(`summary: ${envelope.summary}`),
  ]
  if (envelope.findings.length > 0) {
    lines.push(proseForCaller(`findings: ${envelope.findings.map(f => `· ${f}`).join(' ')}`))
  }
  lines.push(
    envelope.changedPaths.length > 0
      ? proseForCaller(`changed (observed): ${envelope.changedPaths.slice(0, 20).join(', ')}${envelope.changedPaths.length > 20 ? ` (+${envelope.changedPaths.length - 20} more)` : ''}`)
      : 'changed (observed): none',
  )
  if (envelope.failedAttempts > 0) {
    lines.push(`failed/indeterminate attempts (observed): ${envelope.failedAttempts}`)
  }
  if (envelope.checks.length > 0) {
    lines.push(proseForCaller(`checks: ${envelope.checks.map(checkWords).join(' · ')}`))
  }
  if (envelope.unresolved.length > 0) {
    lines.push(proseForCaller(`unresolved: ${envelope.unresolved.map(u => `· ${u}`).join(' ')}`))
  }
  if (envelope.recommendedNextAction) {
    lines.push(proseForCaller(`next: ${envelope.recommendedNextAction}`))
  }
  if (envelope.payloads.length > 0) {
    lines.push(renderCrewPayloads(envelope.payloads))
  }
  lines.push(
    `full output: ${envelope.fullOutputRef} · final report: Inspect ${envelope.fullOutputRef}?child=report`,
    `</${CREW_FRAMES.tags.envelope}>`,
  )
  return lines.join('\n')
}
