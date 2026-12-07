import * as React from 'react'
import { CompatRoadConnect, type CompatRoadConnectProps } from '../openaicompat/CompatRoadConnect.js'
import { storeGroqApiKeyLogin } from './groqLogin.js'

export function GroqConnect(props: CompatRoadConnectProps): React.ReactNode {
  return <CompatRoadConnect {...props} road={{
    family: 'groq', short: 'Groq key', title: 'Connect Groq — API key', stores: 'a Groq API key',
    lines: [
      'Text models only. Groq Free-tier token limits can be too small for tool-bearing turns; the Developer tier offers higher limits. Account spend is shown in the Groq console.',
      'Checked on the model list first (a refused key is never stored); stored auth-scoped (mode 600), never logged. GROQ_API_KEY wins over the store.',
    ],
    storing: 'Checking the key with Groq…', store: storeGroqApiKeyLogin,
  }} />
}
