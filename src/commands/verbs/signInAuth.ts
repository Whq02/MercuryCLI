import { createInterface, type Interface } from 'node:readline'
import { runSignIn } from '../../models/sign-in/slot/run.js'
import type { SignIn, SignInField } from '../../models/sign-in/slot/signIn.js'

export async function signInAuthLogin(
  signIn: SignIn,
  said: (text: string) => void,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stderr,
): Promise<{ ok: boolean; receipt: string }> {
  const stopper = new AbortController()
  const typedAhead: string[] = []
  let waiting: ((line: string) => void) | undefined
  let lines: Interface | undefined
  let hidden = false
  let inputEnded = false
  const attended = (input as { isTTY?: boolean }).isTTY === true
  const read = (): void => {
    if (lines !== undefined) return
    const made = createInterface({ input, output, prompt: '', terminal: attended })
    ;(made as Interface & { _writeToOutput?: (text: string) => void })._writeToOutput = text => {
      if (!hidden) output.write(text)
      else if (text.includes('\n') || text.includes('\r')) output.write('\n')
    }
    made.on('line', line => {
      if (waiting === undefined) typedAhead.push(line)
      else waiting(line)
    })
    made.on('SIGINT', () => made.close())
    made.once('close', () => {
      inputEnded = true
      if (waiting !== undefined) stopper.abort()
    })
    lines = made
  }
  const ask = (field: SignInField, withdrawn?: AbortSignal): Promise<string> =>
    new Promise<string>(resolve => {
      const choices = field.choices
      if (field.hint !== undefined) output.write(`${field.hint}\n`)
      if (field.unasked !== undefined && !attended) {
        output.write(`${field.label}: ${choices?.find(choice => choice.value === field.unasked)?.label ?? field.unasked} — no terminal to ask on\n`)
        resolve(field.unasked)
        return
      }
      if (choices !== undefined) output.write(choices.map((choice, index) => `  ${index + 1}. ${choice.label}\n`).join(''))
      output.write(`${field.label}${choices !== undefined ? ` (1-${choices.length})` : ''}: `)
      const take = (line: string): void => {
        waiting = undefined
        hidden = false
        resolve(choices?.[Number(line.trim()) - 1]?.value ?? line)
      }
      read()
      const ahead = typedAhead.shift()
      if (ahead !== undefined) {
        take(ahead)
        return
      }
      if (inputEnded) {
        stopper.abort()
        return
      }
      hidden = field.secret === 'masked'
      waiting = take
      withdrawn?.addEventListener('abort', () => {
        if (waiting !== take) return
        waiting = undefined
        hidden = false
        output.write('\n')
      }, { once: true })
    })
  const outcome = await runSignIn(signIn, {
    signal: stopper.signal,
    say: words => said(`${words}\n`),
    open: page => said(page.code === undefined ? `Visit ${page.url}\n` : `Visit ${page.url} and enter code ${page.code}\n`),
    ask,
  })
  waiting = undefined
  lines?.close()
  return { ok: outcome.ok, receipt: outcome.words }
}
