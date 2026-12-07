import * as React from 'react'
import { CompatRoadConnect, type CompatRoadConnectProps } from '../openaicompat/CompatRoadConnect.js'
import { QWEN_KEY_KINDS_LINE, storeQwenApiKeyLogin } from './qwenLogin.js'

export function QwenConnect(props: CompatRoadConnectProps): React.ReactNode {
  return <CompatRoadConnect {...props} road={{
    family: 'qwen', short: 'Qwen key', title: 'Connect Qwen — QwenCloud or Model Studio API key', stores: 'a QwenCloud or Model Studio API key',
    lines: [
      QWEN_KEY_KINDS_LINE,
      'Text models only. The key is bound to the QwenCloud or Model Studio region and plan it was minted in: Mercury probes the documented endpoints and keeps the one that accepts it. Usage and balance are shown in that console.',
      'Checked on the model list first (a key no endpoint accepts is never stored); stored auth-scoped (mode 600) with its endpoint, never logged. DASHSCOPE_API_KEY wins over the store; DASHSCOPE_BASE_URL names the endpoint instead of the probe.',
    ],
    storing: 'Finding the QwenCloud or Model Studio region and plan this key belongs to…', store: storeQwenApiKeyLogin,
  }} />
}
