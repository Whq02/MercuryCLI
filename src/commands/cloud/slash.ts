import type { Command } from '../catalogue/commands.js'
import { CLOUD_WORDS } from './words.js'

export default {
  type: 'local',
  name: 'cloud',
  aliases: ['cloud-runners'],
  seat: 'screen',
  userPrivate: true,
  supportsNonInteractive: false,
  description: CLOUD_WORDS.description,
  load: () => import('./panel.js'),
} satisfies Command
