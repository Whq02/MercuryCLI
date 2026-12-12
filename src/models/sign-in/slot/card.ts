import { runSignIn } from './run.js'
import type { SignIn } from './signIn.js'

export interface SignInCardView {
  id: string
  title: string
  note?: string
  said: readonly string[]
  page?: { url: string; code?: string; waits: boolean }
  asking?: { label: string; hint?: string; masked: boolean; optional: boolean; choices?: readonly { value: string; label: string }[] }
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
  let saidBeforeAsking = 0
  const show = (next: SignInCardView): void => {
    view = next
    if (!stopper.signal.aborted) changed(view)
  }
  const unasked = (page: SignInCardView['page']): SignInCardView => {
    const { asking: _asked, page: _shown, ...kept } = view
    return page === undefined ? kept : { ...kept, page }
  }
  void runSignIn(signIn, {
    signal: stopper.signal,
    say: words => show({ ...view, said: [...view.said, words] }),
    open: page => {
      show({ ...view, page: { ...page, waits: true } })
      open(page.url)
    },
    ask: (field, withdrawn) =>
      new Promise<string>(resolve => {
        const orBrowser = withdrawn !== undefined
        const beside = orBrowser ? view.page : view.page === undefined || view.page.code !== undefined ? undefined : { ...view.page, waits: false }
        const answered = (text: string): void => {
          if (take !== answered) return
          take = undefined
          show(unasked(orBrowser ? undefined : view.page))
          resolve(text)
        }
        take = answered
        withdrawn?.addEventListener('abort', () => {
          if (take !== answered) return
          take = undefined
          show(unasked(undefined))
        }, { once: true })
        saidBeforeAsking = view.said.length
        show({
          ...unasked(beside),
          asking: { label: field.label, ...(field.hint !== undefined ? { hint: field.hint } : {}), masked: field.secret === 'masked', optional: field.optional === true, ...(field.choices !== undefined ? { choices: field.choices } : {}) },
        })
      }),
  }).then(outcome => show({ ...unasked(undefined), done: { ok: outcome.ok, stopped: !outcome.ok && outcome.stopped, receipt: [...view.said.slice(saidBeforeAsking), outcome.words].join(' ') } }))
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

export function signInCardLines(view: SignInCardView, brief = false): string[] {
  if (view.done !== undefined) return [view.done.receipt]
  const page = view.page
  const visit = page === undefined ? [] : brief && page.waits ? [page.url] : ['If nothing opened, visit:', page.url]
  const shown = page === undefined ? [] : !page.waits ? (view.asking === undefined ? [] : visit) : page.code === undefined ? ['Finish signing in in the browser.', ...visit] : ['On the sign-in page, enter this code:', `    ${page.code}`, ...visit]
  return [...(view.note === undefined ? [] : [view.note]), ...view.said, ...shown, ...(page?.waits !== true && view.asking === undefined ? ['Signing in…'] : [])]
}

export function signInCardLegend(view: SignInCardView, typed: number): string {
  if (view.asking?.choices !== undefined) return '↑↓ move · ↵ pick · esc stop'
  const copy = view.page?.waits === true && typed === 0 ? 'c copy url · ' : ''
  return `${view.asking !== undefined ? '↵ next · ' : ''}${copy}esc stop`
}
