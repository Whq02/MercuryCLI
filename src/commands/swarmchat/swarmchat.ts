import type { LocalJSXCommandCall } from '../catalogue/command.js'
import { getFocusedSessionConnector } from '../../engine/connector/focusedConnector.js'
import { swarmMasterEnabled, swarmSessionEnabled, swarmStore } from '../../crew/board/seam.js'

const USAGE = 'usage: /swarmchat [on|off|all|team <name>|main] — /swarmchat alone toggles board messages in the chat'

function hiddenWords(): string {
  if (!swarmMasterEnabled()) return ' — hidden while Swarm is off in /config (the Swarm row).'
  return swarmSessionEnabled() ? '' : ' — hidden while Swarm is off; /swarm on shows it.'
}

export function runSwarmchatCommand(raw: string): string {
  const words = raw.trim().split(/\s+/).filter(Boolean)
  const verb = words[0] ?? ''
  if (!['', 'on', 'off', 'all', 'team', 'main'].includes(verb) || words.length > (verb === 'team' ? 2 : 1) || (verb === 'team' && words.length < 2)) return USAGE
  const board = swarmStore()
  if (!board) return 'This run only reads; open the session to change what its chat shows.'
  const chat = board.chat()
  if (verb === '' || verb === 'on' || verb === 'off') {
    const on = verb === '' ? !chat.on : verb === 'on'
    if (on !== chat.on) board.setChat({ on, filter: chat.filter })
    return on ? `Swarm chat on${hiddenWords()}` : 'Swarm chat off'
  }
  if (verb === 'team') {
    const labels = [...new Set(board.seats().flatMap(seat => (seat.team === undefined ? [] : [seat.team])))]
    const team = labels.find(label => label.toLowerCase() === words[1]!.toLowerCase())
    if (team === undefined) return `No team ${words[1]} on the board${labels.length ? ` — teams: ${labels.join(', ')}` : ''}.`
    board.setChat({ on: true, filter: { kind: 'team', team } })
    return `Swarm chat · team ${team}${hiddenWords()}`
  }
  board.setChat({ on: true, filter: { kind: verb === 'all' ? 'all' : 'main' } })
  return `Swarm chat · ${verb}${hiddenWords()}`
}

export const call: LocalJSXCommandCall = async (onDone, context, raw) => {
  if (!context.options.isNonInteractiveSession) {
    const receipt = await getFocusedSessionConnector().sendWords(`/swarmchat ${raw.trim()}`.trim())
    onDone(receipt.state === 'refused' ? receipt.detail : undefined, { display: receipt.state === 'refused' ? 'system' : 'skip' })
    return null
  }
  onDone(runSwarmchatCommand(raw))
  return null
}
