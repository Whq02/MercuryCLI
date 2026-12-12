import type { Message, UserMessage } from '../../engine/message-shapes/message.js'
import { isHumanTurn } from '../../engine/message-shapes/messagePredicates.js'
import { getAssistantMessageText, getUserMessageText } from '../../engine/message-shapes/text.js'
import { createSeatReceiptMessage } from '../../engine/message-shapes/systemMessages.js'
import type { EngineConnectorV1 } from '../../engine/connector/types.js'
import { CompanionHost, type CompanionScreen } from '../../integrations/desktop/companionHost.js'
import { companionAnswer, companionOn, companionRest, companionShortcut, keepCompanionAnswer, keepCompanionRest, switchCompanion } from '../../integrations/desktop/companionData.js'
import type { CompanionLine } from '../../integrations/desktop/companionWire.js'
import type { DesktopPoint } from '../../integrations/desktop/driver.js'
import { COMPUTER_TOOL_NAME } from '../../tools/kit/names/computer.js'
import { pointsInWords } from '../../tools/computer/call/act.js'

const BAR_LINES = 4

export const COMPUTER_PILOT_ANSWERS = {
  added: 'Added. The bar appears while Mercury uses your screen.',
  notNow: 'Not added. Computer use goes on as before; /computerpilot adds it later.',
} as const

export interface ComputerPilotNeeds {
  id: string
  session: EngineConnectorV1
  screen(): CompanionScreen | null
  interrupt(session: EngineConnectorV1): boolean
  offer(answer: (add: boolean) => void): void
  closeOffer(): void
}

function hisLine(message: Message): message is UserMessage {
  return isHumanTurn(message) && (message.origin === undefined || message.origin.kind === 'human')
}

function barLines(messages: readonly Message[]): CompanionLine[] {
  const lines: CompanionLine[] = []
  for (let i = messages.length - 1; i >= 0 && lines.length < BAR_LINES; i--) {
    const message = messages[i]!
    const text = message.type === 'assistant' ? getAssistantMessageText(message) : hisLine(message) ? getUserMessageText(message) : null
    if (text === null || text.trim() === '') continue
    lines.push({ mine: message.type !== 'assistant', text: text.trim() })
  }
  return lines.reverse()
}

function turnStartedHere(messages: readonly Message[], session: EngineConnectorV1): boolean {
  const last = messages.findLast(isHumanTurn)
  return last !== undefined && session.tookFromHere(last.uuid)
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

export class ComputerPilot {
  private host: CompanionHost | null = null
  private offered = false
  private driving = false
  private messages: readonly Message[] = []
  private readonly pointsSeen = new Set<string>()

  constructor(private readonly needs: ComputerPilotNeeds) {}

  claimed(driving: boolean): void {
    if (driving === this.driving) return
    this.driving = driving
    if (!driving) {
      this.host?.hold(false)
      return
    }
    if (!turnStartedHere(this.messages, this.needs.session)) return
    const answer = companionAnswer(this.needs.id)
    if (answer !== null) {
      if (companionOn(this.needs.id)) this.open()
      return
    }
    if (this.offered || this.needs.screen() === null) return
    this.offered = true
    this.needs.offer(add => this.answered(add))
  }

  saw(messages: readonly Message[]): void {
    this.messages = messages
    const host = this.host
    if (host === null) return
    host.setLines(barLines(messages))
    for (const point of actPoints(messages, this.pointsSeen)) host.workAt(point)
  }

  switched(): void {
    if (this.host !== null && !companionOn(this.needs.id)) this.drop()
  }

  restart(): void {
    this.host?.restart()
  }

  dispose(): void {
    this.drop()
  }

  private answered(add: boolean): void {
    this.needs.closeOffer()
    keepCompanionAnswer(this.needs.id, add ? 'added' : 'not-now')
    if (!add) {
      this.say(COMPUTER_PILOT_ANSWERS.notNow, 'info')
      return
    }
    const refused = switchCompanion(this.needs.id, true)
    if (refused !== null) {
      this.say(refused, 'warning')
      return
    }
    this.say(COMPUTER_PILOT_ANSWERS.added, 'info')
    if (this.driving) this.open()
  }

  private open(): void {
    if (this.host === null) {
      const screen = this.needs.screen()
      if (screen === null) return
      const { id, session, interrupt } = this.needs
      this.host = new CompanionHost({
        ...screen,
        session,
        interrupt,
        rest: () => companionRest(id),
        shortcut: () => companionShortcut(id),
        keepRest: rest => keepCompanionRest(id, rest),
      })
      this.host.setLines(barLines(this.messages))
      actPoints(this.messages, this.pointsSeen)
    }
    this.host.hold(true)
  }

  private drop(): void {
    this.host?.dispose()
    this.host = null
  }

  private say(text: string, level: 'info' | 'warning'): void {
    this.needs.session.addDisplayRow?.(createSeatReceiptMessage(text, level))
  }
}
