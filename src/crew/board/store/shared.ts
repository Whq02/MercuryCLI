import { createHash } from 'node:crypto'
import type { BoardEvent, BoardPost } from '../contracts.js'
import { withoutRecordHeads } from '../../payloads/contracts.js'

export const digest = (text: string): string => createHash('sha256').update(text).digest('hex')
export const normalize = (input: BoardPost) => ({
  clientOpId: input.clientOpId, kind: input.kind, text: withoutRecordHeads(input.text),
  ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
  ...(input.replyTo === undefined ? {} : { replyTo: input.replyTo }),
  ...(input.corrects === undefined ? {} : { corrects: input.corrects }),
  ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
  ...(input.about === undefined ? {} : { about: withoutRecordHeads(input.about) }),
  ...(input.lifecycle === undefined ? {} : { lifecycle: input.lifecycle }),
  mentions: [...new Set([...(input.mentions ?? []), ...(input.to ?? []), ...Array.from(input.text.matchAll(/(?<![\w@])@([\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu), match => match[1]!.replace(/[.]+$/, ''))].map(name => name.replace(/^@/, '')))].sort(),
  relatedTasks: [...new Set(input.relatedTasks ?? [])].sort(),
  files: [...new Set(input.files ?? [])].sort(), refs: input.refs ?? [],
  ...(input.payloads?.length ? { payloads: [...input.payloads] } : {}),
})
export const validTeam = (team: string): boolean => /^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,79}$/u.test(team) && !['all', 'general'].includes(team.toLowerCase())
export const withoutParkedResult = (event: BoardEvent): BoardEvent => (event.lifecycle?.kind === 'parked' ? { ...event, lifecycle: { kind: 'parked', event: event.lifecycle.event } } : event)
