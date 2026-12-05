import { runSignIn } from './run.js'
import type { SignIn } from './signIn.js'

export interface SignInCardView {
  id: string
  title: string
  said: readonly string[]
  page?: { url: string; code?: string }
  asking?: { label: string; hint?: string; secret: boolean; optional: boolean; choices?: readonly { value: string; label: string }[] }
  done?: { ok: boolean; stopped: boolean; receipt: string }
}

export interface SignInCard {
  view(): SignInCardView
  answer(text: string): boolean
  stop(): void
}

export function signInCard(signIn: SignIn, open: (url: string) => void, changed: (view: SignInCardView) => void): SignInCard {
  const stopper = new AbortController()
  let view: SignInCardView = { id: signIn.id, title: `${signIn.label} — ${signIn.how}`, said: signIn.note === undefined ? [] : [`${signIn.label} — ${signIn.note}`] }
  let take: ((text: string) => void) | undefined
  const show = (next: SignInCardView): void => {
    view = next
    if (!stopper.signal.aborted) changed(view)
  }
  const unasked = (): SignInCardView => {
    const { asking: _answered, ...rest } = view
    return rest
  }
  void runSignIn(signIn, {
    signal: stopper.signal,
    say: words => show({ ...view, said: [...view.said, words] }),
    open: page => {
      show({ ...view, page })
      open(page.url)
    },
    ask: (field, withdrawn) =>
      new Promise<string>(resolve => {
        const answered = (text: string): void => {
          if (take !== answered) return
          take = undefined
          show(unasked())
          resolve(text)
        }
        take = answered
        withdrawn?.addEventListener('abort', () => {
          if (take !== answered) return
          take = undefined
          show(unasked())
        }, { once: true })
        show({
          ...unasked(),
          asking: { label: field.label, ...(field.hint !== undefined ? { hint: field.hint } : {}), secret: field.secret === true, optional: field.optional === true, ...(field.choices !== undefined ? { choices: field.choices } : {}) },
        })
      }),
  }).then(outcome => show({ ...unasked(), done: { ok: outcome.ok, stopped: !outcome.ok && outcome.stopped, receipt: outcome.words } }))
  return {
    view: () => view,
    answer: text => {
      if (take === undefined || (text.trim() === '' && view.asking?.optional !== true)) return false
      take(text)
      return true
    },
    stop: () => stopper.abort(),
  }
}

export function signInCardLines(view: SignInCardView): string[] {
  const page = view.page === undefined ? [] : view.page.code === undefined ? ['Finish signing in in the browser.', 'If nothing opened, visit:', view.page.url] : ['On the sign-in page, enter this code:', `    ${view.page.code}`, 'If nothing opened, visit:', view.page.url]
  return [...view.said, ...page, ...(view.asking === undefined && view.done === undefined ? ['Waiting…'] : [])]
}

export function signInCardLegend(view: SignInCardView, typed: number): string {
  if (view.asking?.choices !== undefined) return '↑↓ move · ↵ pick · esc stop'
  const copy = view.page !== undefined && typed === 0 ? 'c copy url · ' : ''
  return `${view.asking !== undefined ? '↵ next · ' : ''}${copy}esc stop`
}
