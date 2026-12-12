import type { Message, UserMessage } from '../../engine/message-shapes/message.js'
import { isHumanTurn } from '../../engine/message-shapes/messagePredicates.js'
import { getAssistantMessageText, getUserMessageText } from '../../engine/message-shapes/text.js'
import { createSeatReceiptMessage } from '../../engine/message-shapes/systemMessages.js'
import type { EngineConnectorV1 } from '../../engine/connector/types.js'
import { CompanionHost, type CompanionScreen } from '../../integrations/desktop/companionHost.js'
import { companionAnswer, companionOn, companionRest, companionShortcut, companionStaysWords, keepCompanionAnswer, keepCompanionRest, switchCompanion } from '../../integrations/desktop/companionData.js'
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

function barLines(messages: readonly Message[], session: EngineConnectorV1): CompanionLine[] {
  const lines: CompanionLine[] = []
  let turn: CompanionLine[] = []
  for (let i = messages.length - 1; i >= 0 && lines.length < BAR_LINES; i--) {
    const message = messages[i]!
    const text = message.type === 'assistant' ? getAssistantMessageText(message) : hisLine(message) ? getUserMessageText(message) : null
    if (text !== null && text.trim() !== '') turn.push({ mine: message.type !== 'assistant', text: text.trim() })
    if (!isHumanTurn(message)) continue
    if (session.tookFromHere(message.uuid)) lines.push(...turn)
    turn = []
  }
  return lines.slice(0, BAR_LINES).reverse()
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
  private held = false
  private driving = false
  private ended = false
  private readonly pointsSeen = new Set<string>()
  private readonly unsubscribe: () => void

  constructor(private readonly needs: ComputerPilotNeeds) {
    this.unsubscribe = needs.session.subscribeRecords(() => this.saw())
  }

  claimed(driving: boolean): void {
    this.driving = driving
    this.settle()
  }

  switched(): Promise<void> {
    if (companionOn(this.needs.id)) {
      if (this.host === null && companionAnswer(this.needs.id) !== null && this.wanted()) this.open()
      return Promise.resolve()
    }
    return this.drop()
  }

  restart(): void {
    this.host?.restart()
  }

  dispose(): void {
    this.ended = true
    this.unsubscribe()
    void this.drop()
  }

  private saw(): void {
    this.settle()
    const host = this.host
    if (host === null) return
    const rows = this.needs.session.sessionRows()
    host.setLines(barLines(rows, this.needs.session))
    for (const point of actPoints(rows, this.pointsSeen)) host.workAt(point)
  }

  private wanted(): boolean {
    return !this.ended && this.driving && turnStartedHere(this.needs.session.sessionRows(), this.needs.session)
  }

  private settle(): void {
    const wanted = this.wanted()
    if (wanted === this.held) return
    this.held = wanted
    if (!wanted) {
      this.host?.hold(false)
      return
    }
    if (this.host !== null) {
      this.host.hold(true)
      return
    }
    const answer = companionAnswer(this.needs.id)
    if (answer !== null) {
      if (companionOn(this.needs.id)) this.open()
      return
    }
    if (this.offered || this.needs.screen() === null) return
    this.offered = true
    this.needs.offer(add => void this.answered(add))
  }

  private async answered(add: boolean): Promise<void> {
    this.needs.closeOffer()
    keepCompanionAnswer(this.needs.id, add ? 'added' : 'not-now')
    if (!add) {
      this.say(COMPUTER_PILOT_ANSWERS.notNow, 'info')
      return
    }
    const switched = await switchCompanion(this.needs.id, true)
    if (switched.state !== 'switched') {
      this.say(switched.state === 'refused' ? switched.reason : companionStaysWords(switched), 'warning')
      return
    }
    this.say(COMPUTER_PILOT_ANSWERS.added, 'info')
    if (this.wanted()) this.open()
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
      const rows = session.sessionRows()
      this.host.setLines(barLines(rows, session))
      actPoints(rows, this.pointsSeen)
    }
    this.host.hold(true)
  }

  private drop(): Promise<void> {
    const host = this.host
    this.host = null
    return host === null ? Promise.resolve() : host.dispose()
  }

  private say(text: string, level: 'info' | 'warning'): void {
    this.needs.session.addDisplayRow?.(createSeatReceiptMessage(text, level))
  }
}
