import type { SignIn, SignInIo, SignInModel } from '../signIn.js'

type Region = 'us' | 'eu'

const BASE: Readonly<Record<Region, string>> = { us: 'https://api.otari.ai/api/v1', eu: 'https://eu.api.otari.ai/api/v1' }
const REGION_WORDS: Readonly<Record<Region, string>> = { us: 'United States', eu: 'European Union' }
const DASHBOARD = 'https://otari.ai'
const ROUTES = /\/(?:chat\/completions|responses|models)$/

function notOwnHost(url: URL): boolean {
  const hostname = url.hostname
  return url.protocol === 'http:' || url.port !== '' || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.startsWith('[') || !hostname.includes('.') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)
}

function gatewayOf(raw: string | undefined): string | undefined {
  const address = raw?.trim().replace(/\/+$/, '')
  if (!address || !URL.canParse(address)) return undefined
  const url = new URL(address)
  const plain = url.username === '' && url.password === '' && url.search === '' && url.hash === ''
  return url.protocol === 'https:' && !notOwnHost(url) && plain && url.pathname !== '/' && !ROUTES.test(url.pathname) ? `${url.origin}${url.pathname}` : undefined
}

function gatewayRefusal(raw: string, named: string): string {
  const url = URL.canParse(raw.trim()) ? new URL(raw.trim()) : undefined
  return url !== undefined && notOwnHost(url)
    ? `${named} is a gateway over http, on this machine, on a port of its own or at an address that is not a host name, which Otari's sign-in does not take: add it as your own endpoint in /logins (Add an OpenAI-compatible endpoint).`
    : `${named} is not the https address of an Otari gateway with its path, such as https://otari.example.com/api/v1.`
}

function namesRegion(words: string, region: Region): boolean {
  return region === 'eu' ? words.includes('eu.api.otari.ai') : words.replaceAll('eu.api.otari.ai', '').includes('api.otari.ai')
}

function keyCheck(io: SignInIo, base: string, key: string): Promise<Response> {
  return io.fetch(`${base}/models`, { headers: { authorization: `Bearer ${key}`, accept: 'application/json' } })
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function modelOf(value: unknown): SignInModel[] {
  if (typeof value !== 'object' || value === null) return []
  const row = value as { id?: unknown; context_window?: unknown; max_output_tokens?: unknown; architecture?: { input_modalities?: unknown; output_modalities?: unknown }; reasoning?: { supported_efforts?: unknown } }
  if (typeof row.id !== 'string' || row.id.trim() === '') return []
  const output = row.architecture?.output_modalities
  if (Array.isArray(output) && output.length > 0 && !output.includes('text')) return []
  const window = count(row.context_window)
  const reply = count(row.max_output_tokens)
  const input = row.architecture?.input_modalities
  const efforts = row.reasoning?.supported_efforts
  return [{
    id: row.id.trim(),
    ...(window !== undefined ? { contextWindow: window } : {}),
    ...(reply !== undefined && (window === undefined || reply <= window) ? { maxOutputTokens: reply } : {}),
    ...(Array.isArray(input) ? { images: input.includes('image') } : {}),
    ...(Array.isArray(efforts) ? { efforts: efforts.filter((word): word is string => typeof word === 'string') } : {}),
  }]
}

async function listed(io: SignInIo, base: string, key: string): Promise<readonly SignInModel[]> {
  const answer = await keyCheck(io, base, key)
  if (!answer.ok) throw new Error(`Otari's model list answered HTTP ${answer.status}`)
  const body = (await answer.json()) as { data?: unknown }
  if (!Array.isArray(body.data)) throw new Error("Otari's model list came without its rows")
  return body.data.flatMap(modelOf)
}

export const signIn: SignIn = {
  id: 'otari',
  label: 'Otari',
  how: 'workspace API key, US, EU or your own gateway',
  hosts: fields => {
    const gateway = gatewayOf(fields.baseUrl)
    return ['api.otari.ai', 'eu.api.otari.ai', 'otari.ai', ...(gateway === undefined ? [] : [new URL(gateway).hostname])]
  },
  env: ['OTARI_API_KEY'],
  plainEnv: ['OTARI_BASE_URL'],
  sources: [
    { url: 'https://docs.otari.ai/reference/api-reference.md', read: '2026-12-04' },
    { url: 'https://docs.otari.ai/reference/gateway/models.md', read: '2026-12-04' },
    { url: 'https://docs.otari.ai/getting-started/quickstart.md', read: '2026-12-04' },
    { url: 'https://docs.otari.ai/guides/integrations/pi.md', read: '2026-12-04' },
    { url: 'https://docs.otari.ai/guides/control/api-keys.md', read: '2026-12-04' },
  ],
  start: async (ui, io) => {
    const fromEnv = io.env.OTARI_BASE_URL?.trim()
    let fields: Record<string, string>
    if (fromEnv) {
      const gateway = gatewayOf(fromEnv)
      if (gateway === undefined) throw new Error(gatewayRefusal(fromEnv, 'OTARI_BASE_URL'))
      await ui.ask({ name: 'baseUrl', label: 'Your Otari gateway, from OTARI_BASE_URL', choices: [{ value: fromEnv, label: gateway }] })
      fields = { baseUrl: gateway }
    } else {
      const where = await ui.ask({
        name: 'region',
        label: 'Where your Otari workspace is',
        choices: [
          { value: 'us', label: 'otari.ai, an account in the United States' },
          { value: 'eu', label: 'otari.ai, an account in the European Union' },
          { value: 'own', label: 'your own Otari gateway, over https' },
        ],
      })
      if (where === 'own') {
        const typed = await ui.ask({ name: 'baseUrl', label: "Your gateway's address", hint: 'https, with its /api/v1, such as https://otari.example.com/api/v1' })
        const gateway = gatewayOf(typed)
        if (gateway === undefined) throw new Error(gatewayRefusal(typed, "The gateway's address"))
        fields = { baseUrl: gateway }
      } else fields = { region: where }
    }
    if (fields.baseUrl === undefined) ui.open({ url: DASHBOARD })
    const key = await ui.ask({ name: 'key', label: 'Otari workspace API key', hint: "otk_…, made on your workspace's API keys page", secret: 'masked' })
    const regionOf = (): Region => (fields.region === 'eu' ? 'eu' : 'us')
    let checked = await keyCheck(io, fields.baseUrl ?? BASE[regionOf()], key)
    if (checked.status === 421 && fields.region !== undefined) {
      const other: Region = regionOf() === 'us' ? 'eu' : 'us'
      if (namesRegion(await checked.text(), other)) {
        fields = { region: other }
        ui.say(`This key belongs to an account in the ${REGION_WORDS[other]}, so Otari is signed in there.`)
        checked = await keyCheck(io, BASE[other], key)
      }
    }
    if (checked.status === 401 || checked.status === 403) throw new Error(`Otari refused this key (HTTP ${checked.status}): make one on your workspace's API keys page and sign in again.`)
    if (!checked.ok) throw new Error(`Otari did not take the key (HTTP ${checked.status}); nothing was stored.`)
    await checked.body?.cancel()
    return { accessToken: key, fields }
  },
  ambient: env => {
    const accessToken = env.OTARI_API_KEY?.trim()
    if (!accessToken) return undefined
    const address = env.OTARI_BASE_URL?.trim()
    if (!address) return { login: { accessToken }, envName: 'OTARI_API_KEY' }
    const gateway = gatewayOf(address)
    return gateway === undefined ? { envName: 'OTARI_API_KEY', lacks: 'OTARI_BASE_URL as the https address of an Otari gateway' } : { login: { accessToken, fields: { baseUrl: gateway } }, envName: 'OTARI_API_KEY' }
  },
  wire: login => {
    const base = login.fields?.baseUrl ?? BASE[login.fields?.region === 'eu' ? 'eu' : 'us']
    return {
      baseUrl: base,
      dialect: 'chat-completions',
      models: [],
      liveList: true,
      skip: ['embed', 'rerank', '-tts', 'transcribe', 'realtime', 'minilm', 'mpnet', '/bge-', '/e5-', '/flux-', '^openai/gpt-image-', '^alibaba/qwen-image'],
      list: io => listed(io, base, login.accessToken),
    }
  },
}
