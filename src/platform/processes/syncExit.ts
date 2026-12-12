const EXIT_ACTIONS = Symbol.for('mercury.syncExitActions')
type Registration = { action: (code: number) => void }
type ExitProcess = NodeJS.Process & { [EXIT_ACTIONS]?: Set<Registration> }

function arm(): Set<Registration> {
  const actions = new Set<Registration>()
  process.once('exit', code => {
    const leaving = [...actions]
    actions.clear()
    let firstFailure: { error: unknown } | undefined
    for (const { action } of leaving) {
      try {
        action(code)
      } catch (error) {
        firstFailure ??= { error }
      }
    }
    if (firstFailure) throw firstFailure.error
  })
  return actions
}

export function registerSyncExit<T extends void>(action: (code: number) => T): () => void {
  const actions = (process as ExitProcess)[EXIT_ACTIONS] ??= arm()
  const registration = { action }
  actions.add(registration)
  return () => { actions.delete(registration) }
}
