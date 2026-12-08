import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { getMercuryHome } from '../environment/envUtils.js'
import { hostEnv } from '../environment/hostEnv.js'
import { errorMessage } from '../errors/errors.js'
import { samePathCase } from '../host-os/paths.js'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { flagEnv } from '../substrate/flagRegistry.js'
import { payloadVendoredRuntime, runningBundlePayloadDir } from '../update-channel/vendoredRuntime.js'
import { pruneCompileCacheAt } from './compileCachePrune.js'
import { compileCacheDirUsable, launchCacheDir, managedCacheDir, ownsVersionCaches, VERSION_CACHE_OWNER } from './compileCachePath.js'

type WarmResult = { state: 'warmed'; modules: number } | { state: 'skipped' } | { state: 'failed'; note: string }

export async function prewarmInstalledBundle(versionsDir: string, version: string, primary: string): Promise<WarmResult> {
  const env = hostEnv()
  if (env.NODE_DISABLE_COMPILE_CACHE !== undefined || !primary.endsWith('.mjs')) return { state: 'skipped' }
  const cache = managedCacheDir(versionsDir, version)
  if (!compileCacheDirUsable(cache)) return { state: 'skipped' }
  try {
    const home = getMercuryHome()
    const pin = env.NODE_COMPILE_CACHE
    if (pin !== undefined) {
      const managed = [join(home, 'compile-cache'), launchCacheDir(home, versionsDir, runningBundlePayloadDir())]
      if (!managed.some(dir => samePathCase(resolve(dir), resolve(pin)))) return { state: 'skipped' }
    }
    const root = dirname(cache)
    if (!lstatSync(root, { throwIfNoEntry: false })) {
      const staging = join(versionsDir, `.staging-cache-${randomUUID()}-${process.pid}`)
      mkdirSync(staging, { mode: 0o700 })
      try {
        writeFileSync(join(staging, VERSION_CACHE_OWNER), '', { flag: 'wx', mode: 0o600 })
        renameSync(staging, root)
      } finally {
        rmSync(staging, { recursive: true, force: true })
      }
    }
    if (!ownsVersionCaches(versionsDir)) throw new Error(`not a Mercury cache directory: ${root}`)
    mkdirSync(cache, { recursive: true, mode: 0o700 })
    if (!lstatSync(cache).isDirectory()) throw new Error(`not a local cache directory: ${cache}`)
    const payload = join(versionsDir, version)
    const modules = [primary, ...readdirSync(payload).filter(name => /^chunk-[a-f0-9]+\.mjs$/.test(name))]
    const finish = "import{getCompileCacheDir,flushCompileCache}from'node:module';if(!getCompileCacheDir())throw Error('Node compile cache unavailable');flushCompileCache();process.exit(0)"
    const imports = ['data:text/javascript,' + encodeURIComponent(finish), ...modules.map(name => pathToFileURL(join(payload, name)).href)]
    const node = flagEnv('MERCURY_NODE') || payloadVendoredRuntime(payload)?.binaryPath || process.execPath
    execFileSync(node, ['--input-type=module', '-'], {
      input: imports.map(url => `import ${JSON.stringify(url)};`).join('\n'),
      env: { ...subprocessEnv(), NODE_COMPILE_CACHE: cache },
      windowsHide: true, stdio: 'pipe', timeout: 60_000,
    })
    const bounded = await pruneCompileCacheAt(cache, true)
    if (bounded.state !== 'complete' || bounded.removed.length > 0) throw new Error(`compile cache could not be retained within its budget: ${cache}`)
    return { state: 'warmed', modules: modules.length }
  } catch (error) {
    return { state: 'failed', note: errorMessage(error) }
  }
}
