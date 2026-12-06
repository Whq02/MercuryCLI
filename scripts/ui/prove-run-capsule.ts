#!/usr/bin/env bun

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { join } from 'node:path'

let failures = 0
let failWhere = ''
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  const shown = cond || !failWhere ? detail : detail ? `${detail} · ${failWhere}` : failWhere
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${shown ? ` — ${shown}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

async function main(): Promise<void> {
  const ok = await import('../../src/engine/run-owner/ownerKey.js')
  const kernel = await import('../../src/engine/run/runKernel.js')
  const model = await import('../../src/commands/run/runInspectorModel.js')

  const owner = ok.makeOwnerKey({ workspace: '/tmp/w', sessionId: 'ui', lane: 'main' })
  const base = kernel.emptyRunSnapshot({
    runId: 'r1',
    owner,
    objective: 'ship the widget',
    rootMessageId: 'u1',
    at: 1_000,
  })
  const fold = (events: Parameters<typeof kernel.reduceRunEvent>[1][]) =>
    events.reduce((s, e) => kernel.reduceRunEvent(s, e), base)

  section('1. the frame capsule line')
  {
    failWhere = 'fix buildRunCapsuleLine in src/commands/run/runInspectorModel.ts, or the run events it reads in reduceRunEvent in src/engine/run/runKernel.ts'
    check('no snapshot ⇒ no capsule', model.buildRunCapsuleLine(null, 2_000) === null)
    check(
      'lightweight (non-substantive) turn ⇒ no capsule',
      model.buildRunCapsuleLine(base, 2_000) === null,
    )
    const live = fold([
      { type: 'substantive', at: 2, reason: 'edits' },
      { type: 'task-transition', at: 3, taskId: 't1', title: 'parser', state: 'done' },
      { type: 'task-transition', at: 4, taskId: 't2', title: 'emitter', state: 'open' },
      { type: 'next-action', at: 5, action: 'wire the emitter to the parser output' },
    ])
    const line = model.buildRunCapsuleLine(live, 2_000)
    check('live substantive run ⇒ one line', line !== null)
    check('carries lifecycle + phase + counts', /run active/.test(line!) && /1\/2/.test(line!))
    check('carries the next action', /next: wire the emitter/.test(line!))
    const blocked = kernel.reduceRunEvent(live, {
      type: 'blocked',
      at: 6,
      blocker: { description: 'schema choice', ownedBy: 'operator', resumeCondition: 'pick one', at: 6 },
    })
    check('a blocker OUTRANKS the next action', /BLOCKED: schema choice/.test(model.buildRunCapsuleLine(blocked, 2_000)!))
    const closed = kernel.reduceRunEvent(live, { type: 'task-transition', at: 7, taskId: 't2', title: 'emitter', state: 'done' })
    const done = kernel.reduceRunEvent(closed, { type: 'completed', at: 8, satisfied: ['all'] })
    check('a completed run shows NO standing capsule', model.buildRunCapsuleLine(done, 2_000) === null)
  }

  section('2. the /run row model')
  {
    failWhere = 'fix buildRunRows in src/commands/run/runInspectorModel.ts, or the run events it reads in reduceRunEvent in src/engine/run/runKernel.ts'
    const snap = fold([
      { type: 'substantive', at: 2, reason: 'edits' },
      { type: 'task-transition', at: 3, taskId: 't1', title: 'parser', state: 'done' },
      { type: 'task-transition', at: 4, taskId: 't2', title: 'emitter', state: 'in-progress' },
      {
        type: 'tool-effected',
        at: 5,
        toolName: 'LSP',
        toolUseId: 'tu1',
        operation: 'lsp.rename.apply',
        outcome: 'succeeded',
        changedPaths: ['/tmp/w/a.ts'],
      },
      { type: 'evidence', at: 6, state: 'stale', detail: '1 mutation after evidence' },
      { type: 'ide-feedback', at: 7, state: 'clean', detail: '0 errors at current version' },
      { type: 'next-action', at: 8, action: 'verify' },
    ])
    const rows = model.buildRunRows(snap, 10_000)
    const sections = rows.map(r => r.section)
    check(
      'sections in order: RUN → DELIVERABLES → NEXT → EFFECTS → EVIDENCE → CONTEXT → IDE → TIMELINE',
      JSON.stringify(sections) ===
        JSON.stringify(['RUN', 'DELIVERABLES', 'NEXT', 'EFFECTS', 'EVIDENCE', 'CONTEXT', 'IDE', 'TIMELINE']),
      sections.join(','),
    )
    check('deliverable counts honest', rows[1]!.line.startsWith('1/2 done'))
    check('effects row carries changed-path totals', /1 path\(s\) changed/.test(rows[3]!.line))
    check('evidence row mirrors the verification fold', /stale/.test(rows[4]!.line))
    check('IDE row carries freshness', /clean/.test(rows[6]!.line))
    check('timeline bounded', rows[7]!.detail.length <= 12)
  }

  section('3. wiring + lifecycle')
  {
    failWhere = 'fix subscribeRuns and acceptUserRequest in src/engine/run/runCoordinator.ts so a subscriber is notified on accept and drained on unsubscribe'
    const coordinator = await import('../../src/engine/run/runCoordinator.js')
    for (let i = 0; i < 100; i++) {
      const unsub = coordinator.subscribeRuns(() => {})
      unsub()
    }
    let notified = 0
    const unsub = coordinator.subscribeRuns(() => {
      notified++
    })
    coordinator.acceptUserRequest(owner, { objective: 'x', rootMessageId: null })
    unsub()
    check('subscription lifecycle: notify works, unsubscribe drains', notified >= 1)
  }

  section('SSR-06 — run capsule truncation: cells + ellipsis, fitting lines untouched')
  {
    const { buildRunCapsuleLine } = await import('../../src/commands/run/runInspectorModel.ts')
    const { stringWidth } = await import('../../src/screen/renderer/stringWidth.ts')
    const snap = (blocker: string | null, nextAction = ''): Record<string, unknown> => ({
      schema: 1, runId: 'r', owner: 'o', rootMessageId: null, objective: '', startedAt: 0, updatedAt: 0,
      lifecycle: 'active', substantive: true, phase: 'build', phaseReason: '', deliverables: [],
      lastAction: '', nextAction, blocker: blocker === null ? null : { description: blocker },
      changedPaths: [], totalChangedPaths: 0, recentEffects: [], pendingTools: [], unresolvedBadEffects: 0,
    })
    const wide = '门'.repeat(60)
    const cut = buildRunCapsuleLine(snap(wide) as never, 0) ?? ''
    const blocked = cut.split(' · ').find(p => p.startsWith('BLOCKED: ')) ?? ''
    const payload = blocked.slice('BLOCKED: '.length)
    check('a wide blocker cuts by CELLS within its 40 budget', stringWidth(payload) <= 40, `w=${stringWidth(payload)}; change buildRunCapsuleLine in src/commands/run/runInspectorModel.ts to cut the BLOCKED text by cells (stringWidth) within 40`)
    check('the cut ends with the ellipsis (never a silent chop)', payload.endsWith('…'), 'change buildRunCapsuleLine in src/commands/run/runInspectorModel.ts so a cut BLOCKED text ends with the ellipsis')
    const short = buildRunCapsuleLine(snap('stuck on the lockfile') as never, 0) ?? ''
    check('a fitting blocker is byte-identical (no ellipsis, no cut)', short.includes('BLOCKED: stuck on the lockfile'), 'change buildRunCapsuleLine in src/commands/run/runInspectorModel.ts so a blocker that fits is left uncut')
    const next = buildRunCapsuleLine(snap(null, 'x'.repeat(80)) as never, 0) ?? ''
    const nextPart = next.split(' · ').find(p => p.startsWith('next: ')) ?? ''
    check('nextAction rides the same law at its 48 budget', stringWidth(nextPart.slice('next: '.length)) <= 48 && nextPart.endsWith('…'), `change buildRunCapsuleLine in src/commands/run/runInspectorModel.ts to cut the next text by cells within 48 and end it with the ellipsis; part: ${nextPart}`)
  }

  console.log(`\n${failures === 0 ? 'ALL GREEN' : `${failures} FAILURE(S)`}`)
  process.exit(failures === 0 ? 0 : 1)
}

void main()
