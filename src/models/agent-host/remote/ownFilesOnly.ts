import { isBuiltin, registerHooks } from 'node:module'

export function loadOnlyTheSentBuild(): void {
  const build = new URL('.', import.meta.url).href
  const refused = (specifier: string): Error => Object.assign(new Error(`A cloud runner loads only the files Mercury sent, so it did not load ${specifier} from this machine.`), { code: 'ERR_MODULE_NOT_FOUND' })
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (!context.parentURL?.startsWith(build) || isBuiltin(specifier) || /^(?:\/|[a-z][a-z0-9+.-]*:)/i.test(specifier)) return nextResolve(specifier, context)
      if (!/^\.{1,2}\//.test(specifier)) throw refused(specifier)
      const found = nextResolve(specifier, context)
      if (!found.url.startsWith(build)) throw refused(specifier)
      return found
    },
  })
}
