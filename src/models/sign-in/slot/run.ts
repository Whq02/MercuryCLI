import { errorMessage } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { configuredCompatEndpoints } from '../../../platform/settings/compatEndpoints.js'
import { recordSignIn } from '../account-ledger/signInLedger.js'
import { signInFlows, type SignInLanding } from './flows.js'
import { signInIo } from './io.js'
import { addressRefusal, rooted } from './reach.js'
import { scrubber } from './scrub.js'
import { SignInStopped, type SignIn, type SignInUi } from './signIn.js'
import { loginOf, writeSignIn } from './store.js'

export type SignInOutcome = { ok: true; words: string } | { ok: false; stopped: boolean; words: string }

function ownEndpointRefusal(signIn: SignIn): string | undefined {
  if (signIn.into !== undefined) return undefined
  try {
    return configuredCompatEndpoints().some(endpoint => endpoint.name === signIn.id)
      ? `compatProvider.${signIn.id} in your settings is an endpoint of your own under this name, so ${signIn.label} is not offered. Rename that block to sign in to ${signIn.label}.`
      : undefined
  } catch (error) {
    return errorMessage(error)
  }
}

export async function runSignIn(signIn: SignIn, surface: SignInUi): Promise<SignInOutcome> {
  const refused = ownEndpointRefusal(signIn)
  if (refused !== undefined) return { ok: false, stopped: false, words: refused }
  const secrets = scrubber()
  const answers: Record<string, string> = {}
  let borrowed = false
  let land!: (landing: SignInLanding) => void
  const landed = new Promise<SignInLanding>(resolve => {
    land = resolve
  })
  let stop!: () => void
  const stopped = new Promise<never>((_never, reject) => {
    stop = () => reject(new SignInStopped())
  })
  stopped.catch(passedOver)
  if (surface.signal.aborted) stop()
  else surface.signal.addEventListener('abort', stop, { once: true })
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
      const answer = (await Promise.race([surface.ask(field, withdrawn), stopped])).trim()
      if (answer === '' && field.optional !== true) throw new Error(`${field.label}: nothing was given, so ${signIn.label} was not signed in.`)
      if (field.choices !== undefined && answer !== '' && !field.choices.some(choice => choice.value === answer)) throw new Error(`${field.label}: ${answer} is not one of ${field.choices.map(choice => choice.value).join(', ')}.`)
      if (field.secret === true) secrets.hold(answer)
      else answers[field.name] = answer
      return answer
    },
  }
  try {
    if (signIn.warning !== undefined && (await ui.ask({ name: 'warning', label: signIn.warning, choices: [{ value: 'sign-in', label: 'Sign in' }, { value: 'stop', label: 'Stop' }] })) !== 'sign-in') throw new SignInStopped()
    const io = signInIo(signIn, { fields: () => answers, hold: secrets.hold, borrowed: () => { borrowed = true }, signal: surface.signal })
    const login = loginOf(await signIn.start(ui, io, signInFlows({ label: signIn.label, ui, io, landed })))
    if (login === undefined) throw new Error(`${signIn.label} finished with no token; nothing was stored.`)
    secrets.holdLogin(login)
    const elsewhere = signIn.wire === undefined ? undefined : addressRefusal(signIn, login.fields ?? {}, signIn.wire(login).baseUrl)
    if (elsewhere !== undefined) throw new Error(elsewhere)
    if (signIn.into !== undefined) await signIn.into.keep(login)
    else {
      writeSignIn(signIn.id, login, { borrowed })
      recordSignIn('openai-compat', 'oauth')
    }
    land({ ok: true, ...(login.who !== undefined ? { who: login.who } : {}) })
    return { ok: true, words: `${signIn.label} is signed in${login.who !== undefined ? ` as ${login.who}` : ''}.` }
  } catch (error) {
    land({ ok: false })
    if (error instanceof SignInStopped || surface.signal.aborted) return { ok: false, stopped: true, words: new SignInStopped().message }
    return { ok: false, stopped: false, words: secrets.clean(errorMessage(error)) }
  } finally {
    surface.signal.removeEventListener('abort', stop)
  }
}
