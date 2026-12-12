import type { Command } from '../catalogue/commands.js'

const phone = {
  type: 'local-jsx',
  name: 'phone',
  description: 'Your phone as a second window: says where things stand; on, off, pair, unpair',
  argumentHint: '[on|off|pair|unpair <phone>]',
  load: () => import('./phone.js'),
} satisfies Command

export default phone
