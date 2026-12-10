import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync, type Dirent } from 'node:fs'
import { join, posix } from 'node:path'
import { bankDownloadPlan, bankDownloadScript, bankModelPath, bytesWords, folderBytes, sealBank } from './bank.js'
import { runBoxScript } from './boxExecution.js'
import { huggingFaceHubBase } from './hfRecipes.js'
import type { HostRecipe } from './recipes.js'
import { hostRunner, type HostRunner } from './ssh.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { startInterval, stopInterval } from '../../platform/async/timers.js'
import { hostOsFamily } from '../../platform/host-os/programs.js'

const partPrefix = (file: string): string => createHash('sha1').update(posix.basename(file) + '.metadata').digest('base64').replaceAll('+', '-').replaceAll('/', '_')

function bankParts(path: string, include: readonly string[]): string[] {
  const prefixes = include.length > 0 && include.every(entry => !/[*?[\]]/.test(entry)) ? new Set(include.map(partPrefix)) : undefined
  const parts: string[] = []
  const walk = (dir: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      passedOver(error)
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory()) walk(join(dir, entry.name))
      else if (entry.name.endsWith('.incomplete') && (prefixes === undefined || prefixes.has(entry.name.slice(0, entry.name.indexOf('.'))))) parts.push(join(dir, entry.name))
    }
  }
  walk(join(path, '.cache', 'huggingface', 'download'))
  return parts
}

export async function pullIntoBank(recipe: HostRecipe, folder: string, options: { signal: AbortSignal; token?: string; env?: Record<string, string>; runner?: HostRunner; progress?: (words: string) => void; hashProgress?: (words: string) => void; pollMs?: number }): Promise<Awaited<ReturnType<typeof sealBank>>> {
  const path = bankModelPath(folder, recipe)
  mkdirSync(path, { recursive: true })
  const include = bankDownloadPlan(recipe).include
  const before = new Set(bankParts(path, include))
  let stopped: string[] = []
  const mark = options.progress ?? (() => {})
  const progress = startInterval(() => { try { mark('downloading ' + bytesWords(folderBytes(path)) + ' of ' + bytesWords(recipe.weightsGb * 1e9)) } catch (error) { passedOver(error) } }, options.pollMs ?? 1000)
  try {
    const hubBase = huggingFaceHubBase()
    const env = { ...(hubBase ? { HF_ENDPOINT: hubBase } : {}), ...options.env, ...(options.token ? { HF_TOKEN: options.token } : {}) }
    await runBoxScript({ os: hostOsFamily(), target: undefined }, bankDownloadScript(recipe, path), options.runner ?? hostRunner, options.signal, 12 * 3600_000, Object.keys(env).length > 0 ? env : undefined, () => { stopped = bankParts(path, include).filter(part => !before.has(part)) })
    stopInterval(progress)
    return await sealBank(recipe, folder, options.signal, options.hashProgress ?? mark)
  } catch (error) {
    for (const part of stopped) {
      try {
        rmSync(part, { force: true })
      } catch (removal) {
        passedOver(removal)
      }
    }
    if (!options.token) throw error
    throw new Error((error instanceof Error ? error.message : String(error)).split(options.token).join('[redacted]'))
  } finally { stopInterval(progress) }
}
