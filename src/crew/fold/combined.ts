import { randomUUID } from 'node:crypto'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { lstatSync, realpathSync } from 'node:fs'
import { toPosixSeparators } from '../../platform/host-os/paths.js'
import { getCwd, runWithCwdOverride } from '../../platform/files/cwd.js'
import { computeWorkingTreeDigest } from '../../platform/verification/verificationState.js'
import { errorMessage } from '../../platform/errors/errors.js'
import type { TxContribution, TxReplay } from '../../integrations/ide/ideTransaction.js'
import type { CanUseToolFn, ToolCallProgress, ToolUseContext } from '../../tools/kit/tool.js'
import type { CombinedDiscovery, CombinedTest, FoldVerification, ImportLink, Reached } from './contracts.js'

const NEAREST_MEETINGS = 8
const FAR_TESTS = 8
const LISTED_LIMITS = 3

export type Meeting = { file: string; distance: number; sides: Array<ImportLink & { lane: string }>; ends: string[] }
export type CombinedPlan = { checks: TxReplay[]; files: string[]; notes: string[] }

function contributionPaths(member: TxContribution): string[] {
  return member.paths.map(path => toPosixSeparators(path))
}

export function sharedFiles(members: readonly TxContribution[]): string[] {
  const seen = new Set<string>()
  const common = new Set<string>()
  for (const member of members) for (const file of new Set(contributionPaths(member))) {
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
      if (realpathSync(file) === file) paths.add(toPosixSeparators(local))
    }
  }
  return [...paths]
}

function pairedTests(files: string[], members: readonly TxContribution[]): string[] {
  const known = new Set(members.flatMap(contributionPaths))
  const found = new Set<string>()
  for (const file of files) {
    const name = file.replace(/\.[^.\/\\]+$/, '')
    for (const test of known) {
      if (/(?:\.test|\.spec|_test)\.[^./\\]+$/.test(test) && (test === file || test.replace(/(?:\.test|\.spec|_test)\.[^./\\]+$/, '') === name)) found.add(test)
    }
  }
  return [...found]
}

export function meetings(members: readonly TxContribution[], reach: readonly Reached[]): Meeting[] {
  const end = (link: ImportLink): string => link.named === undefined ? link.chain.at(-1)! : `\0${link.named}`
  const steps = (link: ImportLink | undefined): number => link === undefined ? Infinity : link.chain.length + (link.named === undefined ? 0 : 1)
  const rows = new Map(reach.map(row => [row.file, row.links.map(links => new Map(links.map(link => [end(link), link])))]))
  const toward = (file: string | undefined, member: number, to: string): number => steps(file === undefined ? undefined : rows.get(file)?.[member]?.get(to))
  const found: Meeting[] = []
  for (const [file, links] of rows) {
    const sides = new Map<number, ImportLink>()
    const ends = new Set<string>()
    let distance = Infinity
    for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) {
      for (const [toLeft, left] of links[i] ?? []) for (const [toRight, right] of links[j] ?? []) {
        const apart = steps(left) + steps(right)
        if ([left.chain[1], right.chain[1]].some(next => toward(next, i, toLeft) + toward(next, j, toRight) < apart)) continue
        for (const [member, link] of [[i, left], [j, right]] as const) {
          if (steps(link) < steps(sides.get(member))) sides.set(member, link)
          if (link.named === undefined) ends.add(link.chain.at(-1)!)
        }
        distance = Math.min(distance, apart - 2)
      }
    }
    if (sides.size) found.push({ file, distance, sides: [...sides].sort(([a], [b]) => a - b).map(([member, link]) => ({ lane: members[member]!.lane, ...link })), ends: [...ends] })
  }
  return found.sort((a, b) => a.distance - b.distance || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
}

function meetingWords(meeting: Meeting): string {
  const own = meeting.sides.filter(side => side.chain.length === 1 && side.named === undefined).map(side => side.lane)
  const reached = meeting.sides.filter(side => side.chain.length > 1 || side.named !== undefined).map(side => {
    const through = side.named === undefined ? side.chain.slice(1, -1) : side.chain.slice(1)
    return `${side.named === undefined ? side.chain.at(-1) : `the package ${side.named}`} (${side.lane}${through.length ? ` through ${through.join(', ')}` : ''})`
  })
  return `Contributions meet in ${meeting.file}${own.length ? ` (${own.join(', ')})` : ''}, which imports ${reached.join(' and ')}.`
}

export async function combinedPlan(members: readonly TxContribution[], configured?: string, discovery?: CombinedDiscovery & { root: string }): Promise<CombinedPlan> {
  const shared = sharedFiles(members)
  if (configured?.trim()) return { checks: [{ tool: 'Bash', command: configured, dir: '' }], files: shared, notes: [] }
  const union = new Map<string, TxReplay>()
  const add = (check: TxReplay): void => {
    const key = JSON.stringify([check.tool, check.dir, check.command])
    if (!union.has(key)) union.set(key, check)
  }
  for (const member of members) for (const check of member.checks) add(check)
  const reached = discovery && members.filter(member => member.paths.length).length > 1 ? await discovery.reach(discovery.root, members.map(contributionPaths)) : undefined
  const met = reached ? meetings(members, reached.files).filter(meeting => !shared.includes(meeting.file)) : []
  const near = met.slice(0, NEAREST_MEETINGS)
  const related = [...shared, ...near.map(meeting => meeting.file)]
  const notes = near.map(meetingWords)
  if (met.length > near.length) notes.push(`${met.length - near.length} more ${met.length - near.length === 1 ? 'file imports' : 'files import'} files of two contributors; the ${near.length} nearest selected tests.`)
  if (related.length) {
    const paired = pairedTests(related, members)
    const tests: readonly CombinedTest[] = discovery ? await discovery.tests(discovery.root, related, paired) : paired.map(path => ({ path, dir: '' }))
    const far = tests.filter(test => test.between).sort((a, b) => a.between! - b.between! || (join(a.dir, a.path) < join(b.dir, b.path) ? -1 : 1))
    const left = new Set(far.slice(FAR_TESTS))
    for (const test of tests) if (!left.has(test)) add({ tool: 'Test', command: `Test ${JSON.stringify({ op: 'run', framework: test.framework, path: test.path })}`, dir: test.dir })
    if (near.length && !tests.length) notes.push(`No test was found that imports ${near.map(meeting => meeting.file).join(', ')}, directly or through other files.`)
    if (left.size) notes.push(`${left.size} more ${left.size === 1 ? 'test reaches' : 'tests reach'} these files through other files; the ${FAR_TESTS} nearest were added.`)
  }
  const limits = reached?.limits ?? []
  for (const limit of limits.slice(0, LISTED_LIMITS)) notes.push(`Imports were not read in full: ${limit}.`)
  if (limits.length > LISTED_LIMITS) notes.push(`${limits.length - LISTED_LIMITS} more ${limits.length - LISTED_LIMITS === 1 ? 'limit of that read is' : 'limits of that read are'} not listed.`)
  return { checks: [...union.values()], files: [...new Set([...related, ...near.flatMap(meeting => meeting.ends)])], notes }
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

export type CombinedRun = (root: string, plan: CombinedPlan, limitMs: number) => Promise<FoldVerification>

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
      for (const [index, check] of plan.checks.entries()) {
        command = describeCheck(root, check)
        const line = `Check ${index + 1}/${plan.checks.length} · ${command}`
        progress?.({ toolUseID: `combined-${index}`, data: { type: 'test_progress', line, elapsedTimeSeconds: Math.round((Date.now() - start) / 1000) } })
        if (controller.signal.aborted) return { state: 'timed_out', command, outputTail: 'Combined check incomplete: stopped before it ran.' }
        const result = await runWithCwdOverride(localDir(root, check.dir), () => replay(check, context, canUseTool, controller))
        if (controller.signal.aborted) return { state: 'timed_out', command, outputTail: 'Combined check incomplete: interrupted or timed out.' }
        if (!result.ok) return { state: 'failed', command, exitCode: null, outputTail: `${result.incomplete ? 'Combined check incomplete: refused or no verdict. ' : ''}${result.tail}` }
      }
      if (before !== null && before !== computeWorkingTreeDigest(root, { fresh: true })) return { state: 'failed', command, outputTail: 'Combined check incomplete: the files changed during verification.' }
      return { state: 'verified', command: plan.checks.map(check => describeCheck(root, check)).join('; '), durationMs: Date.now() - start, exitCode: 0 }
    } catch (error) {
      return { state: 'failed', command, outputTail: `Combined check incomplete: ${errorMessage(error)}` }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cut)
    }
  }
}
