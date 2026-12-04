import type { Command } from '../catalogue/commands.js'

const swarm = {
  type: 'local-jsx',
  name: 'swarm',
  description: 'Crew chat — open the timeline, or show or hide its rows',
  argumentHint: '[on|off|status]',
  headlessVerbs: ['', 'on', 'off', 'status'],
  load: () => import('./swarm.js'),
} satisfies Command

export default swarm
