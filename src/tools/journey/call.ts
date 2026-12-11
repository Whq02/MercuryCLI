import type { ToolCall, ToolCheck, ToolEffectOutcome, ToolChecks, ToolUseContext } from '../kit/tool.js'
import { assertShownShellLeases } from '../shell/leaseTargets.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import { getCwd } from '../../platform/files/cwd.js'
import { type JourneySpec, journeysEnabled } from '../engines/journeys/contracts.js'
import { getJourney, listJourneys, runJourney } from '../engines/journeys/runner.js'
import type { Input, Output } from './JourneyTool.js'
import { startedCommandVerdict } from '../shell/bashPermissions.js'
import { startedCommandText } from '../../platform/shell/bash/ast.js'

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
  let check: ToolCheck | undefined
  let journeyState: string | undefined
  try {
    switch (input.op) {
      case 'run': {
        const spec: JourneySpec = {
          objective: input.objective!,
          steps: input.steps!,
          ...(input.cleanup !== undefined && { cleanup: input.cleanup }),
        }
        const root = getCwd()
        const record = await runJourney(spec, {
          owner,
          root,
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
        if (record.state !== 'cancelled') check = { verdict: record.state === 'succeeded' ? 'passed' : 'failed', dir: root }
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
      ...(check !== undefined ? { check } : {}),
      operation: `journey.${input.op}`,
      changedPaths: [],
      evidence: output.result.split('\n')[0]?.slice(0, 160) ?? '',
      startedAt,
      completedAt: Date.now(),
    },
  }
}

export const journeyChecks = {
  async checkPermissions(input: Input, context: ToolUseContext) {
    if (input.op !== 'run') {
      return { behavior: 'allow' as const, updatedInput: input }
    }
    const kinds = [...new Set((input.steps ?? []).map(s => s.kind))].join(', ')
    const message = `Journey run: ${input.objective?.slice(0, 80) ?? ''} (${input.steps?.length ?? 0} step(s): ${kinds} — runs local services/commands, loopback only)`
    const own = { behavior: 'passthrough' as const, message, decisionReason: { type: 'other' as const, reason: message } }
    const started = (input.steps ?? []).flatMap(step => {
      if (step.kind !== 'command.run' && step.kind !== 'service.start') return []
      const command = startedCommandText(step.command, step.args)
      if (command === undefined) return []
      return [step.kind === 'command.run' && step.cwd !== undefined ? { command, cwd: step.cwd } : { command }]
    })
    return started.length === 0 ? own : startedCommandVerdict(started, context, own)
  },
  async validateInput(input: Input) {
    if (!journeysEnabled()) {
      return { result: false as const, message: 'journeys are disabled (MERCURY_JOURNEYS=0)', errorCode: 1 }
    }
    if (input.op === 'run') {
      if (!input.objective || !input.steps?.length) {
        return { result: false as const, message: 'run requires objective + steps', errorCode: 1 }
      }
    }
    if (input.op === 'status' && !input.id) {
      return { result: false as const, message: 'status requires id (jy-…)', errorCode: 1 }
    }
    return { result: true as const }
  },
} satisfies ToolChecks<Input>
