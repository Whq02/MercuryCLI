import * as React from 'react'
import type { LocalJSXCommandCall } from '../catalogue/command.js'
import { PromptsPanel } from '../../screen/prompts-panel/PromptsPanel.js'
import { CommandPopupLease } from '../../screen/overlays/CommandPopupSlot.js'
import { claimCommandPopup } from '../../screen/cockpit/commandPopup.js'
import { CREW_POPUP_WIDE, crewDoorShape } from '../../screen/fullscreen-layout/CrewViewSlot.js'
import { getFocusedSessionConnector } from '../../engine/connector/focusedConnector.js'
import { saveSwarmSwitch } from '../../sessions/transcripts/sessionListings.js'
import { swarmMasterEnabled, swarmSessionEnabled, swarmStore } from '../../crew/board/seam.js'
import { passedOver } from '../../platform/errors/passedOver.js'

function swarmChatOn(): boolean {
  try { return swarmStore(false)?.chat().on ?? true } catch (error) { passedOver(error); return true }
}

export function runSwarmCommand(raw: string): string {
  const op = raw.trim().toLowerCase()
  if (!['', 'on', 'off', 'status'].includes(op)) return 'usage: /swarm on|off|status — /swarm opens Crew chat'
  if (op === 'on' || op === 'off') saveSwarmSwitch(op === 'on')
  if (!swarmMasterEnabled()) return 'Crew chat messages are off in /config (the Swarm row); turn it on to show them.'
  if (op === 'on') {
    try {
      const board = swarmStore()
      if (board?.chat().on) board.setChat(board.chat())
    } catch (error) {
      saveSwarmSwitch(false)
      return `Swarm could not open: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  if (!swarmSessionEnabled()) return 'Crew chat messages hidden for this session; the board stays on. /swarm on shows them.'
  return swarmChatOn() ? 'Crew chat messages shown for this session.' : 'Crew chat messages are on for this session — hidden while Swarm chat is off; /swarmchat on shows them.'
}

export const call: LocalJSXCommandCall = async (onDone, context, raw) => {
  const op = raw.trim().toLowerCase()
  if (!context.options.isNonInteractiveSession && ['', 'on', 'off', 'status'].includes(op)) {
    const connector = getFocusedSessionConnector()
    if (op === '' && connector.swarmBoard?.()?.on) return React.createElement(CommandPopupLease, { token: claimCommandPopup({ ...crewDoorShape('prompts', CREW_POPUP_WIDE), compact: 'pane' }), children: React.createElement(PromptsPanel, { initialSection: 'crew', held: {}, onClose: () => onDone(undefined, { display: 'skip' }) }) })
    const receipt = await connector.sendWords(`/swarm ${op}`.trimEnd())
    onDone(receipt.state === 'refused' ? receipt.detail : undefined, { display: receipt.state === 'refused' ? 'system' : 'skip' })
    return null
  }
  onDone(runSwarmCommand(raw))
  return null
}
