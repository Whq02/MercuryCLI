import { flagEnv } from '../../../platform/substrate/flagRegistry.js'

export function openaiHost(): 'first-party' | 'loopback' | 'gateway' {
  for (const key of ['MERCURY_OPENAI_API_BASE', 'MERCURY_OPENAI_CHATGPT_BASE'] as const) {
    const base = flagEnv(key)?.trim()
    if (!base) continue
    try {
      const host = new URL(base).host
      if (host === 'api.openai.com' || host === 'chatgpt.com') continue
      return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host) ? 'loopback' : 'gateway'
    } catch {
      return 'gateway'
    }
  }
  return 'first-party'
}

export function nativeOpenaiPromptHost(): boolean {
  return openaiHost() !== 'gateway'
}
