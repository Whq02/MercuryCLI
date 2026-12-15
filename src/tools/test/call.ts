import { basename, isAbsolute, join, relative, resolve, sep, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import type { CanUseToolFn, ToolCall, ToolCheck, ToolEffectOutcome, ToolResult, ToolUseContext, ToolChecks } from '../kit/tool.js'
import type { AssistantMessage } from '../../engine/message-shapes/message.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import { getCwd } from '../../platform/files/cwd.js'
import { expandPath } from '../../platform/files/path.js'
import { createDapSession, type DapBreakpointSpec } from '../../integrations/debugger/dapClient.js'
import {
  buildDebugTestShim,
  discoverPythonTests,
  getRun,
  latestRun,
  listRuns,
  noMatchRerunNote,
  pytestFallbackNote,
  rerunFailedTests,
  runPythonTests,
  type TestRunProvenance,
  type TestRunRecord,
} from '../../integrations/ide/pythonTests.js'
import {
  buildNodeTestDebugShim,
  changedRunnerSelection,
  discoverRunnerProfiles,
  discoverSubPackages,
  findRunnerRoot,
  hasPythonSignal,
  rerunRunnerFailures,
  resolveTestLane,
  runRunnerProfile,
  subPackageTestRunners,
  type SubPackage,
  type TestLane,
} from '../../integrations/ide/projectRunners.js'
import { findPythonProjectRoot } from '../../integrations/ide/pythonProject.js'
import { buildCargoTestDebugPlan, buildGoTestDebugPlan, buildNodeRunnerDebugShim } from '../../integrations/ide/testDebugPlans.js'
import type { ToolCallProgress } from '../kit/tool.js'
import type { PermissionResult } from '../../permissions/rules/permissionResult.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { noteObservedTestRun } from '../../crew/agent-results/observedLedger.js'
import { MAIN_LANE, parseOwnerKey } from '../../engine/run-owner/ownerKey.js'
import { computeWorkingTreeDigestAsync } from '../../platform/verification/verificationState.js'
import type { Input, Output, RunInput } from './TestTool.js'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { isDirectory } from '../../platform/files/syncFileRead.js'
import { behaviourWords, defaultReproducerName, exampleFault, exerciseWords, reproducerExtension, reproducerFileName, reproducerText, sourceKind, type BehaviourExample, type ReproducerSpec, type ReproducerWriter, type SourceKind } from '../../integrations/ide/reproducers.js'
import { nativeReproducer, nativeReproducerFile, nativeTestName, type NativeRunner } from '../../integrations/ide/nativeReproducers.js'
import { ReadTool } from '../read/ReadTool.js'
import { compareRuns, comparisonWords, pickBaseline, type RunComparison } from '../../integrations/ide/runComparison.js'
import { WriteTool } from '../write/WriteTool.js'

function debuggerMissingLine(debuggerMissing: string, remedy: string): string {
  return `no ${debuggerMissing} on this machine — ${remedy}; the test ran without a stop`
}

const DEBUGGER_WORDS: Record<string, string> = {
  python: 'Python debugger (debugpy)',
  js: 'js-debug adapter',
  go: 'Go debugger (dlv)',
  lldb: 'native debugger (lldb-dap or gdb 14+)',
  gdb: 'native debugger (lldb-dap or gdb 14+)',
}

function adapterUnavailable(err: unknown): { debuggerMissing: string; remedy: string } | null {
  const message = err instanceof Error ? err.message : String(err)
  const match = /^adapter '([^']+)' is unavailable: ([\s\S]*)$/.exec(message)
  if (match === null) return null
  const key = match[1] as string
  const words = match[2] as string
  const dash = words.lastIndexOf(' — ')
  const remedy = (dash === -1 ? words : words.slice(dash + 3)).trim()
  const debuggerMissing = DEBUGGER_WORDS[key] ?? `${key} debug adapter`
  const spelled = key === 'python' && /pip install debugpy/.test(remedy) && !/py -m pip/.test(remedy) ? `${remedy} (or py -m pip install debugpy)` : remedy
  return { debuggerMissing, remedy: spelled }
}

function fallbackNoteSuffix(explicit: string | undefined, resolved: string, from: string, record?: TestRunRecord, uncollected?: readonly string[]): string {
  if (explicit !== undefined || resolved !== 'unittest' || record?.verdict === 'zero-run' || record?.verdict === 'uncollected') return ''
  try {
    const note = pytestFallbackNote(from, uncollected)
    return note ? `\n${note}` : ''
  } catch (error) {
    passedOver(error)
    return ''
  }
}

function projectNoun(anchor: Anchor): string {
  return anchor.outside ? anchor.root : 'this project'
}

function ranIn(record: TestRunRecord): string {
  const here = resolve(getCwd())
  const there = resolve(record.cwd)
  if (there === here) return ''
  const rel = relative(here, there)
  return rel.startsWith('..') || isAbsolute(rel) ? ` (in ${there})` : ` (in ${rel.split(sep).join('/')}/)`
}

function summarize(record: TestRunRecord): string {
  const c = record.counts
  const counts = `${c.passed} passed · ${c.failed} failed · ${c.skipped} skipped · ${c.errored} errored (${record.durationMs}ms, exit ${record.exitCode ?? 'null'})`
  const noMatch = record.verdict === 'no-match' || record.verdict === 'zero-run'
  const head =
    record.verdict === 'zero-run'
      ? record.verdictNote ?? `test files found, the ${record.framework} lane ran 0`
      : noMatch
        ? `${record.framework} ${record.verdictNote ?? `no test matched ${record.selection}`}`
        : `${record.framework} ${record.selection} — ${counts}`
  const failures = record.cases
    .filter(x => x.outcome === 'failed' || x.outcome === 'errored')
    .slice(0, 10)
    .map(x => `  ${x.id}${x.file ? ` (${x.file}${x.line ? `:${x.line}` : ''})` : ''}\n    ${(x.message ?? '').split('\n').filter(l => l.trim() !== '').slice(-2).join(' · ').slice(0, 200)}`)
  return [
    `ran: ${record.command.join(' ')}${ranIn(record)}`,
    head,
    ...(noMatch ? [`counts: ${counts}`] : []),
    ...(failures.length ? ['failures:', ...failures] : []),
    ...(record.verdictNote && !noMatch ? [`NOTE: ${record.verdictNote}`] : []),
    ...(record.diagnosticsNote ? [`diagnostics: ${record.diagnosticsNote}`] : []),
    `record: mercury://test/run/${record.id}${record.outputArtifactRef ? ` · full output: ${record.outputArtifactRef}` : ''}`,
  ].join('\n')
}

function outcomeOf(record: TestRunRecord, ran: () => ToolEffectOutcome): ToolEffectOutcome {
  if (record.verdict === 'zero-run') return 'failed'
  return record.verdict === 'no-match' ? 'no-change' : ran()
}

function subPackageList(packages: readonly SubPackage[]): string {
  return packages
    .map(s => {
      const runners = subPackageTestRunners(s)
      return `${s.dir}/ (${s.manifests.join(', ')}${runners.length ? `: ${runners.join(', ')}` : ', no test runner declared'})`
    })
    .join(', ')
}

function subPackageWords(lane: Extract<TestLane, { lane: 'sub-packages' }>, anchor: Anchor): string {
  return lane.runner !== undefined
    ? `${lane.runner} is declared in more than one package below ${anchor.outside ? anchor.root : 'this root'} — ${subPackageList(lane.packages)} — run from the package`
    : `${projectNoun(anchor)} declares its manifests one level down — ${subPackageList(lane.packages)} — pass framework: to pick one, or run from the package`
}

function runnerMissingWords(lane: Extract<TestLane, { lane: 'runner-missing' }>, anchor: Anchor): string {
  const { profiles, manifestError } = discoverRunnerProfiles(anchor.from)
  const note = manifestError !== undefined ? ` — ${manifestError}` : ''
  const here = profiles.length ? ` — discovered: ${profiles.map(p => `${p.runner}/${p.kind}`).join(', ')}` : ''
  const below = lane.below !== undefined ? ` — one level down: ${subPackageList(lane.below)}` : ''
  return `no ${lane.runner} test profile in ${projectNoun(anchor)}'s manifests${note}${here}${below}`
}

function ambiguousWords(lane: Extract<TestLane, { lane: 'ambiguous' }>, anchor: Anchor): string {
  return `${projectNoun(anchor)} declares multiple test runners: ${lane.options.join(', ')} — pass framework: to pick one`
}

function latestRunHere(from: string): TestRunRecord | null {
  const own = latestRun(from)
  if (own !== null || findRunnerRoot(from) !== null) return own
  let newest: TestRunRecord | null = null
  for (const sub of discoverSubPackages(from)) {
    const record = latestRun(resolve(from, sub.dir))
    if (record !== null && (newest === null || record.startedAt > newest.startedAt)) newest = record
  }
  return newest
}

function runHere(id: string, from: string): TestRunRecord | null {
  const own = getRun(id, from)
  if (own !== null || findRunnerRoot(from) !== null) return own
  for (const sub of discoverSubPackages(from)) {
    const record = getRun(id, resolve(from, sub.dir))
    if (record !== null) return record
  }
  return null
}

function runnerProgress(
  runner: string,
  onProgress: ToolCallProgress | undefined,
): ((view: { tail: string; lines: number }, elapsedMs: number) => void) | undefined {
  if (!onProgress) return undefined
  let lastEmit = 0
  let seq = 0
  return (view, elapsedMs) => {
    if (elapsedMs - lastEmit < 2_000) return
    lastEmit = elapsedMs
    const lastLine = view.tail
      .split('\n')
      .reverse()
      .find(l => l.trim().length > 0) ?? ''
    onProgress({
      toolUseID: `test-progress-${seq++}`,
      data: {
        type: 'test_progress',
        line: `${runner} · ${Math.round(elapsedMs / 1000)}s · ${view.lines} output line(s) · ${lastLine.trim().slice(0, 80)}`,
        elapsedTimeSeconds: Math.round(elapsedMs / 1000),
      },
    })
  }
}

function provenanceOf(context: ToolUseContext): TestRunProvenance {
  const identity = parseOwnerKey(ownerFromToolUseContext(context))
  return {
    owner: { sessionId: identity.sessionId, agentId: identity.lane === MAIN_LANE ? MAIN_LANE : identity.lane.replace(/^agent:/, '') },
    tree: root => computeWorkingTreeDigestAsync(root, { fresh: true }),
  }
}

async function runRunnerOp(
  input: RunInput,
  anchor: Anchor,
  profile: import('../../integrations/ide/projectRunners.js').RunnerProfile,
  signal: AbortSignal | undefined,
  provenance: TestRunProvenance,
  onProgress?: ToolCallProgress,
): Promise<{ result: string; outcome: ToolEffectOutcome; record?: TestRunRecord }> {
  if (input.op === 'discover') {
    const rel = relative(resolve(anchor.from), resolve(profile.root))
    const below = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? `${rel.split(sep).join('/')}/` : null
    const where = anchor.outside ? resolve(profile.root) : below
    const { profiles, manifestError } = discoverRunnerProfiles(below === null ? anchor.from : profile.root)
    const lines = profiles.map(p =>
      `${p.id} [${p.runner}/${p.kind}] ${p.title}` +
      (p.availability.state === 'ok' ? '' : ` — UNAVAILABLE: ${p.availability.reason} (remedy: ${p.availability.remedy})`) +
      (where === null ? '' : ` — in ${where}`),
    )
    return {
      result: lines.length
        ? `runner profiles (${where === null ? 'manifest-driven' : below !== null && !anchor.outside ? `one level down, in ${where}` : `in ${where}`}):\n${lines.join('\n')}${manifestError !== undefined ? `\n${manifestError}` : ''}`
        : manifestError ?? `no runner profiles discovered from ${projectNoun(anchor)}'s manifests`,
      outcome: 'no-change',
    }
  }
  const onOutput = runnerProgress(profile.runner, onProgress)
  if (input.changed) {
    const sel = changedRunnerSelection(profile)
    if (sel.state === 'unavailable') {
      return { result: `changed-file selection unavailable: ${sel.reason}\nremedy: ${sel.remedy}`, outcome: 'failed' }
    }
    const out = await runRunnerProfile(profile, {
      from: anchor.from,
      argvOverride: sel.argv,
      selectionLabel: sel.label,
      provenance,
      ...(onOutput ? { onOutput } : {}),
      ...(signal ? { signal } : {}),
    })
    if (out.state === 'unavailable') {
      return { result: `test run unavailable: ${out.reason}\nremedy: ${out.remedy}`, outcome: 'failed' }
    }
    if (out.state === 'stale-profile') {
      return { result: `stale profile: ${out.reason}`, outcome: 'failed' }
    }
    return {
      result: summarize(out.record),
      outcome: outcomeOf(out.record, () => (out.record.counts.failed === 0 && out.record.counts.errored === 0 && out.record.exitCode === 0 ? 'succeeded' : 'failed')),
      record: out.record,
    }
  }
  const selection = input.node ?? anchor.selection
  const label = input.node ? `nodes:${input.node}` : anchor.selection !== undefined ? `file:${input.path}` : 'all'
  const out = await runRunnerProfile(profile, {
    from: anchor.from,
    provenance,
    ...(selection !== undefined ? { selection, selectionKind: input.node ? ('node' as const) : ('path' as const), selectionLabel: label } : {}),
    ...(onOutput ? { onOutput } : {}),
    ...(signal ? { signal } : {}),
  })
  if (out.state === 'unavailable') {
    return { result: `test run unavailable: ${out.reason}\nremedy: ${out.remedy}`, outcome: 'failed' }
  }
  if (out.state === 'stale-profile') {
    return { result: `stale profile: ${out.reason}`, outcome: 'failed' }
  }
  return {
    result: summarize(out.record),
    outcome: outcomeOf(out.record, () => (out.record.counts.failed === 0 && out.record.counts.errored === 0 && out.record.exitCode === 0 ? 'succeeded' : 'failed')),
    record: out.record,
  }
}

async function runOp(
  input: RunInput,
  context: ToolUseContext,
  onProgress?: ToolCallProgress,
  provenance = provenanceOf(context),
): Promise<{ result: string; outcome: ToolEffectOutcome; record?: TestRunRecord }> {
  const signal = context.abortController?.signal
  const anchor = anchorOf(input)
  if (input.profile && input.op === 'run') {
    const { profiles, manifestError } = discoverRunnerProfiles(anchor.from)
    const found = profiles.find(p => p.id === input.profile)
    if (!found) {
      return {
        result: `no runner profile '${input.profile}' in the current discovery${manifestError !== undefined ? ` — ${manifestError}` : ''}${profiles.length ? ` — discovered: ${profiles.map(p => `${p.id} [${p.runner}/${p.kind}]`).join(', ')}` : ''}`,
        outcome: 'failed',
      }
    }
    if (found.kind !== 'test') {
      return {
        result: `profile '${input.profile}' is a ${found.kind} profile — run builds/checks with the Launch tool`,
        outcome: 'failed',
      }
    }
    return runRunnerOp(input, anchor, found, signal, provenance, onProgress)
  }
  const lane = resolveTestLane(anchor.from, input.framework)
  if (lane.lane === 'manifest-error' && (input.op === 'discover' || input.op === 'run')) {
    return { result: lane.error, outcome: 'failed' }
  }
  if (lane.lane === 'ambiguous' && (input.op === 'discover' || input.op === 'run')) {
    return { result: ambiguousWords(lane, anchor), outcome: 'no-change' }
  }
  if (lane.lane === 'sub-packages' && (input.op === 'discover' || input.op === 'run')) {
    return { result: subPackageWords(lane, anchor), outcome: 'no-change' }
  }
  if (lane.lane === 'runner-missing' && (input.op === 'discover' || input.op === 'run')) {
    return { result: runnerMissingWords(lane, anchor), outcome: 'failed' }
  }
  if (lane.lane === 'runner' && (input.op === 'discover' || input.op === 'run')) {
    return runRunnerOp(input, anchor, lane.profile, signal, provenance, onProgress)
  }
  let pythonRecordBelow: string | undefined
  if (input.op === 'rerunFailed') {
    const latest = latestRunHere(anchor.from)
    if (latest && (latest.framework === 'pytest' || latest.framework === 'unittest') && resolve(latest.cwd) !== resolve(anchor.from)) {
      pythonRecordBelow = latest.cwd
    }
    if (latest && latest.framework !== 'pytest' && latest.framework !== 'unittest') {
      if (latest.verdict === 'no-match') return { result: noMatchRerunNote(latest), outcome: 'no-change' }
      const out = await rerunRunnerFailures(latest, { provenance, ...(signal ? { signal } : {}) })
      if (out.state === 'unavailable') {
        return { result: `rerun unavailable: ${out.reason}\nremedy: ${out.remedy}`, outcome: 'failed' }
      }
      if (out.state === 'stale-profile') {
        return { result: `rerun unavailable: ${out.reason}`, outcome: 'failed' }
      }
      return {
        result: summarize(out.record),
        outcome: outcomeOf(out.record, () => (out.record.counts.failed === 0 && out.record.exitCode === 0 ? 'succeeded' : 'failed')),
        record: out.record,
      }
    }
  }
  switch (input.op) {
    case 'discover': {
      const out = await discoverPythonTests({
        from: anchor.from,
        ...(input.framework === 'pytest' || input.framework === 'unittest' ? { framework: input.framework } : {}),
        ...(signal ? { signal } : {}),
      })
      if ('state' in out) {
        return { result: `test discovery unavailable: ${out.reason}\nremedy: ${out.remedy}`, outcome: 'failed' }
      }
      const lines = out.tests.slice(0, 100)
      return {
        result:
          `${out.framework}: ${out.tests.length} test(s)${out.truncated ? ` (+${out.truncated} truncated)` : ''}${anchor.outside ? ` — in ${findPythonProjectRoot(anchor.from).root}` : ''}` +
          fallbackNoteSuffix(input.framework, out.framework, anchor.from, undefined, out.uncollected ?? []) +
          (out.collectErrors.length ? `\ncollect errors:\n${out.collectErrors.map(e => `  ${e}`).join('\n')}` : '') +
          (lines.length ? `\n${lines.join('\n')}${out.tests.length > lines.length ? `\n(+${out.tests.length - lines.length} more)` : ''}` : ''),
        outcome: 'no-change',
      }
    }
    case 'run': {
      if (input.changed) {
        const { gitStatus } = await import('../../platform/git-graph/observe.js')
        const s = gitStatus(anchor.from)
        if ('state' in s) {
          return { result: `changed-file selection unavailable: ${s.note}`, outcome: 'failed' }
        }
        const testFiles = s.files.map(f => f.path).filter(p => /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(p))
        if (testFiles.length === 0) {
          return {
            result: 'changed-file selection: no changed test_*.py/_test.py files — run the full suite or pass path/node',
            outcome: 'no-change',
          }
        }
        const out = await runPythonTests({
          from: anchor.from,
          selection: testFiles,
          selectionLabel: `changed (${testFiles.length} file(s))`,
          provenance,
          ...(input.framework === 'pytest' || input.framework === 'unittest' ? { framework: input.framework } : {}),
          ...(signal ? { signal } : {}),
        })
        if (out.state === 'unavailable') {
          return { result: `test run unavailable: ${out.reason}\nremedy: ${out.remedy}`, outcome: 'failed' }
        }
        return {
          result: summarize(out.record) + fallbackNoteSuffix(input.framework, out.record.framework, anchor.from, out.record),
          outcome: outcomeOf(out.record, () => (out.record.failures.length === 0 && !out.record.verdictNote ? 'succeeded' : 'failed')),
          record: out.record,
        }
      }
      const selection = input.node ? [input.node] : anchor.selection !== undefined ? [anchor.selection] : []
      const label = input.node ? `nodes:${input.node}` : anchor.selection !== undefined ? `file:${input.path}` : 'all'
      const out = await runPythonTests({
        from: anchor.from,
        selection,
        selectionLabel: label,
        provenance,
        ...(input.framework === 'pytest' || input.framework === 'unittest' ? { framework: input.framework } : {}),
        ...(signal ? { signal } : {}),
      })
      if (out.state === 'unavailable') {
        return { result: `test run unavailable: ${out.reason}\nremedy: ${out.remedy}`, outcome: 'failed' }
      }
      return {
        result: summarize(out.record) + fallbackNoteSuffix(input.framework, out.record.framework, anchor.from, out.record),
        outcome: outcomeOf(out.record, () => (out.record.failures.length === 0 && !out.record.verdictNote ? 'succeeded' : 'failed')),
        record: out.record,
      }
    }
    case 'rerunFailed': {
      const out = await rerunFailedTests({ from: pythonRecordBelow ?? anchor.from, provenance, ...(signal ? { signal } : {}) })
      if ('note' in out) return { result: out.note, outcome: 'no-change' }
      if (out.state === 'unavailable') {
        return { result: `rerun unavailable: ${out.reason}\nremedy: ${out.remedy}`, outcome: 'failed' }
      }
      return {
        result: summarize(out.record),
        outcome: outcomeOf(out.record, () => (out.record.failures.length === 0 && !out.record.verdictNote ? 'succeeded' : 'failed')),
        record: out.record,
      }
    }
    case 'debug': {
      if (!input.node) return { result: 'debug needs node (the test id to debug)', outcome: 'failed' }
      const debugLane = resolveTestLane(anchor.from, input.framework)
      if (debugLane.lane === 'manifest-error') {
        return { result: debugLane.error, outcome: 'failed' }
      }
      if (debugLane.lane === 'ambiguous') {
        return { result: ambiguousWords(debugLane, anchor), outcome: 'no-change' }
      }
      if (debugLane.lane === 'sub-packages') {
        return { result: subPackageWords(debugLane, anchor), outcome: 'no-change' }
      }
      if (debugLane.lane === 'runner-missing') {
        return { result: runnerMissingWords(debugLane, anchor), outcome: 'failed' }
      }
      const ranWithoutStop = async (debuggerMissing: string, remedy: string): Promise<{ result: string; outcome: ToolEffectOutcome; record?: TestRunRecord }> => {
        const ran = await runOp({ ...input, op: 'run' }, context, onProgress)
        return { result: `${debuggerMissingLine(debuggerMissing, remedy)}\n${ran.result}`, outcome: ran.outcome, ...(ran.record ? { record: ran.record } : {}) }
      }
      if (debugLane.lane === 'runner' && (debugLane.profile.runner === 'vitest' || debugLane.profile.runner === 'jest')) {
        const runner = debugLane.profile.runner
        const shim = buildNodeRunnerDebugShim(runner, input.node, { from: anchor.from })
        if ('state' in shim) {
          return { result: `debug unavailable: ${shim.reason}\nremedy: ${shim.remedy}`, outcome: 'failed' }
        }
        return launchRunnerDebug({ runner, adapterKey: 'js', program: shim.program, args: shim.args, cwd: shim.cwd, stop: shim.stop, note: shim.note }, input, context, ranWithoutStop)
      }
      if (debugLane.lane === 'runner' && debugLane.profile.runner === 'go') {
        const plan = buildGoTestDebugPlan(input.node, { from: anchor.from })
        if ('state' in plan) {
          if (plan.debuggerMissing !== undefined) return ranWithoutStop(plan.debuggerMissing, plan.remedy)
          return { result: `debug unavailable: ${plan.reason}\nremedy: ${plan.remedy}`, outcome: 'failed' }
        }
        return launchRunnerDebug({ runner: 'go', adapterKey: 'go', program: plan.program, args: plan.args, cwd: plan.cwd, stop: plan.stop, note: plan.note, launchExtras: plan.launchExtras }, input, context, ranWithoutStop)
      }
      if (debugLane.lane === 'runner' && debugLane.profile.runner === 'cargo') {
        const plan = await buildCargoTestDebugPlan(input.node, { from: anchor.from, ...(signal ? { signal } : {}) })
        if ('state' in plan) {
          if (plan.debuggerMissing !== undefined) return ranWithoutStop(plan.debuggerMissing, plan.remedy)
          return { result: `debug unavailable: ${plan.reason}\nremedy: ${plan.remedy}`, outcome: 'failed' }
        }
        return launchRunnerDebug({ runner: 'cargo', adapterKey: plan.adapterKey, program: plan.program, args: plan.args, cwd: plan.cwd, stop: plan.stop, note: plan.note }, input, context, ranWithoutStop)
      }
      if (debugLane.lane === 'runner') {
        const jsShim = buildNodeTestDebugShim(input.node, { from: anchor.from })
        if ('state' in jsShim) {
          return { result: `debug unavailable: ${jsShim.reason}\nremedy: ${jsShim.remedy}`, outcome: 'failed' }
        }
        const jsOwner = ownerFromToolUseContext(context)
        const jsSessionId = input.session ?? 'test'
        const jsBreakpoints = new Map<string, number[]>()
        if (input.file && input.lines?.length) {
          jsBreakpoints.set(expandPath(input.file), input.lines)
        }
        let jsSession
        try {
          jsSession = await createDapSession({
            owner: jsOwner,
            id: jsSessionId,
            adapterKey: 'js',
            program: jsShim.program,
            runtimeArgs: jsShim.runtimeArgs,
            cwd: jsShim.cwd,
            breakpoints: jsBreakpoints.size ? jsBreakpoints : undefined,
            stopOnEntry: jsBreakpoints.size === 0,
          })
        } catch (err) {
          const missing = adapterUnavailable(err)
          if (missing !== null) return ranWithoutStop(missing.debuggerMissing, missing.remedy)
          return { result: `debug unavailable: ${err instanceof Error ? err.message : String(err)}`, outcome: 'failed' }
        }
        const jsStop = await jsSession.waitForStopOutcome(20_000)
        const jsState =
          jsStop.state === 'stopped'
            ? `stopped in '${jsStop.session.label}' — reason ${jsStop.info.reason}${jsStop.info.threadId !== undefined ? `, threadId ${jsStop.info.threadId}` : ''}`
            : jsStop.state === 'terminated'
              ? `debuggee terminated before any stop (${jsSession.debuggeeEndDetail()}) — the test may have run to completion`
              : 'still running (no stop within 20s) — inspect with the Debug tool'
        return {
          result:
            `debugging ${input.node} (node-test) in Debug session '${jsSessionId}': ${jsState}\n` +
            `continue with the Debug tool (op:"stack"/"scopes"/"variables"/"continue"; finish with op:"disconnect", session "${jsSessionId}")`,
          outcome: 'succeeded',
        }
      }
      const shim = buildDebugTestShim(input.node, {
        from: anchor.from,
        ...(input.framework === 'pytest' || input.framework === 'unittest' ? { framework: input.framework } : {}),
      })
      if ('state' in shim) {
        return { result: `debug unavailable: ${shim.reason}\nremedy: ${shim.remedy}`, outcome: 'failed' }
      }
      const owner = ownerFromToolUseContext(context)
      const sessionId = input.session ?? 'test'
      const breakpoints = new Map<string, number[]>()
      if (input.file && input.lines?.length) {
        breakpoints.set(expandPath(input.file), input.lines)
      }
      let session
      try {
        session = await createDapSession({
          owner,
          id: sessionId,
          adapterKey: 'python',
          program: shim.program,
          cwd: shim.cwd,
          breakpoints: breakpoints.size ? breakpoints : undefined,
          stopOnEntry: breakpoints.size === 0,
        })
      } catch (err) {
        const missing = adapterUnavailable(err)
        if (missing !== null) return ranWithoutStop(missing.debuggerMissing, missing.remedy)
        return { result: `debug unavailable: ${err instanceof Error ? err.message : String(err)}`, outcome: 'failed' }
      }
      const stop = await session.waitForStopOutcome(20_000)
      const state =
        stop.state === 'stopped'
          ? `stopped — reason ${stop.info.reason}${stop.info.threadId !== undefined ? `, threadId ${stop.info.threadId}` : ''}`
          : stop.state === 'terminated'
            ? `debuggee terminated before any stop (${session.debuggeeEndDetail()}) — the test may have run to completion`
            : 'still running (no stop within 20s) — inspect with the Debug tool'
      return {
        result:
          `debugging ${input.node} (${shim.framework}) in Debug session '${sessionId}': ${state}\n` +
          `continue with the Debug tool (op:"stack"/"scopes"/"variables"/"continue"; finish with op:"disconnect", session "${sessionId}")`,
        outcome: 'succeeded',
      }
    }
    case 'report': {
      const record = input.runId ? runHere(input.runId, anchor.from) : latestRunHere(anchor.from)
      if (!record) return { result: noRunWords(anchor.from), outcome: 'no-change' }
      return { result: summarize(record), outcome: 'no-change', record }
    }
  }
}

function noRunWords(from: string): string {
  const runs = listRuns(from)
  return runs.length ? `no such run. recent: ${runs.map(r => r.id).slice(0, 8).join(', ')}` : 'no recorded test runs yet — op:"run" first'
}

function compareCall(input: Input, startedAt: number): ToolResult<Output> {
  const said = (result: string, comparison?: RunComparison): ToolResult<Output> => ({
    data: { op: 'compare', result, outcome: 'no-change', ...(comparison !== undefined ? { comparison } : {}) },
    effect: { outcome: 'no-change', operation: 'test.compare', changedPaths: [], evidence: result.split('\n')[0]!.slice(0, 160), startedAt, completedAt: Date.now() },
  })
  const anchor = anchorOf(input)
  const later = input.runId ? runHere(input.runId, anchor.from) : latestRunHere(anchor.from)
  if (later === null) return said(noRunWords(anchor.from))
  const picked = input.baseline === undefined
    ? pickBaseline(later, listRuns(later.cwd).flatMap(row => getRun(row.id, later.cwd) ?? []))
    : { baseline: runHere(input.baseline, later.cwd) }
  if ('none' in picked) return said(`nothing to compare: ${picked.none}`)
  if (picked.baseline === null) return said(noRunWords(later.cwd))
  const comparison = compareRuns(picked.baseline, later)
  return said(comparisonWords(comparison), comparison)
}

const NO_EXAMPLE = 'reproduce requires example (module, call, expected)'

function shownPath(file: string): string {
  const local = relative(resolve(getCwd()), file)
  return local === '' || local.startsWith('..') || isAbsolute(local) ? file : local.split(sep).join('/')
}

type ReproducerRoad = { writer: ReproducerWriter } | { runner: NativeRunner; root: string }
type ReproducerDraft = {
  file: string
  lane: string
  select: (path: string) => Record<string, string>
  text: () => Promise<{ content: string } | { refused: string }>
}

const REPRODUCER_SOURCES: Record<SourceKind, { noun: string; wanted: string }> = {
  python: { noun: 'a Python reproducer', wanted: 'framework:"unittest"' },
  script: { noun: 'a JavaScript or TypeScript reproducer', wanted: 'framework:"node-test", "vitest" or "jest"' },
  go: { noun: 'a Go reproducer', wanted: 'framework:"go"' },
  rust: { noun: 'a Rust reproducer', wanted: 'framework:"cargo"' },
}

const REPRODUCER_MANIFESTS: Record<Exclude<SourceKind, 'python'>, { manifest: string; runs: string }> = {
  script: { manifest: 'package.json', runs: 'node --test from a package' },
  go: { manifest: 'go.mod', runs: 'go test from a module' },
  rust: { manifest: 'Cargo.toml', runs: 'cargo test from a package' },
}

const REPRODUCER_WRITERS: Record<ReproducerWriter, { holds: string; lane: string }> = {
  unittest: { holds: 'a Python unittest module', lane: 'unittest.TestCase; the unittest and pytest lanes run it' },
  'node-test': { holds: 'an ES module for node --test', lane: 'node --test' },
  vitest: { holds: 'a vitest test', lane: 'vitest' },
  jest: { holds: 'a jest test', lane: 'jest' },
}

const FRAMEWORK_TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/

function reproducerRoad(kind: SourceKind, anchor: Anchor, framework: Input['framework']): ReproducerRoad | string {
  const lane = resolveTestLane(anchor.from, framework)
  if (lane.lane === 'manifest-error') return lane.error
  if (lane.lane === 'ambiguous') return ambiguousWords(lane, anchor)
  if (lane.lane === 'sub-packages') return subPackageWords(lane, anchor)
  const { noun, wanted } = REPRODUCER_SOURCES[kind]
  const under = (runner: string): string => `tests of ${projectNoun(anchor)} run under ${runner}: ${noun} needs ${wanted} here and on its runs`
  if (kind === 'python') return lane.lane === 'python' ? { writer: 'unittest' } : lane.lane === 'runner' ? under(lane.profile.runner) : runnerMissingWords(lane, anchor)
  if (lane.lane === 'runner') {
    const { runner, root } = lane.profile
    if (kind === 'script' && (runner === 'node-test' || runner === 'vitest' || runner === 'jest')) return { writer: runner }
    if (kind === 'go' && runner === 'go') return { runner, root }
    if (kind === 'rust' && runner === 'cargo') return { runner, root }
  }
  if (lane.lane === 'runner-missing' && !(kind === 'script' && lane.runner === 'node-test')) return runnerMissingWords(lane, anchor)
  if (lane.lane === 'python' && kind === 'script' && (framework !== undefined || hasPythonSignal(anchor.from))) return under('Python')
  const { manifest, runs } = REPRODUCER_MANIFESTS[kind]
  const root = findRunnerRoot(anchor.from)
  if (root === null || !existsSync(join(root, manifest))) return `no ${manifest} at or above ${shownPath(anchor.from)}: the Test tool runs ${runs}`
  if (lane.lane === 'runner') return under(lane.profile.runner)
  return kind === 'script' ? { writer: 'node-test' } : under('Python')
}

function nearestHolding(from: string, name: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, name))) return dir
    if (dirname(dir) === dir) return null
  }
}

function jestPackage(module: string): Pick<ReproducerSpec, 'esm' | 'jestGlobals'> {
  const dir = nearestHolding(dirname(module), 'package.json')
  if (dir === null) return {}
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { type?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    return { esm: pkg.type === 'module', jestGlobals: { ...pkg.dependencies, ...pkg.devDependencies }['@jest/globals'] !== undefined }
  } catch (error) {
    passedOver(error)
    return {}
  }
}

function namelessWords(title: string): string {
  return `name '${title}' has no letter or digit to name a test by`
}

function writerDraft(writer: ReproducerWriter, input: Input, example: BehaviourExample, module: string, title: string): ReproducerDraft | string {
  const fileName = reproducerFileName(writer, title, module)
  if (fileName === null) return namelessWords(title)
  const { root } = anchorOf({ path: module })
  const beside = dirname(module)
  const framed = writer === 'vitest' || writer === 'jest'
  const kept = (dirs: string[]): string | undefined => dirs.map(dir => join(root, dir)).find(dir => isDirectory(dir))
  const home = !framed
    ? kept(['tests', 'test']) ?? join(root, writer === 'unittest' ? 'tests' : 'test')
    : isDirectory(join(beside, '__tests__'))
      ? join(beside, '__tests__')
      : readdirSync(beside).some(name => FRAMEWORK_TEST_FILE.test(name))
        ? beside
        : kept(['tests', 'test', '__tests__']) ?? beside
  const file = input.path !== undefined ? expandPath(input.path) : join(home, fileName)
  const extension = reproducerExtension(writer, module)
  const { holds, lane } = REPRODUCER_WRITERS[writer]
  if (!file.endsWith(extension)) return `${shownPath(file)} cannot hold it: reproduce writes ${holds}${framed ? ` of ${basename(module)}` : ''}, a ${extension} file`
  return {
    file,
    lane,
    select: path => ({ path }),
    text: async () => reproducerText({ example, writer, module, file, name: title, ...(writer === 'jest' ? jestPackage(module) : {}) }),
  }
}

function nativeDraft(
  road: Extract<ReproducerRoad, { runner: NativeRunner }>,
  anchor: Anchor,
  input: Input,
  example: BehaviourExample,
  module: string,
  title: string,
  source: () => Promise<string>,
): ReproducerDraft | string {
  const { runner } = road
  const [{ manifest }, command, holder] = runner === 'go' ? [REPRODUCER_MANIFESTS.go, 'go test', 'module'] : [REPRODUCER_MANIFESTS.rust, 'cargo test', 'package']
  const root = nearestHolding(dirname(module), manifest)
  if (root === null) return `no ${manifest} at or above ${shownPath(module)}: ${command} runs from a ${holder}`
  const workspace = runner === 'cargo' && isUnder(root, road.root) && !/^\s*\[package\]/m.test(readFileSync(join(road.root, manifest), 'utf8'))
  if (resolve(root) !== resolve(road.root) && !workspace) {
    return `${shownPath(module)} is in the ${holder} at ${shownPath(root)}, which ${command} from ${shownPath(road.root)} does not reach: run from that ${holder}`
  }
  const test = nativeTestName(runner, title)
  const file = input.path !== undefined ? expandPath(input.path) : nativeReproducerFile({ runner, name: title, module, root })
  if (test === null || file === null) return namelessWords(title)
  const node = runner === 'go' ? `${relative(road.root, dirname(file)).split(sep).join('/') || '.'}::${test}` : test
  return {
    file,
    lane: command,
    select: () => ({ ...(anchor.outside ? { path: road.root } : {}), node }),
    text: async () => nativeReproducer({ runner, example, name: title, module, source: await source(), root, manifest: readFileSync(join(root, manifest), 'utf8'), file }),
  }
}

async function reproduceCall(input: Input, context: ToolUseContext, canUseTool: CanUseToolFn, parent: AssistantMessage, startedAt: number): Promise<ToolResult<Output>> {
  const unwritten = (words: string): ToolResult<Output> => {
    const result = `${words} — nothing was written`
    return {
      data: { op: 'reproduce', result, outcome: 'failed' },
      effect: { outcome: 'failed', operation: 'test.reproduce', changedPaths: [], evidence: result.slice(0, 160), startedAt, completedAt: Date.now() },
    }
  }
  const { example } = input
  if (example === undefined) return unwritten(NO_EXAMPLE)
  const module = expandPath(example.module)
  if (!existsSync(module) || isDirectory(module)) return unwritten(`no source file at ${example.module}`)
  const kind = sourceKind(module)
  if (kind === null) return unwritten(`reproduce writes tests of Python, JavaScript, TypeScript, Go and Rust sources, and ${example.module} is not a .py, .js/.mjs/.cjs/.ts/.mts/.cts, .go or .rs file`)
  const title = input.name?.trim() || defaultReproducerName(example)
  const anchor = anchorOf({ path: input.path ?? example.module })
  const road = reproducerRoad(kind, anchor, input.framework)
  if (typeof road === 'string') return unwritten(road)
  const source = async (): Promise<string> => {
    const read = await canUseTool(ReadTool, { file_path: module }, context, parent, `${context.toolUseId ?? parent.uuid}-source`)
    if (read.behavior !== 'allow') throw new Error(read.message)
    return readFileSync(module, 'utf8')
  }
  const draft = 'writer' in road ? writerDraft(road.writer, input, example, module, title) : nativeDraft(road, anchor, input, example, module, title, source)
  if (typeof draft === 'string') return unwritten(draft)
  if (existsSync(draft.file)) return unwritten(`${shownPath(draft.file)} exists and reproduce only creates a file: pass path or name for another one`)
  const text = await draft.text()
  if ('refused' in text) return unwritten(text.refused)
  const write = { file_path: draft.file, content: text.content }
  const valid = await WriteTool.validateInput(write, context)
  if (!valid.result) return unwritten(valid.message)
  const decision = await canUseTool(WriteTool, write, context, parent, context.toolUseId ?? parent.uuid)
  if (decision.behavior !== 'allow') throw new Error(decision.message)
  const written = await WriteTool.call({ ...write, ...decision.updatedInput }, context, canUseTool, parent)
  const path = shownPath(written.data.filePath)
  const lane = resolveTestLane(anchorOf({ path: written.data.filePath }).from, input.framework)
  const profile = lane.lane === 'runner' ? lane.profile : undefined
  const call = `Test ${JSON.stringify({ op: 'run', ...(input.framework !== undefined ? { framework: input.framework } : {}), ...draft.select(path) })}`
  const pending =
    'writer' in road && road.writer === 'node-test' && profile?.runner !== 'node-test'
      ? ' once the package has a node --test profile (a "test": "node --test" script, or *.test.* files under test/, tests/, src/ or the root)'
      : profile !== undefined && profile.availability.state === 'unavailable'
        ? ` once it can run: ${profile.availability.reason} (${profile.availability.remedy})`
        : ''
  const result = [
    `reproducer ${written.data.type === 'create' ? 'written' : 'in place'}: ${path} (${draft.lane})`,
    `exercises: ${exerciseWords(example)} from ${shownPath(module)}; expected: it ${behaviourWords(example.expected)}${example.observed !== undefined ? `; reported: it ${behaviourWords(example.observed)}` : ''}`,
    `run: ${call}${pending}`,
    'two recorded runs of it on different trees: Test {"op":"compare"}',
  ].join('\n')
  return { data: { op: 'reproduce', result, outcome: 'succeeded', written: written.data.filePath }, ...(written.effect !== undefined ? { effect: written.effect } : {}) }
}

async function launchRunnerDebug(plan: {
  runner: string
  adapterKey: string
  program: string
  args: string[]
  cwd: string
  stop: { file: string; line: number; column?: number } | null
  note: string
  launchExtras?: Record<string, unknown>
}, input: Input, context: ToolUseContext, ranWithoutStop: (debuggerMissing: string, remedy: string) => Promise<{ result: string; outcome: ToolEffectOutcome; record?: TestRunRecord }>): Promise<{ result: string; outcome: ToolEffectOutcome }> {
  const owner = ownerFromToolUseContext(context)
  const sessionId = input.session ?? 'test'
  const breakpoints = new Map<string, Array<number | DapBreakpointSpec>>()
  if (input.file && input.lines?.length) breakpoints.set(expandPath(input.file), input.lines)
  else if (plan.stop) breakpoints.set(plan.stop.file, [plan.stop])
  let session
  try {
    session = await createDapSession({
      owner,
      id: sessionId,
      adapterKey: plan.adapterKey,
      program: plan.program,
      args: plan.args,
      cwd: plan.cwd,
      breakpoints: breakpoints.size ? breakpoints : undefined,
      stopOnEntry: breakpoints.size === 0,
      ...(plan.launchExtras ? { launchExtras: plan.launchExtras } : {}),
    })
  } catch (err) {
    const missing = adapterUnavailable(err)
    if (missing !== null) return ranWithoutStop(missing.debuggerMissing, missing.remedy)
    return { result: `debug unavailable: ${err instanceof Error ? err.message : String(err)}`, outcome: 'failed' }
  }
  const stop = await session.waitForStopOutcome(20_000)
  const state =
    stop.state === 'stopped'
      ? `stopped in '${stop.session.label}' — reason ${stop.info.reason}${stop.info.threadId !== undefined ? `, threadId ${stop.info.threadId}` : ''}`
      : stop.state === 'terminated'
        ? `debuggee terminated before any stop (${session.debuggeeEndDetail()}) — the test may have run to completion`
        : 'still running (no stop within 20s) — inspect with the Debug tool'
  return {
    result:
      `debugging ${input.node} (${plan.runner}) in Debug session '${sessionId}': ${state}${stop.state === 'stopped' ? `\n${plan.note}` : ''}\n` +
      `continue with the Debug tool (op:"stack"/"scopes"/"variables"/"continue"; finish with op:"disconnect", session "${sessionId}")`,
    outcome: stop.state === 'terminated' ? 'failed' : 'succeeded',
  }
}

type TestOperation = { result: string; outcome: ToolEffectOutcome; record?: TestRunRecord; check?: ToolCheck }

function checkOf(input: RunInput, op: TestOperation): ToolCheck | undefined {
  if (op.record === undefined || input.op === 'report') return undefined
  if (op.outcome === 'failed') return { verdict: 'failed', dir: op.record.cwd }
  return op.outcome === 'succeeded' && op.record.counts.passed > 0 ? { verdict: 'passed', dir: op.record.cwd } : undefined
}

function concreteSelections(input: RunInput, record: TestRunRecord, passed: string[], all: boolean): string[] {
  const { framework, command, cwd } = record
  const call = (selector: { path: string } | { node: string } | undefined) => `Test ${JSON.stringify({ op: 'run', framework, ...selector })}`
  const files = (paths: string[]) => [...new Set(paths)].map(file => {
    const local = relative(cwd, resolve(cwd, file)) || '.'
    return call({ path: local.split(sep).join('/') })
  })
  if (all) return [call(undefined)]
  if (input.op === 'run' && !input.changed) {
    if (input.node) {
      const [file, ...rest] = input.node.split('::')
      if (file && isAbsolute(file)) return [call({ node: [relative(cwd, file), ...rest].join('::') })]
      return [call({ node: input.node })]
    }
    if (input.path) return files([expandPath(input.path)])
  }
  if (framework === 'node-test' && input.op === 'rerunFailed') {
    const pattern = command.indexOf('--test-name-pattern')
    const node = pattern < 0 ? undefined : command[pattern + 1]
    return node ? [call({ node })] : []
  }
  if (framework === 'node-test' && input.changed) {
    const first = command.indexOf('--test-reporter')
    return first < 0 ? [] : files(command.slice(first + 2))
  }
  if (framework === 'jest' || framework === 'vitest' || (framework === 'pytest' && input.changed)) {
    if (passed.some(id => !id.includes('::'))) return []
    return files(passed.map(id => id.split('::')[0]!))
  }
  if (framework === 'go') {
    const dirs = command.filter(arg => arg === '.' || arg.startsWith('./')).sort((a, b) => b.length - a.length)
    return [...new Set(passed.map(id => {
      const [pkg, test] = id.split('::')
      const dir = dirs.find(d => d !== '.' && d !== './...' && pkg?.endsWith(d.slice(1))) ?? (dirs.includes('.') ? '.' : '')
      return call({ node: dir && test ? `${dir}::${test}` : test ?? id })
    }))]
  }
  return [...new Set(passed.map(node => call({ node })))]
}

function pinnedSources(input: RunInput): Pick<TestRunProvenance, 'sources'> {
  if (input.op !== 'run' || input.changed) return {}
  const anchor = anchorOf(input)
  const named = input.node === undefined ? anchor.selection : input.node.includes('::') ? input.node.slice(0, input.node.indexOf('::')) : undefined
  if (named === undefined) return {}
  const file = isAbsolute(named) ? named : resolve(anchor.root, named)
  return {
    sources: root => {
      try {
        return statSync(file).isFile() ? { [relative(root, file).split(sep).join('/')]: createHash('sha256').update(readFileSync(file)).digest('hex') } : {}
      } catch (error) {
        passedOver(error)
        return {}
      }
    },
  }
}

export async function runTestOperation(input: RunInput, context: ToolUseContext, onProgress?: ToolCallProgress): Promise<TestOperation> {
  let names: { passed: string[]; failed: string[] } | undefined
  const op = await runOp(input, context, onProgress, {
    ...provenanceOf(context),
    ...pinnedSources(input),
    cases: (passed, failed) => { names = { passed, failed } },
  })
  const check = checkOf(input, op)
  if (check && op.record && names) {
    const { framework, selection, counts } = op.record
    const all = selection === 'all' || selection.startsWith('all (')
    const selections = check.verdict === 'passed' ? concreteSelections(input, op.record, names.passed, all) : []
    check.tests = { framework, all, ...names, ...(selections.length ? { selections } : {}),
      complete: names.passed.length === counts.passed && names.failed.length === counts.failed && !counts.errored && op.record.exitCode !== null }
  }
  return check === undefined ? op : { ...op, check }
}

function runs(input: Input): input is RunInput {
  return input.op !== 'reproduce' && input.op !== 'compare'
}

export const testCall: ToolCall<Input, Output> = async (input, context, canUseTool, parentMessage, onProgress) => {
  const startedAt = Date.now()
  if (!runs(input)) return input.op === 'reproduce' ? reproduceCall(input, context, canUseTool, parentMessage, startedAt) : compareCall(input, startedAt)
  let op: TestOperation
  try {
    op = await runTestOperation(input, context, onProgress)
  } catch (err) {
    op = { result: `${input.op} failed: ${(err as Error).message}`, outcome: 'failed' }
  }
  if (op.record !== undefined && input.op !== 'report') noteObservedTestRun(ownerFromToolUseContext(context), op.record)
  const output: Output = {
    op: input.op,
    result: op.result,
    outcome: op.outcome,
    ...(op.record ? { record: op.record } : {}),
  }
  return {
    data: output,
    effect: {
      outcome: op.record && op.record.exitCode !== null && op.record.counts.failed > 0 && op.record.counts.errored === 0 && !op.record.verdictNote ? 'succeeded' : op.outcome,
      ...(op.check !== undefined ? { check: op.check } : {}),
      operation: `test.${input.op}`,
      changedPaths: [],
      evidence: op.result.split('\n')[0]?.slice(0, 160) ?? '',
      startedAt,
      completedAt: Date.now(),
      ...(op.record
        ? {
            details: {
              testRun: {
                id: op.record.id,
                framework: op.record.framework,
                counts: op.record.counts,
                failures: op.record.failures.slice(0, 20),
              },
            },
          }
        : {}),
    },
  }
}

type Anchor = { from: string; root: string; selection: string | undefined; outside: boolean }

function isUnder(target: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function projectRootOf(dir: string): string {
  return findRunnerRoot(dir) ?? findPythonProjectRoot(dir).root
}

function anchorOf(input: Pick<Input, 'path'>): Anchor {
  const here = resolve(getCwd())
  if (input.path === undefined) return { from: here, root: projectRootOf(here), selection: undefined, outside: false }
  const target = expandPath(input.path)
  const sessionRoot = projectRootOf(here)
  if (isUnder(target, here) || isUnder(target, sessionRoot)) return { from: here, root: sessionRoot, selection: target, outside: false }
  const dir = isDirectory(target) ? target : dirname(target)
  const root = projectRootOf(dir)
  return { from: dir, root, selection: resolve(target) === resolve(root) ? undefined : target, outside: true }
}

function isPathShapedNode(node: string, cwd: string = getCwd()): boolean {
  if (node.includes('::')) return false
  if (/^(?:[A-Za-z]:)?[\\/]/.test(node) || /^\.\.?[\\/]/.test(node) || /\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|cs)$/.test(node)) return true
  return /[\\/]/.test(node) && existsSync(resolve(cwd, node))
}

export const testChecks = {
  async checkPermissions(input: Input): Promise<PermissionResult> {
    if (input.op === 'report' || input.op === 'compare' || input.op === 'reproduce') {
      return { behavior: 'allow' as const, updatedInput: input }
    }
    let resolved = ''
    if (input.op === 'run') {
      try {
        const anchor = anchorOf(input)
        const { profiles } = discoverRunnerProfiles(anchor.from)
        const lane = input.profile ? undefined : resolveTestLane(anchor.from, input.framework)
        const profile = input.profile ? profiles.find(p => p.id === input.profile) : lane?.lane === 'runner' ? lane.profile : undefined
        const where = anchor.outside ? ` (in ${profile ? resolve(profile.root) : anchor.root})` : ''
        if (lane !== undefined && lane.lane !== 'runner' && lane.lane !== 'python') {
          resolved = ` (no single test runner at ${anchor.outside ? anchor.root : 'this root'} — the call names the options and runs nothing)`
        } else if (profile) {
          if (input.changed) {
            resolved = ` — will run: ${profile.command.join(' ')} + changed-file focus (targets resolve against the tree at execution)${where}`
          } else {
            const extra = input.node
              ? profile.selection === 'node-pattern'
                ? ` --test-name-pattern ${input.node}`
                : ` ${input.node}`
              : anchor.selection !== undefined
                ? ` ${input.path}`
                : ''
            resolved = ` — will run: ${profile.command.join(' ')}${extra}${where}`
          }
        } else if (!input.profile) {
          resolved = ` (python lane: the shared project interpreter${where})`
        }
      } catch (error) {
        passedOver(error)
      }
    }
    const message = `Test ${input.op}${input.node ? `: ${input.node}` : input.path ? `: ${input.path}` : input.changed ? ': changed files' : ''}${resolved || ' (runs project test code)'}`
    return { behavior: 'passthrough' as const, message, decisionReason: { type: 'other' as const, reason: message } }
  },
  async validateInput(input: Input) {
    if (input.op === 'debug' && !input.node) {
      return { result: false as const, message: 'debug requires node (the test id)', errorCode: 1 }
    }
    if (input.op === 'reproduce') {
      const fault = input.example === undefined ? NO_EXAMPLE : exampleFault(input.example)
      if (fault !== null) return { result: false as const, message: fault, errorCode: 1 }
    }
    if (input.op === 'run' && input.node !== undefined && isPathShapedNode(input.node)) {
      return { result: false as const, message: `node is a test id from discover (file::name, or a bare test name), not a path — '${input.node}' names a file or folder: drop node to run the whole profile, or pass it as path`, errorCode: 1 }
    }
    return { result: true as const }
  },
} satisfies ToolChecks<Input>
