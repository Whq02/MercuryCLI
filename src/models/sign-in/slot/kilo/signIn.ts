import type { GrantPoll, SignIn } from '../signIn.js'

const CODES = 'https://api.kilo.ai/api/device-auth/codes'
const POLL_MS = 5_000

export const signIn: SignIn = {
  id: 'kilo',
  label: 'Kilo Gateway',
  how: 'device-code sign-in',
  hosts: () => ['api.kilo.ai', 'ai-gateway.kilo.ai', 'kilo.ai', '*.kilo.ai'],
  env: ['KILO_API_KEY'],
  sources: [
    { url: 'https://kilo.ai/docs/gateway', read: '2026-12-04' },
    { url: 'https://kilo.ai/docs/gateway/api-reference', read: '2026-12-04' },
    { url: 'https://kilo.ai/docs/gateway/authentication', read: '2026-12-04' },
    { url: 'https://kilo.ai/docs/getting-started/setup-authentication', read: '2026-12-04' },
  ],
  start: async (ui, io, flows) => {
    const started = await io.fetch(CODES, { method: 'POST', headers: { 'content-type': 'application/json' } })
    if (started.status === 429) throw new Error('Kilo has too many sign-ins waiting; try again later.')
    if (!started.ok) throw new Error(`Kilo did not start the sign-in (HTTP ${started.status}); try again.`)
    const { code, verificationUrl, expiresIn } = (await started.json()) as { code?: unknown; verificationUrl?: unknown; expiresIn?: unknown }
    if (typeof code !== 'string' || code === '' || typeof verificationUrl !== 'string' || typeof expiresIn !== 'number' || !(expiresIn > 0)) {
      throw new Error('Kilo started the sign-in without a code, an address or a lifetime; try again.')
    }
    io.secret(code)
    ui.open({ url: verificationUrl, code })
    const accessToken = await flows.wait({
      intervalMs: POLL_MS,
      expiresInMs: expiresIn * 1000,
      poll: async (): Promise<GrantPoll<string>> => {
        const polled = await io.fetch(`${CODES}/${encodeURIComponent(code)}`)
        if (polled.status === 202) return { state: 'pending' }
        const body = polled.ok ? ((await polled.json()) as { status?: unknown; token?: unknown }) : {}
        if (polled.status === 403 || body.status === 'denied') throw new Error('Kilo sign-in was declined in the browser; nothing was stored.')
        if (polled.status === 410 || body.status === 'expired') throw new Error("Kilo's code ran out before it was approved; start the sign-in again.")
        if (!polled.ok) throw new Error(`Kilo did not answer the sign-in check (HTTP ${polled.status}); start it again.`)
        return body.status === 'approved' && typeof body.token === 'string' && body.token !== '' ? { state: 'granted', value: body.token } : { state: 'pending' }
      },
    })
    return { accessToken }
  },
  wire: () => ({
    baseUrl: 'https://ai-gateway.kilo.ai/api/v1',
    dialect: 'chat-completions',
    models: [
      { id: 'kilo-auto/frontier', contextWindow: 1000000, maxOutputTokens: 128000, images: true },
      { id: 'kilo-auto/free', contextWindow: 256000, maxOutputTokens: 32768, images: false },
      { id: 'anthropic/claude-opus-5.5', contextWindow: 1000000, maxOutputTokens: 128000 },
      { id: 'moonshotai/kimi-k3', contextWindow: 1048576, maxOutputTokens: 943718, images: true },
      { id: 'z-ai/glm-5.3', contextWindow: 1048576, maxOutputTokens: 943718, images: false },
    ],
    liveList: true,
  }),
}
