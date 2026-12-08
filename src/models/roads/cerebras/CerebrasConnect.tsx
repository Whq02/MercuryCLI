import * as React from 'react'
import { CompatRoadConnect, type CompatRoadConnectProps } from '../openaicompat/CompatRoadConnect.js'
import { storeCerebrasApiKeyLogin } from './cerebrasLogin.js'

export function CerebrasConnect(props: CompatRoadConnectProps): React.ReactNode {
  return <CompatRoadConnect {...props} road={{
    family: 'cerebras', short: 'Cerebras key', title: 'Connect Cerebras — API key', stores: 'a Cerebras API key',
    lines: [
      'Text models only. Trial and paid accounts have different context and rate limits; the cloud console shows account spend.',
      'Checked on the model list first (a refused key is never stored); stored auth-scoped (mode 600), never logged. CEREBRAS_API_KEY wins over the store.',
    ],
    storing: 'Checking the key with Cerebras…', store: storeCerebrasApiKeyLogin,
  }} />
}
