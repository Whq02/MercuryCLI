import { runSignIn } from './run.js'
import type { SignIn } from './signIn.js'

export interface SignInCardView {
  id: string
  title: string
  note?: string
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
  let view: SignInCardView = { id: signIn.id, title: `${signIn.label} — ${signIn.how}`, ...(signIn.note === undefined ? {} : { note: `${signIn.label} — ${signIn.note}` }), said: [] }
  let take: ((text: string) => void) | undefined
  const show = (next: SignInCardView): void => {
    view = next
    if (!stopper.signal.aborted) changed(view)
  }
  const rest = (keepPage: boolean): SignInCardView => {
    const { asking: _asked, page, ...kept } = view
    return keepPage && page !== undefined ? { ...kept, page } : kept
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
          show(rest(false))
          resolve(text)
        }
        take = answered
        withdrawn?.addEventListener('abort', () => {
          if (take !== answered) return
          take = undefined
          show(rest(false))
        }, { once: true })
        show({
          ...rest(withdrawn !== undefined),
          asking: { label: field.label, ...(field.hint !== undefined ? { hint: field.hint } : {}), secret: field.secret === true, optional: field.optional === true, ...(field.choices !== undefined ? { choices: field.choices } : {}) },
        })
      }),
  }).then(outcome => show({ ...rest(false), done: { ok: outcome.ok, stopped: !outcome.ok && outcome.stopped, receipt: [...view.said, outcome.words].join(' ') } }))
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
  if (view.done !== undefined) return [view.done.receipt]
  return [...(view.note === undefined ? [] : [view.note]), ...view.said, ...page, ...(view.page === undefined && view.asking === undefined ? ['Signing in…'] : [])]
}

export function signInCardLegend(view: SignInCardView, typed: number): string {
  if (view.asking?.choices !== undefined) return '↑↓ move · ↵ pick · esc stop'
  const copy = view.page !== undefined && typed === 0 ? 'c copy url · ' : ''
  return `${view.asking !== undefined ? '↵ next · ' : ''}${copy}esc stop`
}
