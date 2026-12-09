import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { getCompileCacheDir } from 'node:module'
import { pathToFileURL } from 'node:url'
import { getMercuryHome } from '../environment/envUtils.js'
import { hostEnv } from '../environment/hostEnv.js'
import { errorMessage } from '../errors/errors.js'
import { foldPathCase, samePathCase } from '../host-os/paths.js'
import { logForDebugging } from '../logs/debugLog.js'
import { compileCacheDirUsable } from '../node-runtime/compileCachePath.js'
import { isCompileCacheBucket, pruneCompileCache } from '../node-runtime/compileCachePrune.js'
import { subprocessEnv } from '../processes/subprocessEnv.js'
import { flagEnv } from '../substrate/flagRegistry.js'
import { payloadVendoredRuntime } from './vendoredRuntime.js'

const KEY = /^[0-9a-f]{8}$/
const RECEIPT = /^\.mercury-[0-9a-f]{64}\.json$/
const directory = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true
const canonical = (path: string): string => existsSync(path) ? realpathSync.native(path) : resolve(path)
const owner = (payload: string): string => `.mercury-${createHash('sha256').update(foldPathCase(canonical(payload))).digest('hex')}.json`

function readKeys(receipt: string): string[] {
  const info = lstatSync(receipt, { throwIfNoEntry: false })
  if (!info) return []
  if (!info.isFile() || info.size > 128 * 1024) throw new Error(`invalid compile-cache receipt: ${receipt}`)
  const keys: unknown = JSON.parse(readFileSync(receipt, 'utf8'))
  if (!Array.isArray(keys) || !keys.every(key => typeof key === 'string' && KEY.test(key))) throw new Error(`invalid compile-cache keys: ${receipt}`)
  return keys
}

function removeReceipts(payload: string): void {
  const root = join(getMercuryHome(), 'compile-cache')
  if (!directory(root)) return
  const receipt = owner(payload)
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !isCompileCacheBucket(entry.name)) continue
    const bucket = join(root, entry.name)
    const mine = readKeys(join(bucket, receipt))
    if (mine.length === 0) continue
    const keep = new Set(readdirSync(bucket).filter(name => name !== receipt && RECEIPT.test(name)).flatMap(name => readKeys(join(bucket, name))))
    for (const key of mine) if (!keep.has(key)) rmSync(join(bucket, key), { force: true })
    rmSync(join(bucket, receipt))
  }
}

export function removeInstalledBytecode(payload: string): void {
  try {
    removeReceipts(payload)
  } catch (error) {
    logForDebugging(`install: bytecode for ${payload} could not be removed: ${errorMessage(error)}`)
  }
}

function publish(file: string, dest: string): void {
  try {
    renameSync(file, dest)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    const tmp = dest + `.tmp-${randomUUID()}`
    try {
      copyFileSync(file, tmp)
      renameSync(tmp, dest)
    } finally {
      rmSync(tmp, { force: true })
    }
  }
}

type WarmResult = { state: 'warmed'; modules: number } | { state: 'skipped' } | { state: 'failed'; note: string }

export function hasInstalledBytecode(payload: string): boolean {
  const bucket = getCompileCacheDir()
  return bucket !== undefined && existsSync(join(bucket, owner(payload)))
}

export async function prewarmInstalledBundle(payload: string, primary: string, options?: { node: string; timeout: number }): Promise<WarmResult> {
  const env = hostEnv()
  const home = getMercuryHome()
  const root = join(home, 'compile-cache')
  if (env.NODE_DISABLE_COMPILE_CACHE !== undefined || !compileCacheDirUsable(root) || !primary.endsWith('.mjs')) return { state: 'skipped' }
  const tmp = join(env.NODE_COMPILE_CACHE_PORTABLE === '1' ? home : root, `.prewarm-${randomUUID()}-${process.pid}`)
  if (!compileCacheDirUsable(tmp)) return { state: 'skipped' }
  try {
    if (env.NODE_COMPILE_CACHE !== undefined && !samePathCase(canonical(env.NODE_COMPILE_CACHE), canonical(root))) return { state: 'skipped' }
    mkdirSync(root, { recursive: true, mode: 0o700 })
    if (!directory(root)) throw new Error(`not a local directory: ${root}`)
    mkdirSync(tmp, { mode: 0o700 })
    try {
      const modules = [primary, ...readdirSync(payload).filter(name => /^chunk-[a-f0-9]+\.mjs$/.test(name))]
      const finish = "import{getCompileCacheDir,flushCompileCache}from'node:module';import{writeSync}from'node:fs';flushCompileCache();writeSync(1,getCompileCacheDir());process.exit(0)"
      const imports = ['data:text/javascript,' + encodeURIComponent(finish), ...modules.map(name => pathToFileURL(join(payload, name)).href)]
      const node = options?.node || flagEnv('MERCURY_NODE') || payloadVendoredRuntime(payload)?.binaryPath || process.execPath
      const generated = execFileSync(node, ['--input-type=module', '-'], {
        input: imports.map(url => `import ${JSON.stringify(url)};`).join('\n'),
        env: { ...subprocessEnv(), NODE_COMPILE_CACHE: tmp }, windowsHide: true, encoding: 'utf8', timeout: options?.timeout ?? 60_000, killSignal: 'SIGKILL', stdio: 'pipe',
      })
      const bucket = basename(generated)
      if (!isCompileCacheBucket(bucket) || !samePathCase(canonical(join(tmp, bucket)), canonical(generated))) throw new Error(`unexpected Node cache directory: ${generated}`)
      const dest = join(root, bucket)
      mkdirSync(dest, { recursive: true, mode: 0o700 })
      if (!directory(dest)) throw new Error(`not a local directory: ${dest}`)
      const keys = readdirSync(join(tmp, bucket), { withFileTypes: true }).filter(row => row.isFile() && KEY.test(row.name)).map(row => row.name)
      if (keys.length < modules.length) throw new Error(`Node generated ${keys.length} cache entries for ${modules.length} modules`)
      const receipt = join(dest, owner(payload))
      writeFileSync(join(tmp, 'receipt'), JSON.stringify([...new Set([...readKeys(receipt), ...keys])]), { mode: 0o600 })
      publish(join(tmp, 'receipt'), receipt)
      for (const key of keys) publish(join(tmp, bucket, key), join(dest, key))
      const bounded = await pruneCompileCache(home, { NODE_COMPILE_CACHE: root }, true)
      if (bounded.state !== 'complete' || bounded.removed.includes(bucket)) throw new Error(`compile cache budget check was ${bounded.state} (${bounded.removed.join(', ')}): ${dest}`)
      return { state: 'warmed', modules: modules.length }
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  } catch (error) {
    return { state: 'failed', note: errorMessage(error) }
  }
}
