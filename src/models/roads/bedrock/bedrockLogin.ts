import { errorMessageWithCause } from '../../../platform/errors/errors.js'
import { recordSignIn } from '../../sign-in/account-ledger/signInLedger.js'
import { writeStoredBedrockApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { bedrockEnvKey, bedrockRegion } from './bedrockAccounts.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

function regionWords(env: NodeJS.ProcessEnv): string {
  const where = bedrockRegion(env)
  return 'refusal' in where ? where.refusal : `Requests go to Region ${where.region}; MERCURY_BEDROCK_REGION changes it.`
}

export function bedrockKeyStoreLine(env: NodeJS.ProcessEnv = hostEnv()): string {
  return `Stored auth-scoped (mode 600), unchecked until the first turn; AWS_BEARER_TOKEN_BEDROCK wins. ${regionWords(env)} Short-term keys work only in the Region that issued them.`
}

interface BedrockKeyLoginOutcome {
  ok: boolean
  stored: boolean
  receipt: string
}

export async function storeBedrockApiKeyLogin(key: string, io?: { env?: NodeJS.ProcessEnv }): Promise<BedrockKeyLoginOutcome> {
  key = key.trim()
  if (!key) return { ok: false, stored: false, receipt: 'Paste a non-empty Amazon Bedrock API key.' }
  const env = io?.env ?? hostEnv()
  try {
    writeStoredBedrockApiKey(key)
    recordSignIn('bedrock', 'api-key')
  } catch (error) {
    return { ok: false, stored: false, receipt: `Could not store the key: ${errorMessageWithCause(error).split(key).join('[redacted]')}` }
  }
  const ambient = bedrockEnvKey(env)
  const shadow = ambient ? ` NOTE: ${ambient.name} is set and wins over this stored key.` : ''
  return { ok: true, stored: true, receipt: `Amazon Bedrock API key stored (auth-scoped, mode 600) · not checked: bedrock-runtime has no call that tests a key without running a model, so the first turn tests it. ${regionWords(env)}${shadow}` }
}
