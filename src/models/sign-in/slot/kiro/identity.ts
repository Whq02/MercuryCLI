import { API_KEY_PREFIX } from './addresses.js'

export type KiroOperation = 'GenerateAssistantResponse' | 'ListAvailableModels' | 'ListAvailableProfiles'

const APP_VERSION = '3.2.0'
const SDK = 'aws-sdk-rust/1.6.0 ua/2.1'
const RUST = 'lang/rust/1.94.1'
const APP = 'app/AmazonQ-For-CLI'
const OIDC_API = 'api/ssooidc/1.100.0'
const OPERATIONS: Readonly<Record<KiroOperation, { target: string; api: string; features: string }>> = {
  GenerateAssistantResponse: { target: 'AmazonCodeWhispererStreamingService.GenerateAssistantResponse', api: 'api/codewhispererstreaming/0.1.19636', features: 'F' },
  ListAvailableModels: { target: 'KiroControlPlaneBearerService.ListAvailableModels', api: 'api/kirocontrolplanebearer/0.1.0', features: 'F,C' },
  ListAvailableProfiles: { target: 'AmazonCodeWhispererService.ListAvailableProfiles', api: 'api/codewhispererruntime/0.1.19636', features: 'F' },
}

export const SOCIAL_HEADERS: Readonly<Record<string, string>> = { 'content-type': 'application/json', 'user-agent': 'Kiro-CLI', accept: '*/*', 'accept-encoding': 'gzip' }

function sdkAgent(api: string): string {
  const os = ({ linux: 'linux', darwin: 'macos', win32: 'windows' } as Readonly<Record<string, string>>)[process.platform] ?? 'other'
  return `${SDK} ${api} os/${os} ${RUST}`
}

function oneAttempt(): Record<string, string> {
  return { 'amz-sdk-request': 'attempt=1; max=1', 'amz-sdk-invocation-id': crypto.randomUUID(), accept: '*/*', 'accept-encoding': 'gzip' }
}

export function serviceHeaders(operation: KiroOperation, token: string): Record<string, string> {
  const named = OPERATIONS[operation]
  const agent = sdkAgent(named.api)
  return {
    'content-type': 'application/x-amz-json-1.0',
    'x-amz-target': named.target,
    'user-agent': `${agent} md/appVersion-${APP_VERSION} ${APP}`,
    'x-amz-user-agent': `${agent} m/${named.features} ${APP}`,
    'x-amzn-codewhisperer-optout': 'true',
    ...(operation === 'GenerateAssistantResponse' ? { 'x-amzn-kiro-attempt': '1;max=1', 'x-amzn-kiro-fallback': '0;max=0' } : {}),
    authorization: `Bearer ${token}`,
    ...(token.startsWith(API_KEY_PREFIX) ? { tokentype: 'API_KEY' } : {}),
    ...oneAttempt(),
  }
}

export function oidcHeaders(): Record<string, string> {
  const agent = `${sdkAgent(OIDC_API)} m/E,N ${APP}`
  return { 'content-type': 'application/json', 'user-agent': agent, 'x-amz-user-agent': agent, ...oneAttempt() }
}
