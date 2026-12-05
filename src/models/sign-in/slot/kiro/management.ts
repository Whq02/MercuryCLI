import { passedOverAs } from '../../../../platform/errors/passedOver.js'
import { SignInStopped, type Login, type SignInIo, type SignInModel } from '../signIn.js'
import { BOOTSTRAP_REGIONS, managementUrl, profileRegion } from './addresses.js'
import { serviceHeaders, type KiroOperation } from './identity.js'

type ManagementOperation = Exclude<KiroOperation, 'GenerateAssistantResponse'>
type Page = Record<string, unknown>

export interface KiroProfile {
  arn: string
  name?: string
}

const ANTHROPIC_EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max']
const REASONING_EFFORTS: readonly string[] = ['none', 'low', 'medium', 'high', 'xhigh', 'max']

function record(value: unknown): Page | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Page) : undefined
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function settled<T>(results: readonly PromiseSettledResult<T>[]): { values: T[]; failure?: unknown } {
  const stopped = results.find(result => result.status === 'rejected' && result.reason instanceof SignInStopped)
  if (stopped?.status === 'rejected') throw stopped.reason
  const failure = results.find(result => result.status === 'rejected')
  return { values: results.flatMap(result => (result.status === 'fulfilled' ? [result.value] : [])), ...(failure?.status === 'rejected' ? { failure: failure.reason } : {}) }
}

async function call(io: SignInIo, region: string, token: string, operation: ManagementOperation, body: Page): Promise<Page> {
  const answer = await io.fetch(managementUrl(region), { method: 'POST', headers: serviceHeaders(operation, token), body: JSON.stringify(body) })
  if (!answer.ok) {
    await answer.body?.cancel()
    throw new Error(`Kiro's ${operation} in ${region} answered HTTP ${answer.status}`)
  }
  const page = record(await answer.json().catch(passedOverAs(undefined)))
  if (page === undefined) throw new Error(`Kiro's ${operation} in ${region} answered with no page`)
  return page
}

async function* pages(io: SignInIo, region: string, token: string, operation: ManagementOperation, body: Page, first?: Page): AsyncGenerator<Page> {
  const seen = new Set<string>()
  let page = first
  let nextToken: string | undefined
  while (true) {
    page ??= await call(io, region, token, operation, { ...body, ...(nextToken !== undefined ? { nextToken } : {}) })
    yield page
    const next = page.nextToken
    if (typeof next !== 'string' || next === '' || seen.has(next)) return
    seen.add(next)
    nextToken = next
    page = undefined
  }
}

export async function listProfiles(io: SignInIo, token: string, regions: readonly string[]): Promise<KiroProfile[]> {
  const listed = settled(
    await Promise.allSettled(
      regions.map(async region => {
        const found: KiroProfile[] = []
        for await (const page of pages(io, region, token, 'ListAvailableProfiles', {})) {
          for (const entry of Array.isArray(page.profiles) ? page.profiles : []) {
            const row = record(entry)
            if (row === undefined || profileRegion(row.arn) === undefined) continue
            found.push({ arn: row.arn as string, ...(typeof row.profileName === 'string' && row.profileName.trim() !== '' ? { name: row.profileName.trim() } : {}) })
          }
        }
        return found
      }),
    ),
  )
  const profiles = listed.values.flat()
  if (profiles.length === 0 && listed.failure !== undefined) throw new Error(`Kiro did not list the account's profiles (${listed.failure instanceof Error ? listed.failure.message : String(listed.failure)})`)
  return [...new Map(profiles.map(profile => [profile.arn, profile])).values()]
}

export async function keyRegion(io: SignInIo, token: string): Promise<string | undefined> {
  const probed = settled(await Promise.allSettled(BOOTSTRAP_REGIONS.map(async region => ({ region, page: await call(io, region, token, 'ListAvailableModels', { origin: 'KIRO_CLI' }) }))))
  return probed.values.length === 1 ? probed.values[0]!.region : undefined
}

function schemaAt(schema: unknown, ...keys: string[]): Page | undefined {
  let node = schema
  for (const key of keys) node = record(record(node)?.properties)?.[key]
  return record(node)
}

function words(schema: Page | undefined): string[] {
  return Array.isArray(schema?.enum) ? schema.enum.filter((word): word is string => typeof word === 'string') : []
}

function effortsOf(schema: unknown): string[] | undefined {
  const adaptive = schemaAt(schema, 'output_config', 'effort')
  const isAdaptive = adaptive !== undefined && words(schemaAt(schema, 'thinking', 'type')).includes('adaptive')
  const advertised = words(isAdaptive ? adaptive : schemaAt(schema, 'reasoning', 'effort'))
  const efforts = (isAdaptive ? ANTHROPIC_EFFORTS : REASONING_EFFORTS).filter(word => advertised.includes(word))
  return efforts.length > 0 ? efforts : undefined
}

function modelOf(raw: unknown): SignInModel | undefined {
  const row = record(raw)
  const limits = record(row?.tokenLimits)
  const window = count(limits?.maxInputTokens)
  const reply = count(limits?.maxOutputTokens)
  if (typeof row?.modelId !== 'string' || row.modelId.trim() === '' || window === undefined || reply === undefined) return undefined
  const efforts = effortsOf(row.additionalModelRequestFieldsSchema)
  return {
    id: row.modelId.trim(),
    contextWindow: window,
    ...(reply <= window ? { maxOutputTokens: reply } : {}),
    images: Array.isArray(row.supportedInputTypes) && row.supportedInputTypes.includes('IMAGE'),
    ...(efforts !== undefined ? { efforts } : {}),
  }
}

export async function kiroModels(io: SignInIo, login: Login, region: string): Promise<SignInModel[]> {
  const profileArn = login.fields?.profileArn
  const models = new Map<string, SignInModel>()
  for await (const page of pages(io, region, login.accessToken, 'ListAvailableModels', { origin: 'KIRO_CLI', ...(profileArn !== undefined ? { profileArn } : {}) })) {
    for (const raw of Array.isArray(page.models) ? page.models : []) {
      const model = modelOf(raw)
      if (model !== undefined && !models.has(model.id)) models.set(model.id, model)
    }
  }
  return [...models.values()]
}
