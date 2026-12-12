import type { Command } from '../catalogue/commands.js'
import { computerCompanionId } from '../../integrations/desktop/companionData.js'

const computerpilot = {
  type: 'local',
  name: 'computerpilot',
  description: 'Add or remove the small message bar that shows while Mercury uses your screen',
  argumentHint: '[on|off|shortcut option|ctrl|none]',
  supportsNonInteractive: false,
  seat: 'screen',
  disableModelInvocation: true,
  isEnabled: () => computerCompanionId() !== null,
  load: () => import('./computerpilot.js'),
} satisfies Command

export default computerpilot
