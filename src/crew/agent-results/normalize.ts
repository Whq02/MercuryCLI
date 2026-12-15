import { CREW_FRAMES, proseForCaller } from '../../engine/message-shapes/crewFrames.js'
import { dirname, resolve } from 'node:path'
import { receiptsFor } from '../../tools/engines/change-transaction/receipts.js'
import { evidenceFor } from '../../engine/runtime-kernel/evidencePlane.js'
import { parseOwnerKey, type OwnerKey } from '../../engine/run-owner/ownerKey.js'
import { processOwnerForLane } from '../../engine/run-owner/resolveOwner.js'
import { findGitRoot } from '../../platform/git/gitRoot.js'
import { classifyDeclaredCheck, evidenceRecordsFor, type EvidenceRecord } from '../../platform/verification/verificationState.js'
import {
  cutForModel,
  ENVELOPE_CHECK_CAP_CHARS,
  ENVELOPE_ITEM_CAP_CHARS,
  ENVELOPE_PROSE_SUMMARY_CAP_CHARS,
  ENVELOPE_SUMMARY_CAP_CHARS,
  formatCutMarker,
} from '../../platform/text/cutOutput.js'
import { renderCrewPayloads, type CrewPayload } from '../payloads/contracts.js'
import { repositoryPath } from '../payloads/observed.js'
import { CREWMATE_ENVELOPE_VERSION, type CrewmateResultEnvelope, type DeclaredOutcome, type EnvelopeCheck } from './contracts.js'
import { observedPayloadsOf } from './observe.js'
import { testRunStanding, testRunTakenAt } from './observedLedger.js'
import type { ToolPermissionContext } from '../../tools/kit/tool.js'

const DECLARED_ITEMS = 20

export interface NormalizeInput {
  agentId: string
  agentType?: string
  status: 'completed' | 'failed' | 'stopped' | 'paused'
  finalText: string
  declared?: DeclaredOutcome
  usage?: { totalTokens?: number; toolUseCount?: number; durationMs?: number }
  permission?: ToolPermissionContext
}

const said = (text: string, maxChars: number, noun?: string, road?: string): string => {
  const collapsed = proseForCaller(text.replace(/\s+/g, ' ').trim())
  if (collapsed === '') return ''
  return cutForModel(collapsed, { mode: 'line', maxChars, noun, road }).text
}

function saidList(
  items: readonly string[] | undefined,
  maxChars: number,
  noun: string,
  road: string,
): { kept: string[]; omitted: number } {
  const all = (items ?? []).map(item => proseForCaller(item.replace(/\s+/g, ' ').trim())).filter(item => item !== '')
  const kept = all.slice(0, DECLARED_ITEMS).map(item => cutForModel(item, { mode: 'line', maxChars, noun, road }).text)
  return { kept, omitted: Math.max(0, all.length - kept.length) }
}

function coreDeclaredCommand(name: string): string {
  return name
    .replace(/\s*\([^)]*\)\s*$/g, '')
    .replace(/\s+(?:—|--|-|:)\s+.*$/g, '')
    .trim()
}

function matchesEvidence(declaredName: string, record: EvidenceRecord): boolean {
  const rawLower = declaredName.toLowerCase()
  const cmdLower = record.command.toLowerCase()
  const covLower = record.coverage.toLowerCase()
  if (cmdLower.includes(rawLower) || covLower.includes(rawLower)) return true
  const core = coreDeclaredCommand(declaredName)
  const coreLower = core.toLowerCase()
  if (coreLower.length >= 3 && (cmdLower.includes(coreLower) || coreLower.includes(cmdLower) || covLower.includes(coreLower))) return true
  const classified = classifyDeclaredCheck(core)
  if (classified !== null && classified.coverage.toLowerCase() === covLower) return true
  return false
}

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
    const idx = evidence.findIndex((r, i) => !matched.has(i) && matchesEvidence(name, r))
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
    const cmdText = cutForModel(r.command, { mode: 'line', maxChars: 120 }).text
    checks.push(r.ok ? passed(r.coverage, r.startedAt ?? r.ranAt, cmdText) : { name: r.coverage, state: 'failed', origin: 'observed', detail: cmdText })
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
  const baseRef = `mercury://agent/${input.agentId}`
  const summaryRoad = `Inspect(ref: ${JSON.stringify(`${baseRef}/summary`)})`
  const reportRoad = `Inspect(ref: ${JSON.stringify(`${baseRef}?child=report`)})`
  const findingsRoad = `Inspect(ref: ${JSON.stringify(`${baseRef}/findings`)})`
  const unresolvedRoad = `Inspect(ref: ${JSON.stringify(`${baseRef}/unresolved`)})`
  const nextRoad = `Inspect(ref: ${JSON.stringify(`${baseRef}/recommendedNextAction`)})`
  const checksRoad = `Inspect(ref: ${JSON.stringify(`${baseRef}/checks`)})`
  const summary = declared?.summary === undefined ? '' : said(declared.summary, ENVELOPE_SUMMARY_CAP_CHARS, 'summary', summaryRoad)
  const next = declared?.recommendedNextAction === undefined ? '' : said(declared.recommendedNextAction, ENVELOPE_ITEM_CAP_CHARS, 'next action', nextRoad)
  const findings = saidList(declared?.findings, ENVELOPE_ITEM_CAP_CHARS, 'findings', findingsRoad)
  const unresolved = saidList(declared?.unresolved, ENVELOPE_ITEM_CAP_CHARS, 'unresolved items', unresolvedRoad)
  const declaredChecks = saidList(declared?.checks, ENVELOPE_CHECK_CAP_CHARS, 'checks', checksRoad)
  const refs = evidenceFor(owner).filter(r => r.origin === 'observed' && r.state === 'present').slice(-16).map(r => `mercury://evidence/${r.id}`)
  return {
    version: CREWMATE_ENVELOPE_VERSION,
    agentId: input.agentId,
    ...(input.agentType ? { agentType: input.agentType } : {}),
    status: input.status,
    summary: summary !== '' ? summary : said(input.finalText, ENVELOPE_PROSE_SUMMARY_CAP_CHARS, 'report', reportRoad) || '(no output)',
    findings: findings.kept,
    ...(findings.omitted > 0 ? { findingsOmitted: findings.omitted } : {}),
    changedPaths,
    failedAttempts,
    checks: reconciledChecks(declaredChecks.kept, owner, payloads),
    unresolved: unresolved.kept,
    ...(unresolved.omitted > 0 ? { unresolvedOmitted: unresolved.omitted } : {}),
    ...(next !== '' ? { recommendedNextAction: next } : {}),
    ...(input.usage ? { usage: input.usage } : {}),
    fullOutputRef: baseRef,
    ...(refs.length > 0 ? { evidenceRefs: refs } : {}),
    payloads,
  }
}

function checkWords(check: EnvelopeCheck): string {
  if (check.origin === 'declared') return `${check.name}:declared, no record`
  return check.state === 'stale' && check.detail !== undefined ? `${check.name}:stale, ${check.detail}` : `${check.name}:${check.state}`
}

export function formatEnvelopeBlock(
  envelope: CrewmateResultEnvelope,
  opts?: { resultWhole?: boolean },
): string {
  const resultWhole = opts?.resultWhole === true
  const lines: string[] = [
    `<${CREW_FRAMES.tags.envelope} v="${envelope.version}" status="${envelope.status}">`,
  ]
  if (!resultWhole) {
    lines.push(proseForCaller(`summary: ${envelope.summary}`))
    if (envelope.findings.length > 0) {
      const more =
        envelope.findingsOmitted && envelope.findingsOmitted > 0
          ? ` ${formatCutMarker({ omitted: `${envelope.findingsOmitted} items`, shown: String(envelope.findings.length), total: String(envelope.findings.length + envelope.findingsOmitted), noun: 'findings', road: `Inspect(ref: ${JSON.stringify(`${envelope.fullOutputRef}/findings`)})` })}`
          : ''
      lines.push(proseForCaller(`findings: ${envelope.findings.map(f => `· ${f}`).join(' ')}${more}`))
    }
  }
  lines.push(
    envelope.changedPaths.length > 0
      ? proseForCaller(`changed (observed): ${envelope.changedPaths.slice(0, 20).join(', ')}${envelope.changedPaths.length > 20 ? ` ${formatCutMarker({ omitted: `${envelope.changedPaths.length - 20} paths`, shown: '20', total: String(envelope.changedPaths.length), noun: 'changed paths', road: `Inspect(ref: ${JSON.stringify(envelope.fullOutputRef)})` })}` : ''}`)
      : 'changed (observed): none',
  )
  if (envelope.failedAttempts > 0) {
    lines.push(`failed/indeterminate attempts (observed): ${envelope.failedAttempts}`)
  }
  if (envelope.checks.length > 0) {
    lines.push(proseForCaller(`checks: ${envelope.checks.map(checkWords).join(' · ')}`))
  }
  if (!resultWhole) {
    if (envelope.unresolved.length > 0) {
      const more =
        envelope.unresolvedOmitted && envelope.unresolvedOmitted > 0
          ? ` ${formatCutMarker({ omitted: `${envelope.unresolvedOmitted} items`, shown: String(envelope.unresolved.length), total: String(envelope.unresolved.length + envelope.unresolvedOmitted), noun: 'unresolved items', road: `Inspect(ref: ${JSON.stringify(`${envelope.fullOutputRef}/unresolved`)})` })}`
          : ''
      lines.push(proseForCaller(`unresolved: ${envelope.unresolved.map(u => `· ${u}`).join(' ')}${more}`))
    }
    if (envelope.recommendedNextAction) {
      lines.push(proseForCaller(`next: ${envelope.recommendedNextAction}`))
    }
  }
  if (envelope.payloads.length > 0) {
    const renderedPayloads = renderCrewPayloads(envelope.payloads)
    if (renderedPayloads !== '') lines.push(renderedPayloads)
  }
  lines.push(
    `full output: ${envelope.fullOutputRef} · final report: Inspect(ref: ${JSON.stringify(`${envelope.fullOutputRef}?child=report`)})`,
    `</${CREW_FRAMES.tags.envelope}>`,
  )
  return lines.join('\n')
}
