import os from 'node:os'
import * as React from 'react'
import { Text } from '../themedRenderer.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { formatClock, replyAddressLine } from '../../engine/message-shapes/replyAddress.js'
import { FAINT } from '../theme/mercuryPalette.js'
import { truncateToWidth } from '../theme/glyphs.js'
import { useSessionAccent } from '../widgets/sessionAccent.js'
import { useMercuryTokens } from '../widgets/useMercuryTokens.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'


type MessageRole = 'user' | 'assistant'

export const AttachedViewContext = React.createContext<boolean>(false)

export const NameplateAccentContext = React.createContext<string | null>(null)

export const CrewmatePlateContext = React.createContext<{ agent: string; user: string } | null>(null)

type MessageMeta = {
  uuid?: string
  timestamp?: string
  role: MessageRole
  attached?: true
  queued?: boolean
  heldFor?: 'compaction'
}

const MessageMetaContext = React.createContext<MessageMeta | null>(null)

export function useMessageMeta(): MessageMeta | null {
  return React.useContext(MessageMetaContext)
}

export const NameplateContinuationContext = React.createContext<boolean>(false)

export function MessageMetaProvider({
  message,
  children,
}: {
  message: { uuid?: string; type?: string; timestamp?: string; queued?: true; heldFor?: 'compaction'; attachment?: { type?: string; commandMode?: string; sentAt?: string; deliveredAt?: string } }
  children: React.ReactNode
}): React.ReactNode {
  const role: MessageRole =
    message?.type === 'assistant' ||
    message?.type === 'grouped_tool_use' ||
    message?.type === 'collapsed_read_search'
      ? 'assistant'
      : 'user'
  const queued = message?.queued === true
  const delivery = !queued && message.attachment?.type === 'queued_command' && message.attachment.commandMode === 'task-notification' ? message.attachment.deliveredAt : undefined
  const sentMs = Date.parse(message.attachment?.sentAt ?? '')
  const deliveryMs = Date.parse(delivery ?? '')
  const timestamp = delivery !== undefined && Number.isFinite(deliveryMs) && (!Number.isFinite(sentMs) || deliveryMs >= sentMs) ? delivery : message?.timestamp
  const heldFor = queued && message?.heldFor === 'compaction' ? ('compaction' as const) : undefined
  const attached = React.useContext(AttachedViewContext)
  const value = React.useMemo<MessageMeta>(
    () => ({ uuid: message.uuid, timestamp, role, ...(attached ? { attached: true as const } : {}), queued, ...(heldFor !== undefined ? { heldFor } : {}) }),
    [message.uuid, timestamp, role, attached, queued, heldFor],
  )
  return (
    <MessageMetaContext.Provider value={value}>
      {children}
    </MessageMetaContext.Provider>
  )
}

let cachedHandle: string | null = null
export function userHandle(): string {
  if (cachedHandle !== null) return cachedHandle
  let h = flagEnv('MERCURY_OPERATOR')?.trim() ?? ''
  if (!h) {
    try {
      h = os.userInfo().username
    } catch {
      h = ''
    }
  }
  if (!h) h = (hostEnv().USER ?? hostEnv().LOGNAME ?? 'you').trim()
  const handle = truncateToWidth(h, 16) || 'you'
  cachedHandle = handle
  return handle
}

const QUEUED_PLATE = 'queued'.padEnd(8)
const HELD_PLATE = 'held'.padEnd(8)
export const HELD_FOR_FOLD_LINE = 'held until the compaction lands — it delivers once, on its own (↑ takes it back)'
const plateOf = (meta: { queued?: boolean; heldFor?: 'compaction' }): string => (meta.heldFor === 'compaction' ? HELD_PLATE : QUEUED_PLATE)

type ClockColumnMeta = { timestamp?: string; queued?: boolean; heldFor?: 'compaction' }

function clockColumnOf(meta: ClockColumnMeta, grammar: 'plate' | 'notice'): string | null {
  const clock = formatClock(meta.timestamp)
  if (meta.queued !== true) return clock === null ? null : `${clock} `
  if (grammar === 'plate') return `${plateOf(meta)} `
  return `${HELD_PLATE} ${meta.heldFor !== 'compaction' && clock !== null ? `since ${clock} ` : ''}`
}

export { formatClock, replyAddressLine }

export function ReplyAddress({ marks }: { marks: ReadonlyArray<{ at?: string }> | undefined }): React.ReactNode {
  const line = replyAddressLine(marks)
  if (line === null) return null
  return <Text color={FAINT}>{line}</Text>
}

export function NameplateClock(): React.ReactNode {
  const meta = React.useContext(MessageMetaContext)
  if (!meta) return null
  const column = clockColumnOf(meta, 'notice')
  if (column === null) return null
  return <Text color={FAINT}>{column}</Text>
}

export function TranscriptNameplate(): React.ReactNode {
  const meta = React.useContext(MessageMetaContext)
  const isContinuation = React.useContext(NameplateContinuationContext)
  const critter = useSessionAccent()
  const { accentSoft: userBloom } = useMercuryTokens()
  const paneAccent = React.useContext(NameplateAccentContext)
  const crewmatePlate = React.useContext(CrewmatePlateContext)

  if (!meta) return null
  if (isContinuation) return null
  const clock = formatClock(meta.timestamp)
  if (!clock && !meta.attached && crewmatePlate === null) return null
  const isAgent = meta.role === 'assistant'
  let name: string
  let nameColor: string
  if (crewmatePlate !== null) {
    name = isAgent ? crewmatePlate.agent : crewmatePlate.user
    nameColor = isAgent ? (paneAccent ?? critter.accent) : userBloom
  } else {
    name = isAgent ? 'Mercury' : userHandle()
    nameColor = isAgent ? (meta.attached ? (paneAccent ?? critter.accent) : critter.accent) : userBloom
  }
  const column = clockColumnOf(meta, 'plate')
  return (
    <Text>
      {column === null ? null : <Text color={FAINT}>{column}</Text>}
      <Text color={FAINT}>[</Text>
      <Text color={nameColor}>{name}</Text>
      <Text color={FAINT}>] </Text>
    </Text>
  )
}
