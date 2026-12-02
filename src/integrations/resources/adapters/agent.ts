
import { existsSync, realpathSync } from 'node:fs'
import {
  readCrewmateTranscript,
  transcriptEndWords,
  type CrewmateTranscriptView,
} from '../../../crew/crewmates/crewmateTranscriptReader.js'
import type { AgentId } from '../../../sessions/transcripts/ids.js'
import { getCrewmateTranscriptPath } from '../../../sessions/transcripts/paths.js'
import { historyTail } from '../../../sessions/transcripts/historyParts.js'
import { getTaskOutputPath } from '../../../engine/task-framework/diskOutput.js'
import {
  boundedTextView,
  formatRef,
  pageHint,
  type ParsedRef,
  type ResourceAdapter,
  type ResourceContext,
  type ResourceResult,
} from '../contracts.js'
import { recordIdNamesNoPath } from '../referencePaths.js'
import { fieldsOf, readPointer } from '../jsonPointer.js'
import { readCrewmateResultFile, type CrewmateResultFile } from '../../../tools/crewmate/resultFile.js'

export const AGENT_TAIL_READ_CAP_BYTES = 512 * 1024

export function readTailWindow(path: string, cap: number = AGENT_TAIL_READ_CAP_BYTES): { text: string; total: number; cut: boolean } {
  const resolved = realpathSync(path)
  const { bytes, skipped } = historyTail(resolved, cap)
  const total = skipped + bytes.length
  let text = bytes.toString('utf8')
  if (skipped > 0) {
    const newline = text.indexOf('\n')
    if (newline >= 0) text = text.slice(newline + 1)
  }
  return { text, total, cut: skipped > 0 }
}

import { agentStatusWord } from './agentStatusWord.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
export { agentStatusWord } from './agentStatusWord.js'

interface TaskRow {
  id: string
  type: string
  status: string
  description: string
  startTime: number
  endTime?: number
  outputFile?: string
}

function tasksFrom(ctx: ResourceContext): TaskRow[] | null {
  if (!ctx.getAppState) return null
  try {
    const state = ctx.getAppState() as { tasks?: Record<string, TaskRow> }
    if (!state || typeof state !== 'object' || !state.tasks) return null
    return Object.values(state.tasks)
  } catch (error) {
    passedOver(error)
    return null
  }
}

function contentPathFor(id: string, task: TaskRow | undefined): string | null {
  const candidates: string[] = []
  try {
    candidates.push(getCrewmateTranscriptPath(id as AgentId))
  } catch (error) {
    passedOver(error)
  }
  if (task?.outputFile) candidates.push(task.outputFile)
  try {
    candidates.push(getTaskOutputPath(id))
  } catch (error) {
    passedOver(error)
  }
  for (const p of candidates) {
    try {
      if (existsSync(p)) return p
    } catch (error) {
      passedOver(error)
    }
  }
  return null
}

function reportText(view: CrewmateTranscriptView, running: boolean): string {
  const lines: string[] = []
  if (view.finalText) {
    lines.push(view.finalText)
    if (view.finalTextTruncated) {
      lines.push('', `[report truncated at cap — full stream behind this ref without ?child=report]`)
    }
    if (running) {
      lines.push('', `[crewmate still RUNNING — this is the latest text, not a final report]`)
    }
  } else {
    lines.push(
      running
        ? '(no report yet — the crewmate is still running; latest activity below)'
        : '(the crewmate produced no final text — activity summary below)',
    )
    const recent = view.toolCalls.slice(-5)
    for (const c of recent) {
      lines.push(`  ${c.name}(${c.inputSummary})${c.isError ? ' [ERROR]' : ''}`)
    }
  }
  if (view.truncatedRead) {
    lines.push('', `[transcript exceeded the full-read ceiling — head+tail windows were read]`)
  }
  return lines.join('\n')
}

async function typedResultOf(agentId: string): Promise<CrewmateResultFile | null> {
  try {
    return await readCrewmateResultFile(agentId as AgentId)
  } catch (error) {
    passedOver(error)
    return null
  }
}

function typedResultField(agentId: string, pointer: string, ref: ParsedRef, file: CrewmateResultFile | null, task: TaskRow | undefined): ResourceResult {
  const prose = `its prose report is at mercury://agent/${agentId}?child=report`
  if (file === null) {
    return {
      state: 'absent',
      note: task?.status === 'running'
        ? `crewmate '${agentId}' is still running: its typed result is written when its run ends`
        : `crewmate '${agentId}' has no typed result on disk; ${prose}`,
    }
  }
  if (file.data === undefined) {
    return {
      state: 'absent',
      note: `crewmate '${agentId}' ended with no checked result (status ${file.status}${file.issues !== undefined ? `: ${file.issues}` : ''}); ${prose}`,
    }
  }
  const read = readPointer(file.data, pointer)
  if (!read.found) {
    const top = fieldsOf(file.data)
    const there = read.stoppedAt === '' ? '' : ` Under '${read.stoppedAt}' there ${read.fieldsThere.length > 0 ? `is ${read.fieldsThere.join(', ')}` : 'are no fields'}.`
    return {
      state: 'absent',
      note: `no field '${pointer}' in the checked result of crewmate '${agentId}'. Its top-level fields are ${top.length > 0 ? top.join(', ') : '(none)'}.${there}`,
    }
  }
  const view = boundedTextView(typeof read.value === 'string' ? read.value : (JSON.stringify(read.value, null, 2) ?? 'null'), ref.selectors, 200)
  const shown = view.text ? view.text.split('\n').length : 0
  const hint = pageHint(view.page, shown)
  return {
    state: 'ok',
    resource: {
      ref: ref.canonical,
      kind: 'agent',
      title: `${agentId} — ${pointer === '' ? 'checked result' : pointer}`,
      summary: `${file.status} · ${file.contract?.source ?? 'no'} contract · ${file.road.route}${file.run.yielded === file.status ? '' : ` · accepted ${file.acceptedAt}; the latest run ${file.run.ended} and yielded ${file.run.yielded}`}`,
      version: `${file.status}-${file.acceptedAt ?? file.settledAt}`,
      mutable: false,
      text: view.text + (hint ? `\n${hint}` : ''),
      structured: { id: agentId, pointer, status: file.status, value: read.value },
    },
  }
}

export const agentAdapter: ResourceAdapter = {
  kind: 'agent',
  describe:
    'session crewmates/processes + their output (mercury://agent/<taskId>; final report via ?child=report; one field of the checked result via mercury://agent/<taskId>/<json-pointer>)',
  async resolve(ref: ParsedRef, ctx: ResourceContext): Promise<ResourceResult> {
    const tasks = tasksFrom(ctx)
    if (tasks === null) {
      return {
        state: 'unavailable',
        note: 'agent refs need a live session context (no AppState reader here)',
      }
    }
    if (ref.id === '') {
      return {
        state: 'ok',
        resource: {
          ref: 'mercury://agent',
          kind: 'agent',
          title: 'session crewmates + processes',
          summary: `${tasks.length} task(s) · ${tasks.filter(t => t.status === 'running').length} running`,
          mutable: false,
          children: tasks.slice(0, 50).map(t => ({
            ref: formatRef('agent', t.id),
            title: `${t.id} (${t.type})`,
            summary: `${agentStatusWord(t.status)} · ${t.description.slice(0, 80)}`,
          })),
        },
      }
    }
    const slash = ref.id.indexOf('/')
    const agentId = slash === -1 ? ref.id : ref.id.slice(0, slash)
    if (!recordIdNamesNoPath(agentId)) {
      return { state: 'absent', note: `no crewmate/process '${agentId}' in this session and no record on disk` }
    }
    const task = tasks.find(t => t.id === agentId)
    const typed = await typedResultOf(agentId)
    if (slash !== -1) return typedResultField(agentId, ref.id.slice(slash + 1), ref, typed, task)
    const contentPath = contentPathFor(ref.id, task)

    if (ref.selectors.child === 'report') {
      if (!contentPath) {
        return {
          state: 'absent',
          note: task
            ? `crewmate '${ref.id}' (${task.status}) has produced no output/transcript yet`
            : `no crewmate/process '${ref.id}' in this session and no transcript on disk`,
        }
      }
      const view = await readCrewmateTranscript(contentPath)
      if (!view) {
        return { state: 'absent', note: `transcript for '${ref.id}' is unreadable (${contentPath})` }
      }
      const running = task?.status === 'running'
      const status = task ? agentStatusWord(task.status) : transcriptEndWords(view.end)
      return {
        state: 'ok',
        resource: {
          ref: `${ref.canonical}?child=report`,
          kind: 'agent',
          title: `${ref.id} — final report`,
          summary: `${status}${running ? ' · REPORT NOT FINAL' : ''} · ${view.toolCallsTotal}${view.truncatedRead ? '+' : ''} tool call(s) · ${view.entryCount}${view.truncatedRead ? '+' : ''} entries`,
          version: `${status}-${view.entryCount}`,
          mutable: false,
          text: reportText(view, running),
          structured: {
            id: ref.id,
            status,
            running,
            hasFinalText: view.finalText !== undefined,
            finalTextTruncated: view.finalTextTruncated === true,
            truncatedRead: view.truncatedRead === true,
            toolCallsTotal: view.toolCallsTotal,
            model: view.model,
          },
        },
      }
    }

    if (!task && !contentPath) {
      return {
        state: 'absent',
        note: `no crewmate/process '${ref.id}' in this session and no record on disk`,
      }
    }
    let outputTail = '(no output file)'
    let page: { cursor: number; hasMore: boolean; total: number } | undefined
    if (contentPath) {
      try {
        const window = readTailWindow(contentPath)
        const view = boundedTextView(window.text, ref.selectors, 100, {
          defaultToTail: true,
        })
        page = view.page
        const shown = view.text ? view.text.split('\n').length : 0
        const hint = pageHint(view.page, shown)
        const cutNote = window.cut
          ? `\n[tail window: the last ${Math.round(window.text.length / 1024)} KB of ${Math.round(window.total / 1024)} KB — the cursor pages within it]`
          : ''
        outputTail = (view.text || '(empty output)') + (hint ? `\n${hint}` : '') + cutNote
      } catch {
        outputTail = '(output not readable — the task may not have produced any)'
      }
    } else {
      outputTail = '(output not readable — the task may not have produced any)'
    }
    const status = task
      ? agentStatusWord(task.status)
      : transcriptEndWords(contentPath ? (await readCrewmateTranscript(contentPath))?.end : undefined)
    const elapsed = task ? (task.endTime ?? Date.now()) - task.startTime : undefined
    return {
      state: 'ok',
      resource: {
        ref: ref.canonical,
        kind: 'agent',
        title: task ? `${task.id} (${task.type})` : `${ref.id} (agent)`,
        summary: task
          ? `${status} · ${Math.round((elapsed ?? 0) / 1000)}s · ${task.description.slice(0, 100)}`
          : status,
        version: task
          ? `${status}-${task.endTime ?? 'live'}`
          : `${status}-${page?.total ?? 0}`,
        mutable: false,
        text: outputTail,
        children: [
          {
            ref: `${ref.canonical}?child=report`,
            title: 'final report',
            summary: 'the crewmate\'s final text via the canonical transcript projection',
          },
          ...(typed !== null
            ? [{
                ref: `${ref.canonical}/`,
                title: 'checked result',
                summary: typed.data === undefined ? typed.status : `${typed.status} · fields ${fieldsOf(typed.data).join(', ')} · one field via ${ref.canonical}/<field>`,
              }]
            : []),
        ],
        structured: {
          id: ref.id,
          type: task?.type ?? 'agent',
          status,
          ...(elapsed !== undefined ? { elapsedMs: elapsed } : {}),
          ...(page ? { page } : {}),
        },
      },
    }
  },
}
