import type { Command } from '../catalogue/commands.js'

export default {
  type: 'local-jsx',
  name: 'copyedit',
  description: 'Pick the engine that rewrites your page copy on this machine so it reads as a person wrote it',
  argumentHint: '[use <engine>|off|status]',
  headlessVerbs: ['use', 'off', 'status'],
  load: () => import('./copyedit.js'),
} satisfies Command
