import type { Command } from '../catalogue/commands.js'

const phone = {
  type: 'local',
  name: 'phone',
  description: 'The door for your phone — opens it and its set-up page; off closes it',
  argumentHint: '[off]',
  supportsNonInteractive: false,
  seat: 'screen',
  load: () => import('./phone.js'),
} satisfies Command

export default phone
