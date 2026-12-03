import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { readStoredBedrockApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { resolveProviderKeyCommand } from '../providerKeyCommand.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { isLoopbackUrl } from '../privacyLevel.js'

const BEDROCK_DEFAULT_REGION = 'us-west-2'
const BEDROCK_ENV_KEY = 'AWS_BEARER_TOKEN_BEDROCK'
const BEDROCK_REGION_NAMES = ['MERCURY_BEDROCK_REGION', 'AWS_REGION', 'AWS_DEFAULT_REGION'] as const

export function bedrockRegion(env: NodeJS.ProcessEnv = hostEnv()): { region: string } | { refusal: string } {
  for (const name of BEDROCK_REGION_NAMES) {
    const value = (name === 'MERCURY_BEDROCK_REGION' ? flagEnv(name, env) : env[name])?.trim().toLowerCase()
    if (!value) continue
    if (/^[a-z]{2,}(?:-[a-z]+)+-\d+$/.test(value)) return { region: value }
    return { refusal: `${name} is '${value}', which is no AWS Region name such as ${BEDROCK_DEFAULT_REGION}: correct it, or set MERCURY_BEDROCK_REGION to the Region the Amazon Bedrock key works in.` }
  }
  return { region: BEDROCK_DEFAULT_REGION }
}

function bedrockApiBase(region: string, env: NodeJS.ProcessEnv): string {
  const seam = flagEnv('MERCURY_BEDROCK_API_BASE', env)?.trim()
  return (seam && isLoopbackUrl(seam) ? seam : `https://bedrock-runtime.${region}.amazonaws.com/openai/v1`).replace(/\/+$/, '')
}

export function bedrockChatCompletionsUrl(region: string, env: NodeJS.ProcessEnv = hostEnv()): string {
  return `${bedrockApiBase(region, env)}/chat/completions`
}

export function withoutKey(text: string, key: string): string {
  return [key, JSON.stringify(key).slice(1, -1)].reduce((said, form) => said.split(form).join('[redacted]'), text)
}

export function bedrockEnvKey(env: NodeJS.ProcessEnv = hostEnv()): { key: string; name: 'AWS_BEARER_TOKEN_BEDROCK' } | undefined {
  const key = env[BEDROCK_ENV_KEY]?.trim()
  return key ? { key, name: BEDROCK_ENV_KEY } : undefined
}

export function resolveBedrockApiKey(env: NodeJS.ProcessEnv = hostEnv()): { key: string; source: 'env' | 'stored' } | undefined {
  const key = bedrockEnvKey(env)
  if (key) return { key: key.key, source: 'env' }
  const fromCommand = resolveProviderKeyCommand('bedrock')
  if (fromCommand) return { key: fromCommand, source: 'stored' }
  const stored = readStoredBedrockApiKey()
  return stored ? { key: stored, source: 'stored' } : undefined
}

interface BedrockAccountRef {
  kind: 'api-key'
  label: string
  keySource: 'env' | 'stored'
}

export function resolveBedrockAccount(env: NodeJS.ProcessEnv = hostEnv()): BedrockAccountRef | undefined {
  const key = resolveBedrockApiKey(env)
  return key ? { kind: 'api-key', label: key.source === 'env' ? `${BEDROCK_ENV_KEY} (env)` : 'Amazon Bedrock API key (stored, auth-scoped)', keySource: key.source } : undefined
}
