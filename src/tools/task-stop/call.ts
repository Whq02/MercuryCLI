import {
  finishedCrewmateFromRow,
  finishedCrewmateWords,
  finishedShellFromRow,
  finishedShellWords,
  finishedTaskOnDisk,
  isPausedCrewmateRow,
  stopTask,
  stoppedWhilePausedWords,
  type FinishedCrewmate,
  type FinishedShell,
  bareMissWords,
  resolveStopTargetId,
} from '../../engine/tasks/stopTask.js'
import type { ToolCall, ToolChecks, ToolUseContext, ValidationResult } from '../kit/tool.js'
import { settledStopSentence } from './stopSettlement.js'
import type { Output, InputSchema } from './TaskStopTool.js'
import type { z } from 'zod/v4'
import { isCrewmateTask } from '../../engine/tasks/local-agent/crewmateTask.js'
import { isLocalShellTask, type LocalShellTaskState } from '../../engine/tasks/local-shell/shellTaskState.js'
import { isTerminalTaskStatus, type TaskStateBase } from '../../engine/tasks/taskBase.js'

function alreadyFinishedOutput(shell: FinishedShell): Output {
  return {
    message: finishedShellWords(shell),
    task_id: shell.taskId,
    task_type: 'local_bash',
    command: shell.command,
    already_finished: shell.ended,
    finished_at: new Date(shell.endedAt).toISOString(),
    ...(shell.outputPath !== undefined ? { output_path: shell.outputPath } : {}),
    ...(shell.exitCode !== undefined ? { exit_code: shell.exitCode } : {}),
  }
}

function alreadyFinishedCrewmateOutput(agent: FinishedCrewmate, message: string): Output {
  return {
    message,
    task_id: agent.taskId,
    task_type: 'local_agent',
    ...(agent.description !== undefined ? { command: agent.description } : {}),
    already_finished: agent.ended,
    ...(agent.endedAt !== undefined ? { finished_at: new Date(agent.endedAt).toISOString() } : {}),
    output_path: agent.outputPath,
  }
}

export const taskStopCall: ToolCall<Input, Output> = async (input, context) => {
  const taskId = targetIdOf(input, context)
  if (!taskId) {
    throw new Error('Either task_id or shell_id is required.')
  }
  const task = context.getAppState().tasks?.[taskId]
  const refusal = childStopRefusal(context, task)
  if (refusal !== null) {
    throw new Error(refusal)
  }
  if (!task) {
    const onDisk = await finishedTaskOnDisk(taskId)
    if (onDisk !== null) {
      if (onDisk.kind === 'shell') {
        return { data: alreadyFinishedOutput(onDisk.shell) }
      }
      return { data: alreadyFinishedCrewmateOutput(onDisk.agent, `${onDisk.words}; nothing was stopped`) }
    }
  }
  if (isFinishedShellRow(task)) {
    return { data: alreadyFinishedOutput(finishedShellFromRow(task)) }
  }
  if (isFinishedCrewmateRow(task) && !isPausedCrewmateRow(task)) {
    const agent = finishedCrewmateFromRow(task)
    return { data: alreadyFinishedCrewmateOutput(agent, finishedCrewmateWords(agent)) }
  }
  const stopped = await stopTask(taskId, {
    getAppState: context.getAppState,
    setAppState: context.setAppState,
  })
  if (stopped.pausedStop !== undefined) {
    return {
      data: {
        message: stoppedWhilePausedWords(stopped.taskId, stopped.pausedStop),
        task_id: stopped.taskId,
        task_type: stopped.taskType,
        command: stopped.command,
      },
    }
  }
  let message = `Stopped task ${stopped.taskId} (${stopped.command}).`
  const settlement = stopped.settlement
  if (settlement !== undefined) {
    if (settlement.settled) {
      message += settledStopSentence(settlement)
      if (settlement.processesEnded !== undefined) {
        const unit = settlement.processesEnded === 1 ? 'process' : 'processes'
        const survivorsClause = settlement.processSurvivors
          ? `; ${settlement.processSurvivors} did not confirm ending within the reap bound`
          : ''
        message += ` The stop ended ${settlement.processesEnded} ${unit}${survivorsClause}.`
      }
    } else {
      message +=
        ' The kill was issued but the process had not settled within the grace window; it may still be terminating.'
    }
  }
  return {
    data: {
      message,
      task_id: stopped.taskId,
      task_type: stopped.taskType,
      command: stopped.command,
      ...(settlement !== undefined
        ? {
            settled: settlement.settled,
            ...(settlement.exitCode !== undefined ? { exit_code: settlement.exitCode } : {}),
            ...(settlement.interrupted !== undefined ? { interrupted: settlement.interrupted } : {}),
            ...(settlement.processesEnded !== undefined
              ? { processes_ended: settlement.processesEnded }
              : {}),
            ...(settlement.processSurvivors !== undefined
              ? { process_survivors: settlement.processSurvivors }
              : {}),
          }
        : {}),
    },
  }
}

type Input = z.infer<InputSchema>

function taskIdOf(input: Partial<Input> | undefined): string | undefined {
  return input?.task_id ?? input?.shell_id
}

function targetIdOf(input: Partial<Input> | undefined, context: ToolUseContext): string | undefined {
  const raw = taskIdOf(input)
  return raw === undefined ? undefined : resolveStopTargetId(raw, context.getAppState())
}

function isFinishedShellRow(task: unknown): task is LocalShellTaskState {
  return isLocalShellTask(task) && isTerminalTaskStatus(task.status)
}

function isFinishedCrewmateRow(task: unknown): task is TaskStateBase & { type: 'local_agent' } {
  return isCrewmateTask(task) && isTerminalTaskStatus(task.status)
}

function childStopRefusal(context: ToolUseContext, task: unknown): string | null {
  if (context.agentId === undefined) return null
  return isLocalShellTask(task) && task.agentId === context.agentId
    ? null
    : 'A crewmate can stop only its own background command.'
}

export const taskStopChecks = {
  async validateInput(input: Input, context: ToolUseContext): Promise<ValidationResult> {
    const taskId = targetIdOf(input, context)
    if (!taskId) {
      return {
        result: false,
        message: 'Either task_id or shell_id is required.',
        errorCode: 1,
      }
    }
    const task = context.getAppState().tasks?.[taskId]
    const refusal = childStopRefusal(context, task)
    if (refusal !== null) {
      return {
        result: false,
        message: refusal,
        errorCode: 4,
      }
    }
    if (!task) {
      const onDisk = await finishedTaskOnDisk(taskId)
      if (onDisk !== null) return { result: true }
      return {
        result: false,
        message: bareMissWords(taskId),
        errorCode: 1,
      }
    }
    if (task.status !== 'running' && !isFinishedShellRow(task) && !isFinishedCrewmateRow(task)) {
      return {
        result: false,
        message: `Task ${taskId} is not running (status: ${task.status})`,
        errorCode: 3,
      }
    }
    return { result: true }
  },
} satisfies ToolChecks<Input>
