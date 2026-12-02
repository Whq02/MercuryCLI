import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { bankFolder, bankFree, bankModelPath, bytesWords, rememberBankFolder, sealBank } from '../../../../models/hosting/bank.js'
import { pullIntoBank } from '../../../../models/hosting/bankPull.js'
import { parseBankSums } from '../../../../models/hosting/boxBank.js'
import { huggingFaceTokenRead } from '../../../../models/hosting/hfRecipes.js'
import { HOST_RECIPES, type HostRecipe } from '../../../../models/hosting/recipes.js'
import { hostRecipeSchema } from '../../../../models/hosting/recipesFile.js'
import type { HostRunner } from '../../../../models/hosting/ssh.js'
import { errorMessage, isENOENT } from '../../../../platform/errors/errors.js'
import { userHomeDir } from '../../../../platform/host-os/files.js'
import type { CopyeditLocalRow } from '../../engine.js'

export type CopyeditFileState = 'ready' | 'unchecked' | 'absent'

export interface CopyeditInstallOptions {
  signal: AbortSignal
  runner?: HostRunner
  progress?: (words: string) => void
}

export function copyeditBank(): string {
  return bankFolder() ?? join(userHomeDir(), 'mercury-model-bank')
}

function hostRecipeOf(row: CopyeditLocalRow): HostRecipe {
  const template = HOST_RECIPES.find(recipe => recipe.engine === 'llamacpp')!
  const source = 'https://huggingface.co/' + row.repo
  return hostRecipeSchema.parse({
    image: template.image,
    cuda: template.cuda,
    install: template.install,
    engine: 'llamacpp',
    gpu: 'local',
    count: 1,
    vramGb: row.bytes / 1e9,
    diskGb: Math.max(1, row.bytes / 1e9),
    id: 'local-' + createHash('sha256').update(row.repo + '/' + row.file).digest('hex').slice(0, 20),
    label: row.label,
    model: row.repo,
    weightFile: row.file,
    include: row.file,
    weightsGb: row.bytes / 1e9,
    weightManifest: { model: row.repo, revision: row.revision, include: row.file, files: [{ path: row.file, size: row.bytes, sha256: row.sha256 }] },
    source,
    verification: 'Hugging Face file manifest',
    verified: { by: 'unverified', source },
    flags: [],
  })
}

export function copyeditFilePath(row: CopyeditLocalRow, folder: string): string {
  return join(bankModelPath(folder, hostRecipeOf(row)), row.file)
}

export function copyeditFileState(row: CopyeditLocalRow, folder: string): CopyeditFileState {
  const directory = bankModelPath(folder, hostRecipeOf(row))
  try {
    const stat = lstatSync(join(directory, row.file))
    if (!stat.isFile() || stat.size !== row.bytes) return 'absent'
  } catch (error) {
    if (isENOENT(error) || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return 'absent'
    throw error
  }
  try {
    return parseBankSums(readFileSync(join(directory, 'SHA256SUMS'), 'utf8')).get(row.file) === row.sha256 ? 'ready' : 'unchecked'
  } catch (error) {
    if (isENOENT(error)) return 'unchecked'
    throw error
  }
}

export async function installCopyeditFile(row: CopyeditLocalRow, folder: string, options: CopyeditInstallOptions): Promise<void> {
  const state = copyeditFileState(row, folder)
  if (state === 'ready') return
  const recipe = hostRecipeOf(row)
  if (state === 'unchecked') {
    try {
      await sealBank(recipe, folder, options.signal, options.progress)
    } catch (error) {
      if (options.signal.aborted) throw error
      throw new Error(`The file at ${copyeditFilePath(row, folder)} is not the one Copyedit expects (${errorMessage(error).replace(/[.\s]+$/, '')}): move it away, then pick the engine again to download it.`)
    }
    return
  }
  const free = bankFree(folder)
  if (free !== undefined && free < row.bytes) throw new Error(`${row.label} is ${bytesWords(row.bytes)} and ${folder} has ${bytesWords(free)} free: free some space, then pick the engine again.`)
  const bank = rememberBankFolder(folder)
  const token = huggingFaceTokenRead()
  try {
    await pullIntoBank(recipe, bank, { signal: options.signal, ...(token.state === 'ok' ? { token: token.token } : {}), ...(options.runner !== undefined ? { runner: options.runner } : {}), ...(options.progress !== undefined ? { progress: options.progress } : {}) })
  } catch (error) {
    if (options.signal.aborted) throw error
    const last = errorMessage(error).split('\n').map(line => line.trim()).filter(Boolean).at(-1) ?? 'no reason given'
    throw new Error(`The download of ${row.label} did not finish (${last.slice(0, 200).replace(/[.\s]+$/, '')}): check the connection, then pick the engine again and it resumes.`)
  }
}
