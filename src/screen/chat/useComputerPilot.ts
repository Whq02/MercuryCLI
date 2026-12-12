import * as React from 'react'
import { useRef, useSyncExternalStore } from 'react'
import { useClaim } from '../effects/effects.js'
import type { SetToolJSXFn } from '../../tools/kit/tool.js'
import type { Message } from '../../engine/message-shapes/message.js'
import { getFocusedSessionConnector } from '../../engine/connector/focusedConnector.js'
import { settingsChangeDetector } from '../../platform/settings/changeDetector.js'
import { desktopClaimFileSnapshot, subscribeDesktopClaimFile } from '../../integrations/desktop/desktopClaim.js'
import { resolveDesktopDriver } from '../../integrations/desktop/resolveDriver.js'
import type { CompanionScreen } from '../../integrations/desktop/companionHost.js'
import { computerCompanionId, subscribeCompanionShortcut } from '../../integrations/desktop/companionData.js'
import { CompanionOffer } from '../../permissions/cards/computer-pilot/CompanionOffer.js'
import { ComputerPilot } from './computerPilot.js'
import { interruptTurnOf } from './interruptKeys.js'

function companionOfScreen(): CompanionScreen | null {
  const resolution = resolveDesktopDriver()
  if (resolution.state !== 'ok') return null
  const launch = resolution.driver.companion?.() ?? null
  return launch === null ? null : { driver: resolution.driver, launch }
}

export function useComputerPilot({ conversationId, messages, setToolJSX }: { conversationId: string; messages: readonly Message[]; setToolJSX: SetToolJSXFn }): void {
  const [id] = React.useState(() => computerCompanionId())
  const driving = useSyncExternalStore(subscribeDesktopClaimFile, () => desktopClaimFileSnapshot().phase === 'driving', () => false)
  const pilot = useRef<ComputerPilot | null>(null)
  const latest = useRef({ messages, driving })
  latest.current = { messages, driving }

  useClaim(() => {
    if (id === null) return
    const session = getFocusedSessionConnector()
    if (session.sessionId() !== conversationId) return
    const made = new ComputerPilot({
      id,
      session,
      screen: companionOfScreen,
      interrupt: interruptTurnOf,
      offer: answer => {
        setToolJSX({ jsx: React.createElement(CompanionOffer, { onAnswer: answer }), shouldHideComposer: true, isImmediate: true, isLocalJSXCommand: true })
      },
      closeOffer: () => setToolJSX(null),
    })
    pilot.current = made
    made.saw(latest.current.messages)
    made.claimed(latest.current.driving)
    const unsubscribe = settingsChangeDetector.subscribe(() => made.switched())
    const unsubscribeShortcut = subscribeCompanionShortcut(() => made.restart())
    return () => {
      unsubscribe()
      unsubscribeShortcut()
      made.dispose()
      if (pilot.current === made) pilot.current = null
    }
  }, [id, conversationId, setToolJSX])

  useClaim(() => {
    pilot.current?.claimed(driving)
  }, [driving])

  useClaim(() => {
    pilot.current?.saw(messages)
  }, [messages])
}
