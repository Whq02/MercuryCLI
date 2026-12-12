import { SignInEnded, type SignIn, type SignInEnv, type SignInModel } from '../signIn.js'

export const GOOGLE_TOKEN_HOST = 'oauth2.googleapis.com'
const GLOBAL = 'aiplatform.googleapis.com'
const IAM_CREDENTIALS = 'iamcredentials.googleapis.com'
const REGION = /^[a-z]+-[a-z]+\d+$/
const PROJECT = /^[a-z0-9][a-z0-9.:-]*$/
const TOKEN_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.googleapis\.com$/
const PROJECT_NAMES = ['GOOGLE_CLOUD_PROJECT', 'GCP_PROJECT', 'GCLOUD_PROJECT']
const LOCATION_NAMES = ['GOOGLE_CLOUD_LOCATION', 'GOOGLE_VERTEX_LOCATION', 'VERTEX_LOCATION']
const TOKEN_NAMES = ['GOOGLE_CLOUD_ACCESS_TOKEN', 'CLOUDSDK_AUTH_ACCESS_TOKEN']
const LOCATION_WORDS = 'global, us, eu, or a region such as us-central1'
const MULTI_REGIONS: ReadonlyMap<string, string> = new Map([['us', 'aiplatform.us.rep.googleapis.com'], ['eu', 'aiplatform.eu.rep.googleapis.com']])
const GEMINI_4_EFFORTS = ['low', 'medium', 'high']

const PROJECT_SEEDS: readonly SignInModel[] = [
  { id: 'gemini-4-neon', contextWindow: 1_048_576, images: true, efforts: [...GEMINI_4_EFFORTS, 'xhigh'] },
  { id: 'gemini-4-hydrogen', contextWindow: 1_048_576, images: true, efforts: [...GEMINI_4_EFFORTS, 'xhigh'] },
  { id: 'gemini-4-carbon', contextWindow: 1_048_576, images: true, efforts: GEMINI_4_EFFORTS },
  { id: 'gemini-4-argon', contextWindow: 1_048_576, images: true, efforts: GEMINI_4_EFFORTS },
  { id: 'gemini-3.8-flash', contextWindow: 1_048_576, maxOutputTokens: 65_536, images: true },
]

const EXPRESS_SEEDS: readonly SignInModel[] = [
  { id: 'gemini-3.1-pro-preview', contextWindow: 1_048_576, maxOutputTokens: 65_536, images: true },
  { id: 'gemini-3-flash-preview', contextWindow: 1_048_576, maxOutputTokens: 65_536, images: true },
  { id: 'gemini-2.5-pro', contextWindow: 1_048_576, maxOutputTokens: 65_536, images: true },
  { id: 'gemini-2.5-flash', contextWindow: 1_048_576, maxOutputTokens: 65_536, images: true },
  { id: 'gemini-2.5-flash-lite', contextWindow: 1_048_576, maxOutputTokens: 65_536, images: true },
]

export const isGoogleTokenHost = (host: string): boolean => TOKEN_HOST.test(host)

export function adcPaths(env: SignInEnv, home: string, windows: boolean): string[] {
  const named = env.GOOGLE_APPLICATION_CREDENTIALS?.trim()
  const appData = env.APPDATA?.trim()
  const gcloud = windows && appData ? `${appData}\\gcloud\\application_default_credentials.json` : `${home}/.config/gcloud/application_default_credentials.json`
  return named ? [named, gcloud] : [gcloud]
}

const apiHost = (location: string): string | undefined => (location === 'global' ? GLOBAL : MULTI_REGIONS.get(location) ?? (REGION.test(location) ? `${location}-${GLOBAL}` : undefined))

function locationOf(typed: string | undefined): string | undefined {
  const location = typed?.trim().toLowerCase() || 'global'
  return apiHost(location) === undefined ? undefined : location
}

function projectOf(typed: unknown): string | undefined {
  const project = typeof typed === 'string' ? typed.trim().toLowerCase() : ''
  return PROJECT.test(project) ? project : undefined
}

const firstOf = (env: SignInEnv, names: readonly string[]): string | undefined => names.map(name => env[name]?.trim()).find(value => value)

export const signIn: SignIn = {
  id: 'google-vertex',
  label: 'Google Vertex AI',
  how: "gcloud's credentials or an API key",
  note: 'Gemini 4 needs a project; an express-mode key reaches Gemini 2.5 to 3.1',
  hosts: fields => {
    const api = apiHost(fields.location ?? 'global')
    const tokenHost = fields.tokenHost !== undefined && isGoogleTokenHost(fields.tokenHost) ? [fields.tokenHost] : []
    return [...new Set([GLOBAL, GOOGLE_TOKEN_HOST, IAM_CREDENTIALS, ...(api === undefined ? [] : [api]), ...tokenHost])]
  },
  env: ['GOOGLE_CLOUD_API_KEY', 'GOOGLE_CLOUD_ACCESS_TOKEN'],
  sharedEnv: ['CLOUDSDK_AUTH_ACCESS_TOKEN'],
  plainEnv: [...PROJECT_NAMES, ...LOCATION_NAMES, 'APPDATA', 'GOOGLE_APPLICATION_CREDENTIALS'],
  borrows: { whose: 'gcloud', paths: ({ env, home, windows }) => adcPaths(env, home, windows) },
  sources: [
    { url: 'https://docs.cloud.google.com/docs/authentication/application-default-credentials', read: '2026-12-04' },
    { url: 'https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/start/express-mode/overview', read: '2026-12-04' },
    { url: 'https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/start/api-keys', read: '2026-12-04' },
    { url: 'https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-neon', read: '2026-12-04' },
    { url: 'https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking/thought-signatures', read: '2026-12-04' },
  ],
  start: async (ui, io) => {
    const road = await ui.ask({ name: 'road', label: 'Sign in with', choices: [{ value: 'adc', label: "gcloud's Application Default Credentials" }, { value: 'key', label: 'a Vertex AI API key' }] })
    const typedLocation = async (): Promise<string> => {
      const typed = await ui.ask({ name: 'location', label: 'Location', hint: `empty for global; ${LOCATION_WORDS}`, optional: true })
      const location = locationOf(typed)
      if (location === undefined) throw new Error(`${typed.trim()} is not a location Mercury reaches: type ${LOCATION_WORDS}, and sign in again.`)
      return location
    }
    const typedProject = async (hint: string, standing: string | undefined): Promise<string | undefined> => {
      const typed = (await ui.ask({ name: 'project', label: 'Project ID', hint, optional: true })).trim()
      if (typed === '') return standing
      const project = projectOf(typed)
      if (project === undefined) throw new Error(`${typed} is not a project ID: copy it from the Google Cloud console and sign in again.`)
      return project
    }
    if (road === 'key') {
      const accessToken = (await ui.ask({ name: 'key', label: 'Vertex AI API key', hint: 'APIs & Services › Credentials', secret: 'masked' })).trim()
      const project = await typedProject('empty for an express-mode key', undefined)
      const location = await typedLocation()
      return { accessToken, fields: { road: 'key', location, ...(project === undefined ? {} : { project }) } }
    }
    const { mintFromFile, readAdcFile } = await import('./adc.js')
    const read = readAdcFile(io)
    if (read === undefined) throw new Error('Mercury found no Application Default Credentials file: run gcloud auth application-default login, or set GOOGLE_APPLICATION_CREDENTIALS to a credentials file, then sign in again.')
    const standing = projectOf(read.file.quota_project_id) ?? projectOf(read.file.project_id)
    const project = await typedProject(standing === undefined ? 'the project ID from the Google Cloud console' : `empty for ${standing}`, standing)
    if (project === undefined) throw new Error('Vertex AI needs a project ID with these credentials: copy it from the Google Cloud console and sign in again.')
    const location = await typedLocation()
    const minted = await mintFromFile(read, io, undefined)
    return {
      accessToken: minted.accessToken,
      expiresAtMs: minted.expiresAtMs,
      fields: { road: 'adc', project, location, ...(minted.tokenHost === undefined ? {} : { tokenHost: minted.tokenHost }) },
      ...(minted.rotated === undefined ? {} : { secrets: { refresh: minted.rotated } }),
    }
  },
  ambient: env => {
    const location = locationOf(firstOf(env, LOCATION_NAMES))
    const project = projectOf(firstOf(env, PROJECT_NAMES))
    const key = env.GOOGLE_CLOUD_API_KEY?.trim()
    const envName = key ? 'GOOGLE_CLOUD_API_KEY' : TOKEN_NAMES.find(name => env[name]?.trim())
    if (envName === undefined) return undefined
    if (location === undefined) return { envName, lacks: `GOOGLE_CLOUD_LOCATION as ${LOCATION_WORDS}` }
    if (key) return { login: { accessToken: key, fields: { road: 'key', location, ...(project === undefined ? {} : { project }) } }, envName }
    if (project === undefined) return { envName, lacks: 'GOOGLE_CLOUD_PROJECT with the project ID' }
    return { login: { accessToken: env[envName]?.trim() ?? '', fields: { road: 'token', project, location } }, envName }
  },
  refresh: async (login, io) => {
    if (login.fields?.road !== 'adc') throw new SignInEnded('Google refused this API key')
    const { renewFromFile } = await import('./adc.js')
    return renewFromFile(login, io)
  },
  wire: login => {
    const fields = login.fields ?? {}
    const location = locationOf(fields.location) ?? 'global'
    const project = projectOf(fields.project)
    const baseUrl = project === undefined ? `https://${GLOBAL}/v1` : `https://${apiHost(location) ?? GLOBAL}/v1/projects/${project}/locations/${location}`
    return {
      baseUrl,
      dialect: 'chat-completions',
      models: project === undefined ? EXPRESS_SEEDS : PROJECT_SEEDS,
      liveList: false,
      stream: async function* (options, messages, io) {
        const { streamGeminiContent } = await import('../../../roads/gemini/geminiClient.js')
        yield* streamGeminiContent({
          ...options,
          url: `${baseUrl}/publishers/google/models/${encodeURIComponent(options.request.model)}:streamGenerateContent?alt=sse`,
          messages,
          fetchImpl: io.fetch,
          fetchOwnsRedirects: true,
          ...(fields.road === 'key' ? { apiKeyHeader: true } : {}),
          onTurn: () => undefined,
        })
      },
    }
  },
}
