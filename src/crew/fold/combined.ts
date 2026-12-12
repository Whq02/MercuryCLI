import { randomUUID } from 'node:crypto'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { lstatSync, realpathSync } from 'node:fs'
import { getCwd, runWithCwdOverride } from '../../platform/files/cwd.js'
import { computeWorkingTreeDigest } from '../../platform/verification/verificationState.js'
import { errorMessage } from '../../platform/errors/errors.js'
import type { TxContribution, TxReplay } from '../../integrations/ide/ideTransaction.js'
import type { CanUseToolFn, ToolCallProgress, ToolUseContext } from '../../tools/kit/tool.js'
import type { CombinedTest, FoldVerification, SelectTests } from './contracts.js'

export function sharedFiles(members: readonly TxContribution[]): string[] {
  const seen = new Set<string>()
  const common = new Set<string>()
  for (const member of members) for (const file of new Set(member.paths)) {
    if (seen.has(file)) common.add(file)
    seen.add(file)
  }
  return [...common]
}

export function repairFiles(root: string, members: readonly TxContribution[], failure: FoldVerification): string[] {
  const paths = new Set(sharedFiles(members))
  const tail = failure.outputTail ?? ''
  for (const member of members) for (const check of member.checks) {
    for (const word of check.command.match(/[\w./-]+(?:\.test|\.spec|_test)\.[\w]+/g) ?? []) {
      if (!tail.includes(word) || isAbsolute(word)) continue
      const file = resolve(root, check.dir, word)
      const local = relative(root, file)
      if (local.startsWith('..') || isAbsolute(local) || !lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue
      if (realpathSync(file) === file) paths.add(local)
    }
  }
  return [...paths]
}

function pairedTests(files: string[], members: readonly TxContribution[]): string[] {
  const known = new Set(members.flatMap(member => member.paths))
  const found = new Set<string>()
  for (const file of files) {
    const name = file.replace(/\.[^.\/\\]+$/, '')
    for (const test of known) {
      if (/(?:\.test|\.spec|_test)\.[^./\\]+$/.test(test) && (test === file || test.replace(/(?:\.test|\.spec|_test)\.[^./\\]+$/, '') === name)) found.add(test)
    }
  }
  return [...found]
}

export async function combinedPlan(members: readonly TxContribution[], configured?: string, discovery?: { root: string; select?: SelectTests | undefined }): Promise<TxReplay[]> {
  if (configured?.trim()) return [{ tool: 'Bash', command: configured, dir: '' }]
  const union = new Map<string, TxReplay>()
  const add = (check: TxReplay): void => {
    const key = JSON.stringify([check.tool, check.dir, check.command])
    if (!union.has(key)) union.set(key, check)
  }
  for (const member of members) for (const check of member.checks) add(check)
  const shared = sharedFiles(members)
  if (shared.length) {
    const paired = pairedTests(shared, members)
    const tests: readonly CombinedTest[] = discovery?.select
      ? await discovery.select(discovery.root, shared, paired)
      : paired.map(path => ({ path, dir: '' }))
    for (const { path, dir, framework } of tests) add({ tool: 'Test', command: `Test ${JSON.stringify({ op: 'run', framework, path })}`, dir })
  }
  return [...union.values()]
}

export function describeCheck(root: string, check: TxReplay): string {
  return `${resolve(root, check.dir)}: ${check.command}`
}

function localDir(root: string, dir: string): string {
  const cwd = realpathSync(resolve(root, dir))
  const path = relative(realpathSync(root), cwd)
  if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) throw new Error('the check directory is outside the combined checkout')
  return cwd
}

function checkInput(check: TxReplay): Record<string, unknown> {
  if (check.tool === 'Bash') return { command: check.command }
  if (check.command.startsWith(check.tool + ' ')) {
    const input = JSON.parse(check.command.slice(check.tool.length + 1)) as Record<string, unknown>
    if (check.tool === 'Test' && input.op === 'run') {
      const target = typeof input.path === 'string' ? input.path : typeof input.node === 'string' ? input.node.split('::')[0] : undefined
      if (input.changed || input.profile || (target && (isAbsolute(target) || /^(?:\.\.|~)(?:[\\/]|$)/.test(target)))) {
        throw new Error('this test selection was not recorded relative to the combined tree')
      }
      if (typeof input.path === 'string') localDir(getCwd(), input.path)
      return input
    }
    if ((check.tool === 'Launch' && (input.op === 'build' || input.op === 'test')) || (check.tool === 'Journey' && input.op === 'run')) return input
  }
  throw new Error(`${check.tool} cannot replay that selection on the combined tree`)
}

async function replay(check: TxReplay, context: ToolUseContext, canUseTool: CanUseToolFn, abortController: AbortController): Promise<{ ok: boolean; tail: string; incomplete: boolean }> {
  const { runToolUse } = await import('../../engine/tool-dispatch/toolExecution.js')
  const { createAssistantMessage } = await import('../../engine/message-shapes/factories.js')
  const input = checkInput(check)
  const block = { type: 'tool_use' as const, id: `combined_${randomUUID()}`, name: check.tool, input }
  const expected = JSON.stringify(input)
  const guard: CanUseToolFn = async (tool, args, ctx, message, id, force) => {
    if (tool.name !== check.tool || tool.isMcp || JSON.stringify(args) !== expected) throw new Error('the combined check changed before approval')
    const answer = await canUseTool(tool, args, ctx, message, id, force)
    if (answer.behavior === 'allow' && answer.updatedInput && JSON.stringify(answer.updatedInput) !== expected) throw new Error('the combined check changed during approval')
    return answer
  }
  const parent = createAssistantMessage({ content: [block], isVirtual: true })
  let tail = ''
  let passed: boolean | undefined
  for await (const update of runToolUse(block, parent, guard, { ...context, calledByProgram: true, abortController })) {
    if (update.message.type !== 'user') continue
    const message = update.message
    const parts = message.message.content
    if (!Array.isArray(parts)) continue
    for (const part of parts) {
      if (part.type !== 'tool_result' || part.tool_use_id !== block.id) continue
      tail = (typeof part.content === 'string' ? part.content : JSON.stringify(part.content ?? '')).slice(-1800)
      if (check.tool === 'Bash') {
        if (update.shellRun?.code != null) passed = update.shellRun.code === 0 && !part.is_error
      } else {
        const result = message.toolUseResult as { outcome?: string; record?: { counts?: { passed: number } } } | undefined
        if (result?.outcome === 'succeeded' && !part.is_error && (check.tool !== 'Test' || (result.record?.counts?.passed ?? 0) > 0)) passed = true
        if (result?.outcome === 'failed') passed = false
      }
    }
  }
  return { ok: passed === true, incomplete: passed === undefined, tail }
}

export type CombinedRun = (root: string, plan: TxReplay[], limitMs: number) => Promise<FoldVerification>

export function combinedRunner(context: ToolUseContext, canUseTool: CanUseToolFn, progress?: ToolCallProgress): CombinedRun {
  return async (root, plan, limitMs) => {
    const start = Date.now()
    const controller = new AbortController()
    const cut = () => controller.abort()
    const signal = context.abortController.signal
    signal.addEventListener('abort', cut, { once: true })
    if (signal.aborted) cut()
    const timer = setTimeout(cut, limitMs)
    const before = computeWorkingTreeDigest(root, { fresh: true })
    let command = ''
    try {
      for (const [index, check] of plan.entries()) {
        command = describeCheck(root, check)
        const line = `Check ${index + 1}/${plan.length} · ${command}`
        progress?.({ toolUseID: `combined-${index}`, data: { type: 'test_progress', line, elapsedTimeSeconds: Math.round((Date.now() - start) / 1000) } })
        if (controller.signal.aborted) return { state: 'timed_out', command, outputTail: 'Combined check incomplete: stopped before it ran.' }
        const result = await runWithCwdOverride(localDir(root, check.dir), () => replay(check, context, canUseTool, controller))
        if (controller.signal.aborted) return { state: 'timed_out', command, outputTail: 'Combined check incomplete: interrupted or timed out.' }
        if (!result.ok) return { state: 'failed', command, exitCode: null, outputTail: `${result.incomplete ? 'Combined check incomplete: refused or no verdict. ' : ''}${result.tail}` }
      }
      if (before !== null && before !== computeWorkingTreeDigest(root, { fresh: true })) return { state: 'failed', command, outputTail: 'Combined check incomplete: the files changed during verification.' }
      return { state: 'verified', command: plan.map(check => describeCheck(root, check)).join('; '), durationMs: Date.now() - start, exitCode: 0 }
    } catch (error) {
      return { state: 'failed', command, outputTail: `Combined check incomplete: ${errorMessage(error)}` }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cut)
    }
  }
}
