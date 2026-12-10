import type { ToolCall, ToolEffectOutcome } from '../kit/tool.js'
import { assertShownShellLeases } from '../shell/leaseTargets.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import { getCwd } from '../../platform/files/cwd.js'
import type { JourneySpec } from '../engines/journeys/contracts.js'
import { getJourney, listJourneys, runJourney } from '../engines/journeys/runner.js'
import type { Input, Output } from './JourneyTool.js'

function describeRecord(j: NonNullable<ReturnType<typeof getJourney>>): string {
  const glyphFor = (s: string): string =>
    s === 'passed' ? 'pass' : s === 'failed' ? 'FAIL' : s === 'skipped' ? 'skip' : 'canc'
  return [
    `${j.id} [${j.state}] ${j.objective}`,
    ...j.steps.map(s => `  ${glyphFor(s.state)} ${s.index}. ${s.kind}${s.label !== `${s.kind}[${s.index}]` ? ` (${s.label})` : ''} — ${s.detail} (${s.elapsedMs}ms)`),
    ...(j.cleanup.length
      ? [`cleanup: ${j.cleanup.map(c => `${c.service}:${c.action}${c.detail ? ` (${c.detail})` : ''}`).join(' · ')}`]
      : []),
    `execution: ${j.executionRef} · evidence: ${j.evidenceRefs.length} record(s)`,
    `record: mercury://journey/${j.id}`,
  ].join('\n')
}

export const journeyCall: ToolCall<Input, Output> = async (input, context) => {
  await assertShownShellLeases()
  const startedAt = Date.now()
  const owner = ownerFromToolUseContext(context)
  let result: string
  let outcome: ToolEffectOutcome
  let journeyState: string | undefined
  try {
    switch (input.op) {
      case 'run': {
        const spec: JourneySpec = {
          objective: input.objective!,
          steps: input.steps!,
          ...(input.cleanup !== undefined && { cleanup: input.cleanup }),
        }
        const record = await runJourney(spec, {
          owner,
          root: getCwd(),
          ...(context.abortController !== undefined && { signal: context.abortController.signal }),
        })
        journeyState = record.state
        result = describeRecord(record)
        outcome =
          record.state === 'succeeded'
            ? 'succeeded'
            : record.state === 'cancelled'
              ? 'no-change'
              : 'failed'
        break
      }
      case 'status': {
        const record = getJourney(owner, input.id!)
        if (!record) {
          result = `no journey '${input.id}' in this conversation`
          outcome = 'failed'
          break
        }
        journeyState = record.state
        result = describeRecord(record)
        outcome = 'no-change'
        break
      }
      case 'list': {
        const rows = listJourneys(owner)
        result = rows.length
          ? rows.map(j => `${j.id} [${j.state}] ${j.objective.slice(0, 70)}`).join('\n')
          : 'no recorded journeys'
        outcome = 'no-change'
        break
      }
    }
  } catch (err) {
    result = `${input.op} failed: ${(err as Error).message}`
    outcome = 'failed'
  }
  const output: Output = {
    op: input.op,
    result: result!,
    outcome: outcome!,
    ...(journeyState !== undefined && { journeyState }),
  }
  return {
    data: output,
    effect: {
      outcome: output.outcome,
      operation: `journey.${input.op}`,
      changedPaths: [],
      evidence: output.result.split('\n')[0]?.slice(0, 160) ?? '',
      startedAt,
      completedAt: Date.now(),
    },
  }
}
