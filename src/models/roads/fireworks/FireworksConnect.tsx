import * as React from 'react'
import { CompatRoadConnect, type CompatRoadConnectProps } from '../openaicompat/CompatRoadConnect.js'
import { storeFireworksApiKeyLogin } from './fireworksLogin.js'

export function FireworksConnect(props: CompatRoadConnectProps): React.ReactNode {
  return <CompatRoadConnect {...props} road={{
    family: 'fireworks', short: 'Fireworks key', title: 'Connect Fireworks — API key', stores: 'a Fireworks API key',
    lines: [
      'Text models only. A standard key draws account credits; a Fire Pass key works on its enabled routers. The Fireworks console shows account spend.',
      'Checked on the model list first (a refused key is never stored); stored auth-scoped (mode 600), never logged. FIREWORKS_API_KEY wins over the store.',
    ],
    storing: 'Checking the key with Fireworks…', store: storeFireworksApiKeyLogin,
  }} />
}
