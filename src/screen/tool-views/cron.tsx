import * as React from 'react'
import { MessageResponse } from './kit/MessageResponse.js'
import { Box, Text } from '../themedRenderer.js'
import {
  CRON_CREATE_TOOL_META,
  CRON_DELETE_TOOL_META,
  CRON_LIST_TOOL_META,
} from '../../tools/kit/meta/cron.js'
import type { CreateOutput } from '../../tools/cron/CronCreateTool.js'
import type { DeleteOutput } from '../../tools/cron/CronDeleteTool.js'
import type { ListOutput } from '../../tools/cron/CronListTool.js'
import type { ToolView } from './contract.js'

const HEADER_PROMPT_CHARS = 60

type CreateHeaderInput = { cron?: string; at?: string; delayMinutes?: number; prompt?: string }

function Row({ children }: { children: React.ReactNode }): React.ReactNode {
  return (
    <MessageResponse height={1}>
      <Text>{children}</Text>
    </MessageResponse>
  )
}

const Dim = ({ children }: { children: React.ReactNode }): React.ReactNode => <Text dimColor>{children}</Text>

const quoted = (title: string | undefined): string => (title === undefined ? '' : ` "${title}"`)

const scheduleSpelling = (input: CreateHeaderInput): string => {
  if (input.cron !== undefined) return input.cron
  if (input.at !== undefined) return `at ${input.at}`
  if (input.delayMinutes !== undefined) return `in ${input.delayMinutes} min`
  return ''
}

const cutPrompt = (prompt: string): string =>
  prompt.length > HEADER_PROMPT_CHARS ? `${prompt.slice(0, HEADER_PROMPT_CHARS)}…` : prompt

function renderCreateToolUseMessage(input?: CreateHeaderInput): React.ReactNode {
  const spelling = scheduleSpelling(input ?? {})
  return input?.prompt ? `${spelling}: ${cutPrompt(input.prompt)}` : spelling
}

type CreateVerdict = 'scheduled' | 'queued' | 'submitted'

const CREATE_ROWS: Record<CreateVerdict, (output: CreateOutput) => React.ReactNode> = {
  scheduled: output => (
    <Row>
      Scheduled <Text bold>{output.id}</Text>{quoted(output.title)} <Dim>({output.nextFireLocal})</Dim>
    </Row>
  ),
  queued: output => (
    <Row>
      Queued, not confirmed <Dim>({output.humanSchedule})</Dim>
    </Row>
  ),
  submitted: output => (
    <Row>
      Schedule{quoted(output.title)} submitted <Dim>({output.humanSchedule})</Dim>
    </Row>
  ),
}

const verdictOf = (output: CreateOutput): CreateVerdict => (output.state === 'scheduled' || output.state === 'queued' ? output.state : 'submitted')

function renderCreateResultMessage(output: CreateOutput): React.ReactNode {
  return CREATE_ROWS[verdictOf(output)](output)
}

function renderDeleteToolUseMessage(input?: { id?: string }): React.ReactNode {
  return input?.id ?? ''
}

function renderDeleteResultMessage(output: DeleteOutput): React.ReactNode {
  return (
    <Row>
      Cancel submitted for <Text bold>{output.id}</Text>
    </Row>
  )
}

function renderListToolUseMessage(): React.ReactNode {
  return ''
}

function ScheduleLine({ row }: { row: NonNullable<ListOutput['schedules']>[number] }): React.ReactNode {
  return (
    <Text>
      <Text bold>{row.id}</Text>{row.title !== undefined ? ` · ${row.title}` : ''} <Dim>{row.when}</Dim>
    </Text>
  )
}

function renderListResultMessage(output: ListOutput): React.ReactNode {
  if (!output.rosterKnown) {
    return (
      <Row>
        <Dim>No roster yet</Dim>
      </Row>
    )
  }
  const schedules = output.schedules ?? []
  if (schedules.length === 0) {
    return (
      <Row>
        <Dim>No schedules</Dim>
      </Row>
    )
  }
  return (
    <MessageResponse>
      <Box flexDirection="column">
        {schedules.map(row => (
          <ScheduleLine key={row.id} row={row} />
        ))}
      </Box>
    </MessageResponse>
  )
}

export const cronCreateToolView: ToolView<CreateHeaderInput, CreateOutput> = {
  name: CRON_CREATE_TOOL_META.name,
  userFacingName: CRON_CREATE_TOOL_META.userFacingName,
  renderToolUseMessage: renderCreateToolUseMessage,
  renderToolResultMessage: renderCreateResultMessage,
}

export const cronDeleteToolView: ToolView<{ id?: string }, DeleteOutput> = {
  name: CRON_DELETE_TOOL_META.name,
  userFacingName: CRON_DELETE_TOOL_META.userFacingName,
  renderToolUseMessage: renderDeleteToolUseMessage,
  renderToolResultMessage: renderDeleteResultMessage,
}

export const cronListToolView: ToolView<Record<string, unknown>, ListOutput> = {
  name: CRON_LIST_TOOL_META.name,
  userFacingName: CRON_LIST_TOOL_META.userFacingName,
  renderToolUseMessage: renderListToolUseMessage,
  renderToolResultMessage: renderListResultMessage,
}
