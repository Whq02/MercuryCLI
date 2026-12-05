import type { CallModelRoute } from '../../facts/providerRoute.js'
import { keyHostEnvNames } from '../../hosts/keyHost.js'
import { signInEnvNames, signInOf } from '../slot/list.js'

export const PROVIDER_CREDENTIAL_ENV_VARS: Record<CallModelRoute, readonly string[]> = {
  anthropic: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
  openai: ['OPENAI_API_KEY'],
  zai: ['ZAI_API_KEY'],
  moonshot: ['MOONSHOT_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
  xai: ['XAI_API_KEY', 'XAI_MANAGEMENT_API_KEY'],
  meta: ['MODEL_API_KEY', 'META_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  huggingface: ['HF_TOKEN'],
  'openai-compat': ['MERCURY_COMPAT_API_KEY'],
  local: ['MERCURY_LOCAL_API_KEY'],
  mistral: ['MISTRAL_API_KEY', 'MISTRAL_ADMIN_API_KEY'],
  nous: ['NOUS_API_KEY'],
  zen: ['OPENCODE_API_KEY'],
  minimax: ['MINIMAX_API_KEY'],
  together: ['TOGETHER_API_KEY', 'TOGETHER_AI_API_KEY'],
  cohere: ['COHERE_API_KEY', 'CO_API_KEY'],
  groq: ['GROQ_API_KEY'],
  melious: ['MELIOUS_API_KEY'],
  orcarouter: ['ORCAROUTER_API_KEY'],
  cerebras: ['CEREBRAS_API_KEY'],
  fireworks: ['FIREWORKS_API_KEY'],
  qwen: ['DASHSCOPE_API_KEY'],
  devin: ['WINDSURF_API_KEY'],
  bedrock: ['AWS_BEARER_TOKEN_BEDROCK'],
}

export const ALL_PROVIDER_CREDENTIAL_ENV_VARS: readonly string[] = [
  ...new Set([...Object.values(PROVIDER_CREDENTIAL_ENV_VARS).flat(), ...keyHostEnvNames(), ...signInEnvNames()]),
]

export const SHARED_CREDENTIAL_ENV_VARS: readonly string[] = PROVIDER_CREDENTIAL_ENV_VARS.bedrock

export const CHILD_WITHHELD_CREDENTIAL_ENV_VARS: readonly string[] = ALL_PROVIDER_CREDENTIAL_ENV_VARS.filter(name => !SHARED_CREDENTIAL_ENV_VARS.includes(name))

function sharedSpellingsOf(family: string): readonly string[] {
  return Object.entries(PROVIDER_CREDENTIAL_ENV_VARS).flatMap(([route, names]) => (route === family ? names.filter(name => SHARED_CREDENTIAL_ENV_VARS.includes(name)) : []))
}

export function familyHasSharedVariable(family: string): boolean {
  return sharedSpellingsOf(family).length > 0
}

export function keyInSharedVariable(family: string, env: Record<string, string | undefined>): boolean {
  return sharedSpellingsOf(family).some(name => Boolean(env[name]?.trim()))
}

const ENDPOINT_SIGN_OUT_NAME = 'compat-'

export function endpointSignOutName(endpoint: string): string {
  return `${ENDPOINT_SIGN_OUT_NAME}${endpoint}`
}

export function endpointHasSharedVariable(name: string): boolean {
  return name.startsWith(ENDPOINT_SIGN_OUT_NAME) && (signInOf(name.slice(ENDPOINT_SIGN_OUT_NAME.length))?.sharedEnv ?? []).length > 0
}

type CredentialValueShape = { readonly pattern: RegExp; readonly marker: string } | null

export const PROVIDER_CREDENTIAL_VALUE_SHAPES: Record<CallModelRoute, CredentialValueShape> = {
  anthropic: { pattern: /(?<![A-Za-z0-9"'])sk-ant-[A-Za-z0-9_-]{10,}(?![A-Za-z0-9"'])/g, marker: '[REDACTED_API_KEY]' },
  openai: { pattern: /(?<![A-Za-z0-9"'])sk-(?!ant-|or-v1-|mel-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}(?![A-Za-z0-9"'])/g, marker: '[REDACTED_OPENAI_KEY]' },
  zai: null,
  moonshot: null,
  deepseek: null,
  xai: { pattern: /(?<![A-Za-z0-9"'])xai-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9"'])/g, marker: '[REDACTED_XAI_KEY]' },
  meta: { pattern: /(?<![A-Za-z0-9])LLM\|\d+\|[A-Za-z0-9_-]+/g, marker: '[REDACTED_META_KEY]' },
  'openai-compat': null,
  openrouter: { pattern: /(?<![A-Za-z0-9"'])sk-or-v1-[A-Za-z0-9]{20,}(?![A-Za-z0-9"'])/g, marker: '[REDACTED_OPENROUTER_KEY]' },
  gemini: { pattern: /(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9])/g, marker: '[REDACTED_GCP_KEY]' },
  huggingface: { pattern: /(?<![A-Za-z0-9"'])hf_[A-Za-z0-9]{20,}(?![A-Za-z0-9"'])/g, marker: '[REDACTED_HUGGINGFACE_TOKEN]' },
  local: null,
  mistral: null,
  nous: { pattern: /(?<![A-Za-z0-9"'])sk-nous-[A-Za-z0-9_-]{16,}(?![A-Za-z0-9"'])/g, marker: '[REDACTED_NOUS_KEY]' },
  zen: null,
  minimax: null,
  together: null,
  cohere: null,
  groq: null,
  melious: { pattern: /(?<![A-Za-z0-9"'])sk-mel-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9"'])/g, marker: '[REDACTED_MELIOUS_KEY]' },
  orcarouter: null,
  cerebras: null,
  fireworks: null,
  qwen: null,
  devin: { pattern: /(?<![A-Za-z0-9"'])devin-session-token\$[A-Za-z0-9._-]{20,}(?:\$[A-Za-z0-9._-]{20,})?/g, marker: '[REDACTED_DEVIN_TOKEN]' },
  bedrock: null,
}

const REPOSITORY_HOST_TOKEN_SHAPE: NonNullable<CredentialValueShape> = {
  pattern: /(?<![A-Za-z0-9])(?:ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9])/g,
  marker: '[REDACTED_GITHUB_TOKEN]',
}

export const CREDENTIAL_VALUE_PASSES: readonly NonNullable<CredentialValueShape>[] = [
  ...Object.values(PROVIDER_CREDENTIAL_VALUE_SHAPES).filter((shape): shape is NonNullable<CredentialValueShape> => shape !== null),
  REPOSITORY_HOST_TOKEN_SHAPE,
]
