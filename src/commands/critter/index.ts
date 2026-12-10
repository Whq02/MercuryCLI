import type { Command } from '../catalogue/commands.js'

const critter = {
  type: 'local-jsx',
  name: 'critter',
  argumentHint: '[on|off]',
  isEnabled: () => true,
  description: 'Choose the session critter, and show or hide it in the working band',
  load: () => import('./critter.js'),
} satisfies Command

export default critter
