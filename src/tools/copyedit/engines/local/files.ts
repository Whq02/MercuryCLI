import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { bankCandidates, bankFolder, bankFree, bankModelPath, bytesWords, readBankRegistry, sealBank } from '../../../../models/hosting/bank.js'
import { pullIntoBank } from '../../../../models/hosting/bankPull.js'
import { parseBankSums } from '../../../../models/hosting/boxBank.js'
import { HOST_RECIPES, type HostRecipe } from '../../../../models/hosting/recipes.js'
import { hostRecipeSchema } from '../../../../models/hosting/recipesFile.js'
import { volumeModel } from '../../../../models/hosting/volumes.js'
import { HostRunTimedOut, type HostRunner } from '../../../../models/hosting/ssh.js'
import { errorMessage, isENOENT } from '../../../../platform/errors/errors.js'
import { passedOver } from '../../../../platform/errors/passedOver.js'
import { userHomeDir } from '../../../../platform/host-os/files.js'
import type { CopyeditEngineRow } from '../../engine.js'
import { COPYEDIT_ROWS } from '../table.js'

export type CopyeditFileState = 'ready' | 'unchecked' | 'absent'

const STALE_PART_MS = 60_000
const NO_PYTHON = /python3?(\.exe)?['"]?:? (command )?not found|python3?['"]? is not recognized|Python was not found|No developer tools were found/i

export interface CopyeditFilePlace {
  folder: string
  state: CopyeditFileState
}

interface CopyeditInstallOptions {
  signal: AbortSignal
  bank?: string
  rows?: readonly CopyeditEngineRow[]
  runner?: HostRunner
  progress?: (words: string) => void
  free?: (folder: string) => number | undefined
}

function copyeditBank(): string {
  return bankFolder() ?? join(userHomeDir(), 'mercury-model-bank')
}

function partsOf(row: CopyeditEngineRow, repoFolder: string): string[] {
  const parts = dirname(join(repoFolder, '.cache', 'huggingface', 'download', row.file))
  let names: string[]
  try {
    names = readdirSync(parts)
  } catch (error) {
    passedOver(error)
    return []
  }
  return names.filter(name => name.endsWith('.incomplete') && name.includes(`.${row.sha256}.`)).map(name => join(parts, name))
}

function removeParts(parts: readonly string[], stale: boolean): void {
  for (const part of parts) {
    try {
      if (!stale || Date.now() - statSync(part).mtimeMs >= STALE_PART_MS) rmSync(part, { force: true })
    } catch (error) {
      passedOver(error)
    }
  }
}

const bytesAt = (path: string): number => statSync(path, { throwIfNoEntry: false })?.size ?? 0

function freeBytesFor(folder: string): number | undefined {
  let at = folder
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at)
  return bankFree(at)
}

export function disconnectedCopyeditBank(): string | undefined {
  const folder = readBankRegistry().folder
  return folder !== undefined && folder !== '' && !existsSync(folder) ? folder : undefined
}

function hostRecipeOf(row: CopyeditEngineRow): HostRecipe {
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

export function copyeditFilePath(row: CopyeditEngineRow, folder: string): string {
  return join(bankModelPath(folder, hostRecipeOf(row)), row.file)
}

function copyeditFileState(row: CopyeditEngineRow, folder: string): CopyeditFileState {
  const recipe = hostRecipeOf(row)
  const directory = bankModelPath(folder, recipe)
  let changedAt: number
  try {
    const stat = lstatSync(join(directory, row.file))
    if (!stat.isFile() || stat.size !== row.bytes) return 'unchecked'
    changedAt = stat.mtimeMs
  } catch (error) {
    if (isENOENT(error) || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return 'absent'
    throw error
  }
  const receipt = readBankRegistry().models[volumeModel(recipe)]
  if (receipt?.verifiedAt === undefined || resolve(receipt.path) !== resolve(directory) || Date.parse(receipt.verifiedAt) < changedAt) return 'unchecked'
  try {
    return parseBankSums(readFileSync(join(directory, 'SHA256SUMS'), 'utf8')).get(row.file) === row.sha256 ? 'ready' : 'unchecked'
  } catch (error) {
    if (isENOENT(error)) return 'unchecked'
    throw error
  }
}

export function locateCopyeditFile(row: CopyeditEngineRow, bank?: string): CopyeditFilePlace {
  const target = bank ?? copyeditBank()
  let present: string | undefined
  for (const folder of bank !== undefined ? [bank] : new Set([target, ...bankCandidates()])) {
    let state: CopyeditFileState
    try {
      state = copyeditFileState(row, folder)
    } catch (error) {
      if (folder === target) throw error
      passedOver(error)
      continue
    }
    if (state === 'ready') return { folder, state }
    if (state === 'unchecked') present ??= folder
  }
  return present !== undefined ? { folder: present, state: 'unchecked' } : { folder: target, state: 'absent' }
}

export function copyeditFileRefusal(row: CopyeditEngineRow, place: CopyeditFilePlace): string | undefined {
  if (place.state === 'absent') return `${row.label} is not downloaded: open /copyedit and press Enter on its row.`
  if (place.state === 'unchecked') return `${row.label} is in the Bank and has not been checked: open /copyedit and press Enter on its row.`
  return undefined
}

export async function installCopyeditFile(row: CopyeditEngineRow, options: CopyeditInstallOptions): Promise<void> {
  const bank = options.bank ?? copyeditBank()
  for (const each of options.rows ?? COPYEDIT_ROWS) removeParts(partsOf(each, bankModelPath(bank, hostRecipeOf(each))), true)
  const place = locateCopyeditFile(row, options.bank)
  if (place.state === 'ready') return
  const recipe = hostRecipeOf(row)
  if (place.state === 'unchecked') {
    const path = copyeditFilePath(row, place.folder)
    const stat = lstatSync(path)
    const misplaced = stat.isSymbolicLink() ? 'a link, not a file' : !stat.isFile() ? 'not a file' : stat.size !== row.bytes ? `${stat.size.toLocaleString('en')} bytes, where the engine's file is ${row.bytes.toLocaleString('en')}` : undefined
    if (misplaced !== undefined) throw new Error(`The file at ${path} is not the one Copyedit expects (${misplaced}): move it away, then pick the engine again to download it.`)
    try {
      await sealBank(recipe, place.folder, options.signal, options.progress)
    } catch (error) {
      if (options.signal.aborted) throw error
      throw new Error(`The file at ${copyeditFilePath(row, place.folder)} is not the one Copyedit expects (${errorMessage(error).replace(/[.\s]+$/, '')}): move it away, then pick the engine again to download it.`)
    }
    return
  }
  const folder = bankModelPath(place.folder, recipe)
  const free = (options.free ?? freeBytesFor)(place.folder)
  if (free !== undefined && free < row.bytes) throw new Error(`${row.label} is ${bytesWords(row.bytes)} and ${place.folder} has ${bytesWords(free)} free: free some space, then pick the engine again.`)
  const before = new Set(partsOf(row, folder))
  const mark = options.progress
  try {
    await pullIntoBank(recipe, place.folder, {
      signal: options.signal,
      env: { HF_HUB_DISABLE_IMPLICIT_TOKEN: '1' },
      ...(options.runner !== undefined ? { runner: options.runner } : {}),
      ...(mark !== undefined ? { progress: () => mark(`downloading ${bytesWords(partsOf(row, folder).reduce((sum, part) => sum + bytesAt(part), 0) + bytesAt(copyeditFilePath(row, place.folder)))} of ${bytesWords(row.bytes)}`), hashProgress: mark } : {}),
    })
  } catch (error) {
    if (options.signal.aborted || error instanceof HostRunTimedOut) removeParts(partsOf(row, folder).filter(part => !before.has(part)), false)
    if (options.signal.aborted) throw error
    const words = errorMessage(error)
    if (NO_PYTHON.test(words)) throw new Error(`Downloading ${row.label} needs Python 3 and this machine has none: install Python 3, then pick the engine again.`)
    const last = words.split('\n').map(line => line.trim()).filter(Boolean).at(-1) ?? 'no reason given'
    throw new Error(`The download of ${row.label} did not finish (${last.slice(0, 200).replace(/[.:\s]+$/, '').replace(/[.!?] (?=[A-Z])/g, ', ')}): check the connection, then pick the engine again to download it again.`)
  }
}
