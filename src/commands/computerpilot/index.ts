import type { Command } from '../catalogue/commands.js'
import { computerCompanionId } from '../../integrations/desktop/companionData.js'
import { companionScreen } from '../../integrations/desktop/companionScreen.js'

const computerpilot = {
  type: 'local',
  name: 'computerpilot',
  description: 'Add or remove the small message bar that shows while Mercury uses your screen',
  argumentHint: '[on|off|shortcut option|ctrl|none]',
  supportsNonInteractive: false,
  seat: 'screen',
  disableModelInvocation: true,
  isEnabled: () => computerCompanionId() !== null && companionScreen().ok,
  offWords: () => {
    const screen = computerCompanionId() === null ? null : companionScreen()
    return screen === null || screen.ok ? 'Computer Pilot is offered on macOS and Windows only.' : screen.why
  },
  load: () => import('./computerpilot.js'),
} satisfies Command

export default computerpilot
