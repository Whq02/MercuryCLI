import type { Command } from '../catalogue/commands.js'

const codemode = {
  type: 'local',
  name: 'codemode',
  aliases: ['code-mode'],
  description: 'Code mode for this session — on or off from its next turn: work that takes many tool calls is written as one Eval program',
  argumentHint: '[on|off]',
  supportsNonInteractive: true,
  load: () => import('./codemode.js'),
} satisfies Command

export default codemode
