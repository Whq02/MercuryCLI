import { createSignal } from '../../platform/async/signal.js'

const mcpClientsChange = createSignal()

export const subscribeMcpClientsChange = mcpClientsChange.subscribe

export const noteMcpClientsChanged = mcpClientsChange.emit
