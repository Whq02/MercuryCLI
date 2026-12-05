import { readFileSync } from 'node:fs'
import { sleep } from '../../../platform/async/sleep.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { isENOENT } from '../../../platform/errors/errors.js'
import { userHomeDir } from '../../../platform/host-os/files.js'
import { hostOsFamily } from '../../../platform/host-os/programs.js'
import { deadlineBreachLine, isDeadlineBreach } from '../../roads/fetchDeadline.js'
import { keeper } from './keeper.js'
import { signInFetch, signInSocket, standInWords } from './reach.js'
import { SignInStopped, type SignIn, type SignInIo, type SignInKeeper } from './signIn.js'
import { declaredEnv } from './store.js'

const REQUEST_DEADLINE_MS = 15_000
const STAND_IN_WAIT_MS = 50

export function signInIo(
  signIn: SignIn,
  run: { fields(): Readonly<Record<string, string>>; hold(value: string): void; learn?(name: string, value: string): void; borrowed?(): void; signal?: AbortSignal; turn?: true; kept?: SignInKeeper },
): SignInIo {
  const learned: Record<string, string> = {}
  const fields = run.learn === undefined ? () => ({ ...run.fields(), ...learned }) : run.fields
  const guarded = signInFetch(signIn, fields)
  const env = declaredEnv(signIn, hostEnv())
  const home = userHomeDir()
  const windows = hostOsFamily() === 'windows'
  const longestWait = standInWords() === undefined ? Number.POSITIVE_INFINITY : STAND_IN_WAIT_MS
  return {
    env,
    home,
    windows,
    kept: run.kept ?? keeper(),
    now: () => Date.now(),
    sleep: ms => sleep(Math.min(ms, longestWait), run.signal, run.turn === true ? { throwOnAbort: true } : { abortError: () => new SignInStopped() }),
    secret: run.hold,
    field: (name, value) => {
      if (run.learn === undefined) learned[name] = value
      else run.learn(name, value)
    },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const deadline = run.turn === true ? undefined : AbortSignal.timeout(REQUEST_DEADLINE_MS)
      const signals = [deadline, run.signal, init?.signal].filter((signal): signal is AbortSignal => signal !== undefined && signal !== null)
      try {
        return await guarded(input, { ...init, ...(signals.length > 0 ? { signal: AbortSignal.any(signals) } : {}) })
      } catch (error) {
        if (run.turn !== true && run.signal?.aborted) throw new SignInStopped()
        if (deadline?.aborted && isDeadlineBreach(error)) throw new Error(deadlineBreachLine(signIn.label, REQUEST_DEADLINE_MS))
        throw error
      }
    }) as typeof fetch,
    socket: async (url, init) => {
      const deadline = run.turn === true ? undefined : AbortSignal.timeout(REQUEST_DEADLINE_MS)
      try {
        return await signInSocket(signIn, fields(), url, { ...init, ...(run.signal !== undefined ? { signal: run.signal } : {}), ...(deadline !== undefined ? { handshake: deadline } : {}) })
      } catch (error) {
        if (run.turn !== true && run.signal?.aborted) throw new SignInStopped()
        if (deadline?.aborted) throw new Error(deadlineBreachLine(signIn.label, REQUEST_DEADLINE_MS))
        throw error
      }
    },
    readFile: path => {
      const named = signIn.borrows?.paths({ env, home, windows, fields: fields() }) ?? []
      if (!named.includes(path)) throw new Error(`${signIn.label} reads only the files it names (${named.join(', ') || 'none'}); ${path} is not one of them.`)
      try {
        const text = readFileSync(path, 'utf8')
        run.borrowed?.()
        return text
      } catch (error) {
        if (isENOENT(error)) return undefined
        throw error
      }
    },
  }
}
