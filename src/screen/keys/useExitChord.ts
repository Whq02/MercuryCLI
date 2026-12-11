import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import { useClaim } from '../effects/effects.js'
import { useApp } from '../themedRenderer.js'
import { EXIT_CHORD_WINDOW_MS, useDoublePress } from './useDoublePress.js'
import { useKeybindings } from './useKeybinding.js'

type ExitState = {
  pending: boolean
  keyName: 'Ctrl-C' | 'Ctrl-D' | null
}

type ExitChordOptions = {
  onExit?: () => void
  isActive?: boolean
}

type Leave = () => (() => void) | undefined

type ExitChordHold = {
  exitState: ExitState
  claim: (leave: Leave) => () => void
}

export const ExitChordHeldAbove = createContext<ExitChordHold | null>(null)

export function useExitChord({ onExit, isActive = true }: ExitChordOptions = {}): ExitState {
  const held = useContext(ExitChordHeldAbove)
  const { exit } = useApp()
  const doExit = onExit ?? exit
  const [exitState, setExitState] = useState<ExitState>({
    pending: false,
    keyName: null,
  })
  const given = useRef(onExit)
  given.current = onExit
  const claim = isActive ? held?.claim : undefined
  useClaim(() => claim?.(() => given.current), [claim])

  const fireInterrupt = useDoublePress(
    pending => setExitState({ pending, keyName: pending ? 'Ctrl-C' : null }),
    doExit,
    undefined,
    EXIT_CHORD_WINDOW_MS,
  )

  const fireExit = useDoublePress(
    pending => setExitState({ pending, keyName: pending ? 'Ctrl-D' : null }),
    doExit,
    undefined,
    EXIT_CHORD_WINDOW_MS,
  )

  useKeybindings(
    {
      'app:interrupt': () => {
        fireInterrupt()
      },
      'app:exit': () => {
        fireExit()
      },
    },
    { context: 'Global', isActive: isActive && held === null },
  )

  return held !== null && isActive ? held.exitState : exitState
}

export function useExitChordHold(onExit: () => void): { hold: ExitChordHold; claimed: boolean } {
  const leaves = useRef<Leave[]>([])
  const [claimed, setClaimed] = useState(false)
  const claim = useCallback((leave: Leave) => {
    leaves.current = [...leaves.current, leave]
    setClaimed(true)
    return () => {
      leaves.current = leaves.current.filter(kept => kept !== leave)
      setClaimed(leaves.current.length > 0)
    }
  }, [])
  const exitState = useExitChord({
    onExit: () => {
      const leave = leaves.current.map(ask => ask()).filter(found => found !== undefined).at(-1) ?? onExit
      leave()
    },
  })
  const hold = useMemo(() => ({ exitState, claim }), [exitState, claim])
  return { hold, claimed }
}
