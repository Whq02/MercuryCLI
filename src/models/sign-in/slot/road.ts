import { randomUUID } from 'node:crypto'
import type { AssistantMessage, Message } from '../../../engine/message-shapes/message.js'
import { errorMessage } from '../../../platform/errors/errors.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { isRankedWireEffort } from '../../facts/pins/gptPins.js'
import type { CompatStreamEvent, CompatStreamOptions } from '../../roads/openaicompat/compatChatClient.js'
import type { CompatServerReading } from '../../roads/openaicompat/compatProbe.js'
import { signInIo } from './io.js'
import { keeper } from './keeper.js'
import { signInOf } from './list.js'
import { addressRefusal, signInFetch, signedFetch } from './reach.js'
import { freshSignIn } from './refresh.js'
import { scrubber } from './scrub.js'
import type { Login, SignIn, SignInDialect, SignInModel, SignInWire } from './signIn.js'
import { standingSignIn } from './store.js'
import { absentWords, endedWords, signInDoor } from './words.js'

type Wired = SignIn & { wire: NonNullable<SignIn['wire']> }

interface Transport {
  events: AsyncGenerator<CompatStreamEvent>
  settle?(messages: readonly AssistantMessage[]): void
}

interface SignInTurn {
  dialect: SignInDialect
  remedy: string
  replayScope: string
  baseUrl(): string
  token(): Promise<string | undefined>
  recover(): Promise<{ apiKey: string } | undefined | null>
  refusal(): string
  wrapFetch(send: typeof fetch): typeof fetch
  transport(options: CompatStreamOptions, messages: readonly Message[], standard?: () => Transport): Transport
}

type Keeper = ReturnType<typeof keeper>

const kept = { process: randomUUID(), whileLoginLasts: new Map<string, { login: string; words: Map<string, string>; held: Keeper }>() }

function keptFor(id: string, login: string): { words: Map<string, string>; held: Keeper } {
  const standing = kept.whileLoginLasts.get(id)
  if (standing?.login === login) return standing
  standing?.held.empty()
  const fresh = { login, words: new Map<string, string>(), held: keeper() }
  kept.whileLoginLasts.set(id, fresh)
  return fresh
}

export function wiredSignIn(name: string): Wired | undefined {
  const signIn = signInOf(name)
  return signIn?.wire === undefined || signIn.into !== undefined ? undefined : (signIn as Wired)
}

async function* scrubbed(events: AsyncGenerator<CompatStreamEvent>, clean: (words: string) => string): AsyncGenerator<CompatStreamEvent> {
  try {
    for await (const event of events) {
      if (event.type !== 'stream-fault') yield event
      else yield { ...event, fault: { ...event.fault, message: clean(event.fault.message), ...(event.fault.wireMessage !== undefined ? { wireMessage: clean(event.fault.wireMessage) } : {}) } }
    }
  } catch (error) {
    const said = errorMessage(error)
    if (clean(said) === said) throw error
    throw new Error(clean(said))
  }
}

function compatTransport(options: CompatStreamOptions): Transport {
  const { streamCompatChat } = require('../../roads/openaicompat/compatChatClient.js') as typeof import('../../roads/openaicompat/compatChatClient.js')
  return { events: streamCompatChat(options) }
}

function readingOf(models: readonly SignInModel[]): Required<Pick<CompatServerReading, 'models' | 'contextWindows' | 'efforts' | 'capabilities'>> {
  const contextWindows: Record<string, number> = {}
  const efforts: Record<string, string[]> = {}
  const capabilities: Record<string, { images?: boolean }> = {}
  for (const model of models) {
    if (model.contextWindow !== undefined) contextWindows[model.id] = model.contextWindow
    if (model.efforts !== undefined) efforts[model.id] = model.efforts.filter(isRankedWireEffort)
    if (model.images !== undefined) capabilities[model.id] = { images: model.images }
  }
  return { models: models.map(model => model.id), contextWindows, efforts, capabilities }
}

function withSeeds(wire: Pick<SignInWire, 'models' | 'skip'>, listed: CompatServerReading): CompatServerReading {
  const seeds = readingOf(wire.models)
  const models = listed.models.filter(id => !(wire.skip ?? []).some(source => new RegExp(source, 'i').test(id)))
  const capabilities = { ...listed.capabilities }
  for (const [id, seeded] of Object.entries(seeds.capabilities)) capabilities[id] = { ...seeded, ...capabilities[id] }
  return {
    ...listed,
    models: models.length > 0 ? models : seeds.models,
    contextWindows: { ...seeds.contextWindows, ...listed.contextWindows },
    efforts: { ...seeds.efforts, ...listed.efforts },
    capabilities,
  }
}

export function signInSeeds(signIn: Wired): CompatServerReading | undefined {
  const standing = standingSignIn(signIn)
  return standing.state === 'absent' ? undefined : withSeeds(signIn.wire(standing.login), { models: [], contextWindows: {} })
}

export async function signInReading(signIn: Wired, opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<CompatServerReading> {
  const fresh = await freshSignIn(signIn, opts.signal !== undefined ? { signal: opts.signal } : {})
  if ('refusal' in fresh) throw new Error(fresh.refusal)
  const wire = signIn.wire(fresh.login)
  if (!wire.liveList) return withSeeds(wire, { models: [], contextWindows: {} })
  const secrets = scrubber()
  secrets.holdLogin(fresh.login)
  const fields = (): Readonly<Record<string, string>> => fresh.login.fields ?? {}
  try {
    if (wire.list !== undefined) return withSeeds(wire, readingOf(await wire.list(signInIo(signIn, { fields, hold: secrets.hold, ...(opts.signal !== undefined ? { signal: opts.signal } : {}) }))))
    const guarded = signInFetch(signIn, fields, opts.fetchImpl)
    const { inspectCompatServer } = require('../../roads/openaicompat/compatProbe.js') as typeof import('../../roads/openaicompat/compatProbe.js')
    const listed = await inspectCompatServer(
      { baseUrl: wire.baseUrl, dialect: wire.dialect, ...(wire.headers ? { headers: { ...wire.headers } } : {}) },
      { key: fresh.login.accessToken, fetchImpl: wire.sign === undefined ? guarded : signedFetch(wire.sign, guarded), ...(opts.signal !== undefined ? { signal: opts.signal } : {}) },
    )
    return withSeeds(wire, listed)
  } catch (error) {
    throw new Error(secrets.clean(errorMessage(error)))
  }
}

export function signInTurn(signIn: Wired, model: string, signal: AbortSignal): SignInTurn {
  const standing = standingSignIn(signIn)
  const secrets = scrubber()
  let login: Login | undefined = standing.state === 'absent' ? undefined : standing.login
  if (login !== undefined) secrets.holdLogin(login)
  let said = standing.state === 'absent' ? absentWords(signIn) : standing.state === 'ended' ? endedWords(signIn) : ''
  const wire = (): SignInWire | undefined => (login === undefined ? undefined : signIn.wire(login))
  const first = wire()
  const lasting = (): { words: Map<string, string>; held: Keeper } => keptFor(signIn.id, standing.state === 'absent' ? '' : standing.source === 'env' ? standing.envName : String(standing.since))
  const fields = (): Readonly<Record<string, string>> => login?.fields ?? {}
  const baseUrl = (): string => {
    const now = wire()
    return now?.route?.(model)?.baseUrl ?? now?.baseUrl ?? ''
  }
  const token = async (force: boolean): Promise<string | undefined> => {
    const fresh = await freshSignIn(signIn, { signal, ...(force ? { force: true } : {}) })
    if ('refusal' in fresh) {
      said = fresh.refusal
      return undefined
    }
    if (fresh.trouble !== undefined) logForDebugging(`[sign-in:${signIn.id}] the renewal did not go through (${fresh.trouble}); the standing token is in use`, { level: 'warn' })
    login = fresh.login
    secrets.holdLogin(login)
    const elsewhere = addressRefusal(signIn, fields(), baseUrl())
    if (elsewhere !== undefined) {
      said = elsewhere
      return undefined
    }
    return fresh.login.accessToken
  }
  return {
    dialect: first?.route?.(model)?.dialect ?? first?.dialect ?? 'chat-completions',
    remedy: `${signInDoor(signIn.id)} signs in again.`,
    replayScope: first?.replaysWithinProcess === true ? `:${kept.process}` : '',
    baseUrl,
    token: () => token(false),
    recover: async () => {
      if (signIn.refresh === undefined || standing.state !== 'signed-in' || standing.source === 'env') return null
      const renewed = await token(true)
      return renewed === undefined ? undefined : { apiKey: renewed }
    },
    refusal: () => said,
    wrapFetch: send => {
      const guarded = signInFetch(signIn, fields, send)
      const now = wire()
      const signed = now?.sign === undefined ? guarded : signedFetch(now.sign, guarded)
      const carried = now?.wrap === undefined ? signed : now.wrap(signed, lasting().words)
      return (async (input: string | URL | Request, init?: RequestInit) => {
        const answer = await carried(input, init)
        if (answer.ok) return answer
        const said = await answer.text()
        const headers = new Headers(answer.headers)
        headers.delete('content-length')
        headers.delete('content-encoding')
        return new Response(said === '' ? null : secrets.clean(said), { status: answer.status, statusText: answer.statusText, headers })
      }) as typeof fetch
    },
    transport: (options, messages, standard) => {
      const own = wire()?.stream?.(options, messages, signInIo(signIn, { fields, hold: secrets.hold, signal, turn: true, kept: lasting().held }))
      const carried: Transport = own !== undefined ? { events: own } : standard?.() ?? compatTransport(options)
      return { ...carried, events: scrubbed(carried.events, secrets.clean) }
    },
  }
}
