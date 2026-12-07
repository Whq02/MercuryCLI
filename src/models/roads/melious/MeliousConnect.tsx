import * as React from 'react'
import { CompatRoadConnect, type CompatRoadConnectProps } from '../openaicompat/CompatRoadConnect.js'
import { storeMeliousApiKeyLogin } from './meliousLogin.js'

export function MeliousConnect(props: CompatRoadConnectProps): React.ReactNode {
  return <CompatRoadConnect {...props} road={{
    family: 'melious', short: 'Melious key', title: 'Connect Melious AI — API key', stores: 'a Melious AI API key',
    lines: [],
    store: storeMeliousApiKeyLogin,
  }} />
}
