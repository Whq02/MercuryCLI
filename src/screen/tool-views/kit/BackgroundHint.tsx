import * as React from 'react'
import { Box, Text } from '../../themedRenderer.js'
import { FAINT } from '../../theme/mercuryPalette.js'
import { KeyboardShortcutHint } from '../../theme/KeyboardShortcutHint.js'
import { useKeybinding } from '../../keys/useKeybinding.js'
import { useShortcutDisplay } from '../../keys/useShortcutDisplay.js'
import { useAppStateStore } from '../../app-state/AppState.js'
import { backgroundAll } from '../../../engine/tasks/local-shell/shellTask.js'
import { isInsideTmuxSync } from '../../../platform/environment/terminalDetection.js'

export function BackgroundHint({
  onBackground,
}: { onBackground?: () => void } = {}): React.ReactNode {
  const store = useAppStateStore()
  useKeybinding(
    'task:background',
    () => {
      backgroundAll(store.getState, store.setState)
      onBackground?.()
    },
    { context: 'Task' },
  )
  const shortcut = useShortcutDisplay('task:background', 'Task', 'ctrl+b')
  const tmuxNote =
    shortcut === 'ctrl+b' && isInsideTmuxSync() ? ' — press twice under tmux' : ''
  return (
    <Box paddingLeft={5}>
      <Text color={FAINT} dimColor>
        <KeyboardShortcutHint shortcut={shortcut} action="run in background" />
        {tmuxNote}
      </Text>
    </Box>
  )
}
