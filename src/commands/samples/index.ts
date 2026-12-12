import type { Command } from '../catalogue/commands.js'
import { samplesEnabled } from '../../integrations/sample-contracts/contracts.js'

const samples = {
  type: 'local-jsx',
  name: 'samples',
  immediate: true,
  description: 'Samples — the pages the model drew for you in this session; Enter opens one in your browser',
  isEnabled: () => samplesEnabled(),
  offWords: () => "/samples is off — MERCURY_SAMPLES=1 turns it on (the Boot Menu's Samples row saves it for new sessions)",
  load: () => import('./samples.js'),
} satisfies Command

export default samples
