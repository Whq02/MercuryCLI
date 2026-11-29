
import React from 'react'
import { Box, Text } from '../../screen/themedRenderer.js'
import { Select } from '../../screen/select/index.js'
import { useMercuryTokens } from '../../screen/widgets/useMercuryTokens.js'
import { updateSettingsForSource } from '../../platform/settings/settings.js'
import { gracefulShutdownSync } from '../../platform/processes/gracefulShutdown.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { readBootEnvChoices, writeBootEnvChoice } from '../../platform/substrate/startupMenu.js'

function turnSavedRowOff(): void {
  if (flagEnv('MERCURY_SKIP_PERMISSIONS', readBootEnvChoices() ?? {}) !== undefined) writeBootEnvChoice('MERCURY_SKIP_PERMISSIONS', null)
}

export function SovereignModeDialog({
  onAccept,
}: {
  onAccept: () => void
}): React.ReactNode {
  const tokens = useMercuryTokens()

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={tokens.failure}
      paddingX={1}
      gap={1}
    >
      <Text bold color={tokens.failure}>
        WARNING: Mercury running in Sovereign Mode
      </Text>
      <Box flexDirection="column">
        <Text>
          In Sovereign Mode, Mercury will not ask for your approval before
          running potentially dangerous commands.
        </Text>
        <Text>
          This mode should only be used in an isolated container or VM that has
          restricted internet access and can easily be restored if damaged.
        </Text>
        <Text>
          By proceeding, you accept all responsibility for actions taken while
          running in Sovereign Mode.
        </Text>
      </Box>
      <Select
        scrollMovesFocus={false}
        options={[
          { label: 'No, exit', value: 'decline' },
          { label: 'Yes, I accept', value: 'accept' },
        ]}
        onChange={value => {
          if (value === 'accept') {
            updateSettingsForSource('userSettings', { guardrails: { sovereignConsentSeen: true } })
            onAccept()
          } else {
            turnSavedRowOff()
            gracefulShutdownSync(1)
          }
        }}
        onCancel={() => gracefulShutdownSync(0)}
      />
      <Text dimColor>↑↓ move · ↵ confirm · esc exits</Text>
    </Box>
  )
}

export default SovereignModeDialog
