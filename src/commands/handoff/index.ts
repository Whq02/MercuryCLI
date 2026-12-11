import type { Command } from '../catalogue/commands.js'

const handoff: Command = {
  type: 'local',
  name: 'handoff',
  description: 'Write a note for the next session and start it fresh',
  supportsNonInteractive: true,
  seat: 'screen',
  runsInSessionToo: true,
  load: () => import('./handoff.js'),
}

export default handoff
