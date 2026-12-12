import * as React from 'react'
import { useRef, useSyncExternalStore } from 'react'
import { useClaim } from '../effects/effects.js'
import type { SetToolJSXFn } from '../../tools/kit/tool.js'
import type { Message } from '../../engine/message-shapes/message.js'
import { isHumanTurn } from '../../engine/message-shapes/messagePredicates.js'
import { getAssistantMessageText, getUserMessageText } from '../../engine/message-shapes/text.js'
import { createSeatReceiptMessage } from '../../engine/message-shapes/systemMessages.js'
import { getFocusedSessionConnector } from '../../engine/connector/focusedConnector.js'
import { settingsChangeDetector } from '../../platform/settings/changeDetector.js'
import { desktopClaimFileSnapshot, subscribeDesktopClaimFile } from '../../integrations/desktop/desktopClaim.js'
import { resolveDesktopDriver } from '../../integrations/desktop/resolveDriver.js'
import { CompanionHost, type CompanionRefusal } from '../../integrations/desktop/companionHost.js'
import { companionAnswer, companionOn, companionRest, companionShortcut, computerCompanionId, keepCompanionAnswer, keepCompanionRest, subscribeCompanionShortcut, switchCompanion } from '../../integrations/desktop/companionData.js'
import type { CompanionLine } from '../../integrations/desktop/companionWire.js'
import type { DesktopPoint } from '../../integrations/desktop/driver.js'
import { COMPUTER_TOOL_NAME } from '../../tools/kit/names/computer.js'
import { pointsInWords } from '../../tools/computer/call/act.js'
import { COMPANION_OFFER_WORDS, CompanionOffer } from '../../permissions/cards/computer-pilot/CompanionOffer.js'
import { interruptFocusedTurn } from './interruptKeys.js'
import { noteOwnLine, sentHere } from './submit/ownLines.js'

const BAR_LINES = 4

const REFUSALS: Record<CompanionRefusal, string> = {
  seen: 'Computer Pilot is not shown in this session: Mercury could see it in its screenshots here.',
  unchecked: 'Computer Pilot is not shown in this session: Mercury could not check that its screenshots leave it out.',
}

function say(text: string, level: 'info' | 'warning'): void {
  getFocusedSessionConnector().addDisplayRow?.(createSeatReceiptMessage(text, level))
}

function barLines(messages: readonly Message[]): CompanionLine[] {
  const lines: CompanionLine[] = []
  for (let i = messages.length - 1; i >= 0 && lines.length < BAR_LINES; i--) {
    const message = messages[i]!
    const text = message.type === 'assistant' ? getAssistantMessageText(message) : isHumanTurn(message) ? getUserMessageText(message) : null
    if (text === null || text.trim() === '' || (message.type !== 'assistant' && text.trimStart().startsWith('<'))) continue
    lines.push({ mine: message.type !== 'assistant', text: text.trim() })
  }
  return lines.reverse()
}

function turnStartedHere(sessionId: string, messages: readonly Message[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (!isHumanTurn(message)) continue
    const text = getUserMessageText(message)
    if (text === null || text.trimStart().startsWith('<')) continue
    return sentHere(sessionId, text.trim())
  }
  return false
}

function computerCalls(messages: readonly Message[]): Set<string> {
  const ids = new Set<string>()
  for (const message of messages) {
    if (message.type !== 'assistant' || !Array.isArray(message.message.content)) continue
    for (const block of message.message.content) if (block.type === 'tool_use' && block.name === COMPUTER_TOOL_NAME) ids.add(block.id)
  }
  return ids
}

function actPoints(messages: readonly Message[], seen: Set<string>): DesktopPoint[] {
  const calls = computerCalls(messages)
  const points: DesktopPoint[] = []
  for (const message of messages) {
    if (message.type !== 'user' || !Array.isArray(message.message.content)) continue
    for (const block of message.message.content) {
      if (block.type !== 'tool_result' || !calls.has(block.tool_use_id) || seen.has(block.tool_use_id)) continue
      seen.add(block.tool_use_id)
      const text = typeof block.content === 'string' ? block.content : (block.content ?? []).flatMap(part => (part.type === 'text' ? [part.text] : [])).join('\n')
      const point = pointsInWords(text).at(-1)
      if (point !== undefined) points.push(point)
    }
  }
  return points
}

function companionOfScreen(): { host: (needs: Omit<ConstructorParameters<typeof CompanionHost>[0], 'driver' | 'launch'>) => CompanionHost } | null {
  const resolution = resolveDesktopDriver()
  if (resolution.state !== 'ok') return null
  const launch = resolution.driver.companion?.() ?? null
  if (launch === null) return null
  return { host: needs => new CompanionHost({ ...needs, driver: resolution.driver, launch }) }
}

export function useComputerPilot({ conversationId, messages, setToolJSX }: { conversationId: string; messages: readonly Message[]; setToolJSX: SetToolJSXFn }): void {
  const [id] = React.useState(() => computerCompanionId())
  const driving = useSyncExternalStore(subscribeDesktopClaimFile, () => desktopClaimFileSnapshot().phase === 'driving', () => false)
  const host = useRef<CompanionHost | null>(null)
  const offered = useRef(false)
  const pointsSeen = useRef(new Set<string>())
  const latest = useRef({ messages, driving })
  latest.current = { messages, driving }

  useClaim(() => {
    if (id === null) return
    const drop = (): void => {
      host.current?.dispose()
      host.current = null
    }
    const unsubscribe = settingsChangeDetector.subscribe(() => {
      if (host.current !== null && !companionOn(id)) drop()
    })
    const unsubscribeShortcut = subscribeCompanionShortcut(() => host.current?.restart())
    return () => {
      unsubscribe()
      unsubscribeShortcut()
      drop()
      offered.current = false
    }
  }, [id, conversationId])

  useClaim(() => {
    if (id === null) return
    if (!driving) {
      host.current?.hold(false)
      return
    }
    if (!turnStartedHere(conversationId, latest.current.messages)) return
    const open = (): void => {
      if (host.current === null) {
        const screen = companionOfScreen()
        if (screen === null) return
        host.current = screen.host({
          rest: () => companionRest(id),
          shortcut: () => companionShortcut(id),
          keepRest: rest => keepCompanionRest(id, rest),
          sendLine: async text => {
            const accepted = (await getFocusedSessionConnector().sendWords(text)).state === 'accepted'
            if (accepted) noteOwnLine(conversationId, text.trim())
            return accepted
          },
          stop: () => interruptFocusedTurn(),
          refused: why => say(REFUSALS[why], 'warning'),
          presence: (pid, editing) => {
            void getFocusedSessionConnector().screenCompanion(pid, editing)
          },
        })
        host.current.setLines(barLines(latest.current.messages))
        actPoints(latest.current.messages, pointsSeen.current)
      }
      host.current.hold(latest.current.driving)
    }
    const answer = companionAnswer(id)
    if (answer !== null) {
      if (companionOn(id)) open()
      return
    }
    if (offered.current || companionOfScreen() === null) return
    offered.current = true
    setToolJSX({
      jsx: React.createElement(CompanionOffer, {
        onAnswer: add => {
          setToolJSX(null)
          keepCompanionAnswer(id, add ? 'added' : 'not-now')
          if (!add) {
            say(COMPANION_OFFER_WORDS.notNow, 'info')
            return
          }
          const refused = switchCompanion(id, true)
          if (refused !== null) {
            say(refused, 'warning')
            return
          }
          say(COMPANION_OFFER_WORDS.added, 'info')
          if (latest.current.driving) open()
        },
      }),
      shouldHideComposer: true,
      isImmediate: true,
      isLocalJSXCommand: true,
    })
  }, [driving, id, conversationId, setToolJSX])

  useClaim(() => {
    const live = host.current
    if (live === null) return
    live.setLines(barLines(messages))
    for (const point of actPoints(messages, pointsSeen.current)) live.workAt(point)
  }, [messages])
}
