import { withDeadline } from '../../../platform/async/deadline.js'
import { errorMessage } from '../../../platform/errors/errors.js'
import { configuredCompatEndpoints } from '../../../platform/settings/compatEndpoints.js'
import { recordSignIn } from '../account-ledger/signInLedger.js'
import { signInFlows, type SignInLanding } from './flows.js'
import { signInIo } from './io.js'
import { addressRefusal, rooted } from './reach.js'
import { scrubber } from './scrub.js'
import { SignInStopped, type SignIn, type SignInField, type SignInUi } from './signIn.js'
import { loginOf, writeSignIn } from './store.js'
import { signInOn } from './switch.js'
import { offWords } from './words.js'

type SignInOutcome = { ok: true; words: string } | { ok: false; stopped: boolean; words: string }

function ownEndpointRefusal(signIn: SignIn): string | undefined {
  if (signIn.wire === undefined) return undefined
  try {
    const endpoints = configuredCompatEndpoints()
    if (endpoints.some(endpoint => !endpoint.named)) return `${signIn.label} is not offered beside a custom endpoint that has no name. Give that endpoint a name in your settings (compatProvider.<name>), then sign in to ${signIn.label}.`
    return endpoints.some(endpoint => endpoint.name === signIn.id)
      ? `compatProvider.${signIn.id} in your settings is an endpoint of your own under this name, so ${signIn.label} is not offered. Rename that block to sign in to ${signIn.label}.`
      : undefined
  } catch (error) {
    return errorMessage(error)
  }
}

export async function runSignIn(signIn: SignIn, surface: SignInUi): Promise<SignInOutcome> {
  const refused = signInOn(signIn) ? ownEndpointRefusal(signIn) : offWords(signIn)
  if (refused !== undefined) return { ok: false, stopped: false, words: refused }
  const secrets = scrubber()
  const answers: Record<string, string> = {}
  let borrowed = false
  let land!: (landing: SignInLanding) => void
  const landed = new Promise<SignInLanding>(resolve => {
    land = resolve
  })
  const stopped = (): never => {
    throw new SignInStopped()
  }
  const asked = async (field: SignInField, withdrawn?: AbortSignal): Promise<string> => {
    const answer = (await withDeadline(surface.ask(field, withdrawn), Number.POSITIVE_INFINITY, stopped, { signal: surface.signal, onAbort: stopped })).trim()
    if (answer === '' && field.optional !== true) throw new Error(`${field.label}: nothing was given, so ${signIn.label} was not signed in.`)
    if (field.choices !== undefined && answer !== '' && !field.choices.some(choice => choice.value === answer)) throw new Error(`${field.label}: ${answer} is not one of ${field.choices.map(choice => choice.value).join(', ')}.`)
    return answer
  }
  const ui: SignInUi = {
    signal: surface.signal,
    say: words => surface.say(secrets.clean(words)),
    open: page => {
      const elsewhere = addressRefusal(signIn, answers, page.url)
      if (elsewhere !== undefined) throw new Error(elsewhere)
      if (page.code !== undefined) secrets.hold(page.code)
      surface.open({ ...page, url: rooted(page.url) })
    },
    ask: async (field, withdrawn) => {
      const answer = await asked(field, withdrawn)
      if (field.secret !== undefined) secrets.hold(answer)
      else answers[field.name] = answer
      return answer
    },
  }
  try {
    if (signIn.warning !== undefined && (await asked({ name: 'warning', label: signIn.warning, choices: [{ value: 'yes', label: 'Yes, sign in' }, { value: 'no', label: 'No, leave it' }] })) !== 'yes') throw new SignInStopped()
    const io = signInIo(signIn, { fields: () => answers, hold: secrets.hold, learn: (name, value) => { answers[name] = value }, borrowed: () => { borrowed = true }, signal: surface.signal })
    const login = loginOf(await signIn.start(ui, io, signInFlows({ label: signIn.label, ui, io, landed })))
    if (login === undefined) throw new Error(`${signIn.label} finished with no token; nothing was stored.`)
    secrets.holdLogin(login)
    const elsewhere = signIn.wire === undefined ? undefined : addressRefusal(signIn, login.fields ?? {}, signIn.wire(login).baseUrl)
    if (elsewhere !== undefined) throw new Error(elsewhere)
    if (signIn.into !== undefined) await signIn.into.keep(login)
    else {
      writeSignIn(signIn.id, login, { borrowed })
      if (signIn.wire !== undefined) recordSignIn('openai-compat', 'oauth')
    }
    land({ ok: true, ...(login.who !== undefined ? { who: login.who } : {}) })
    return { ok: true, words: `${signIn.label} is signed in${login.who !== undefined ? ` as ${login.who}` : ''}.` }
  } catch (error) {
    land({ ok: false })
    if (error instanceof SignInStopped || surface.signal.aborted) return { ok: false, stopped: true, words: new SignInStopped().message }
    return { ok: false, stopped: false, words: secrets.clean(errorMessage(error)) }
  }
}
