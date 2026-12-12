import type { SignIn, SignInEnv } from '../signIn.js'

const SUFFIXES = ['.openai.azure.com', '.services.ai.azure.com']
const RESOURCE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const DEPLOYMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const MOST_DEPLOYMENTS = 6
const ENDPOINT_WORDS = 'Type the endpoint the Azure portal shows for the resource, https://<resource>.openai.azure.com or https://<resource>.services.ai.azure.com, or the resource name alone; a proxy in front of Azure is a custom endpoint, compatProvider.<name> in settings.'

type Found<T> = { found: T } | { refused: string }

function azureEndpoint(typed: string): Found<string> {
  const value = typed.trim().toLowerCase()
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//.exec(value)
  if (scheme !== null && scheme[1] !== 'https') return { refused: `An Azure endpoint begins https://. ${ENDPOINT_WORDS}` }
  const host = (scheme === null ? value : value.slice('https://'.length)).split(/[/?#]/, 1)[0]!.replace(/:443$/, '')
  const suffix = SUFFIXES.find(each => host.endsWith(each))
  const resource = suffix === undefined ? host : host.slice(0, -suffix.length)
  if (!RESOURCE.test(resource) || (suffix === undefined && (scheme !== null || value.includes('/')))) return { refused: ENDPOINT_WORDS }
  return { found: `${resource}${suffix ?? SUFFIXES[0]}` }
}

function azureDeployments(typed: string): Found<string[]> {
  const names = [...new Set(typed.split(',').map(name => name.trim()).filter(name => name !== ''))]
  const odd = names.find(name => !DEPLOYMENT.test(name))
  if (odd !== undefined) return { refused: `${odd} is not a deployment name: type the names from the Deployments page, separated by commas.` }
  if (names.length === 0 || names.length > MOST_DEPLOYMENTS) return { refused: `Type one to ${MOST_DEPLOYMENTS} deployment names, separated by commas.` }
  return { found: names }
}

function deploymentsOf(fields: Readonly<Record<string, string>> | undefined): string[] {
  const deployments = azureDeployments(fields?.deployments ?? '')
  return 'found' in deployments ? deployments.found : []
}

function ambientDeployments(env: SignInEnv): string {
  return env.AZURE_OPENAI_DEPLOYMENT?.trim() || (env.AZURE_OPENAI_DEPLOYMENT_NAME_MAP ?? '').split(',').map(pair => pair.split('=')[1]?.trim() ?? '').filter(Boolean).join(',')
}

export const signIn: SignIn = {
  id: 'azure',
  label: 'Azure OpenAI',
  how: 'endpoint, API key and deployment names',
  note: 'needs a deployed model; each deployment name stands as a model id',
  hosts: fields => {
    const endpoint = azureEndpoint(fields.endpoint ?? '')
    return 'found' in endpoint ? [endpoint.found] : []
  },
  env: ['AZURE_OPENAI_API_KEY'],
  plainEnv: ['AZURE_OPENAI_ENDPOINT', 'AZURE_OPENAI_BASE_URL', 'AZURE_OPENAI_RESOURCE_NAME', 'AZURE_OPENAI_DEPLOYMENT', 'AZURE_OPENAI_DEPLOYMENT_NAME_MAP'],
  sources: [
    { url: 'https://learn.microsoft.com/en-us/azure/foundry/openai/api-version-lifecycle', read: '2026-12-04' },
    { url: 'https://learn.microsoft.com/en-us/rest/api/microsoft-foundry/azureopenai/models', read: '2026-12-04' },
    { url: 'https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/responses', read: '2026-12-04' },
    { url: 'https://learn.microsoft.com/en-us/azure/foundry-classic/openai/how-to/create-resource', read: '2026-12-04' },
  ],
  start: async (ui, io) => {
    const endpoint = azureEndpoint(await ui.ask({ name: 'endpoint', label: 'Azure OpenAI endpoint', hint: 'https://<resource>.openai.azure.com, from the resource in the Azure portal' }))
    if ('refused' in endpoint) throw new Error(endpoint.refused)
    const accessToken = await ui.ask({ name: 'key', label: 'API key of that resource', secret: 'masked' })
    const deployments = azureDeployments(await ui.ask({ name: 'deployments', label: 'Deployment names, separated by commas', hint: 'as the Deployments page names them' }))
    if ('refused' in deployments) throw new Error(deployments.refused)
    const checked = await io.fetch(`https://${endpoint.found}/openai/v1/models`, { headers: { authorization: `Bearer ${accessToken}` } })
    if (checked.status === 401 || checked.status === 403) throw new Error(`${endpoint.found} refused this key (HTTP ${checked.status}): copy a key of that resource from the Azure portal and sign in again.`)
    if (!checked.ok) throw new Error(`${endpoint.found} answered HTTP ${checked.status} at /openai/v1/models: check that the endpoint is the resource's own and sign in again.`)
    return { accessToken, fields: { endpoint: endpoint.found, deployments: deployments.found.join(',') } }
  },
  ambient: env => {
    const accessToken = env.AZURE_OPENAI_API_KEY?.trim()
    if (!accessToken) return undefined
    const endpoint = azureEndpoint(env.AZURE_OPENAI_ENDPOINT || env.AZURE_OPENAI_BASE_URL || env.AZURE_OPENAI_RESOURCE_NAME || '')
    const deployments = azureDeployments(ambientDeployments(env))
    if (!('found' in endpoint)) return { envName: 'AZURE_OPENAI_API_KEY', lacks: "AZURE_OPENAI_ENDPOINT with the resource's endpoint" }
    if (!('found' in deployments)) return { envName: 'AZURE_OPENAI_API_KEY', lacks: 'AZURE_OPENAI_DEPLOYMENT with a deployment name' }
    return { login: { accessToken, fields: { endpoint: endpoint.found, deployments: deployments.found.join(',') } }, envName: 'AZURE_OPENAI_API_KEY' }
  },
  wire: login => ({
    baseUrl: `https://${login.fields?.endpoint ?? ''}/openai/v1`,
    dialect: 'responses',
    models: deploymentsOf(login.fields).map(id => ({ id })),
    liveList: false,
  }),
}
