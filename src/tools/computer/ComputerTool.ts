import { listedCheck, listedTool } from '../kit/listedTool.js'
import { zodToJsonSchema } from '../../platform/primitives/zodToJsonSchema.js'
import { computerAccessPinnedToAsk } from '../../integrations/desktop/computerAccess.js'
import { COMPUTER_TOOL_NAME } from '../kit/names/computer.js'
import { COMPUTER_TOOL_META, FACT_ACTIONS } from '../kit/meta/computer.js'
import { imageResultBlock } from '../browser/BrowserTool.js'
import { COMPUTER_PROMPT } from './prompt.js'
import {
  ACTIONS,
  type Input,
  type Output,
  type SchemaType,
  computerToolEnabled,
  inputSchema,
  modelInputSchema,
} from './call/schema.js'

export { computerToolEnabled, HOLD_CAP_MS, TREE_DEPTH_CAP, TREE_DEPTH_DEFAULT, TREE_LIMIT_CAP, TREE_LIMIT_DEFAULT, TYPE_TEXT_CAP } from './call/schema.js'
export type { Input, Output } from './call/schema.js'

export const ComputerTool = listedTool({
  name: COMPUTER_TOOL_NAME,
  searchHint: 'inspect desktop applications and operate their mouse and keyboard',
  searchKeywords: ['computer use', 'screen', 'mouse', 'keyboard', 'desktop', 'screenshot', 'click', 'type', 'scroll', 'press', 'keys', 'application', 'window', 'control', 'native app', 'automate', 'GUI'],
  capability: {
    intents: [
      'see the screen and drive the mouse and keyboard',
      'take a screenshot of the desktop',
      'click, type, scroll or press keys in the application in front',
      'find out which application is in front',
    ],
    units: ['desktop-drive'],
    class: 'execution',
    operations: [...ACTIONS],
    execution: { kind: 'desktop-session', representation: 'child-execution' },
    evidence: ['artifact'],
    resources: [],
    cancellation: 'cooperative',
    latency: 'interactive',
    gate: 'MERCURY_COMPUTER_USE',
    conditions: ['a desktop driver that resolves (the native driver pack; MERCURY_DESKTOP_DRIVER=none switches it off)'],
  },
  maxResultSizeChars: 20_000,
  async description() {
    return "Drive the operator's screen: find controls by role/name, screenshot, click, type, press keys, scroll and drag, on every model route that receives images"
  },
  async prompt() {
    return COMPUTER_PROMPT
  },
  userFacingName: COMPUTER_TOOL_META.userFacingName,
  shouldDefer: true,
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  get inputJSONSchema() {
    return zodToJsonSchema(modelInputSchema())
  },
  isEnabled() {
    return computerToolEnabled()
  },
  isConcurrencySafe(input: Input) {
    return FACT_ACTIONS.has(input?.action)
  },
  isReadOnly: COMPUTER_TOOL_META.isReadOnly,
  requiresUserInteraction() {
    return computerAccessPinnedToAsk()
  },
  interruptBehavior() {
    return 'cancel' as const
  },
  validateInput: listedCheck(COMPUTER_TOOL_NAME, 'validateInput'),
  checkPermissions: listedCheck(COMPUTER_TOOL_NAME, 'checkPermissions'),
  mapToolResultToToolResultBlockParam: imageResultBlock,
  extractSearchText({ result }) {
    return result
  },
})
