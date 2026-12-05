import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, type Dirent } from 'node:fs'
import { basename, join, posix, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bankedHostRecipes, bankModelPath, readBankRegistry, sealBank, writeBankRegistry } from '../hosting/bank.js'
import { ggufQuantGroups, type HfFile } from '../hosting/hfRecipes.js'
import { HOST_RECIPES, type HostRecipe } from '../hosting/recipes.js'
import { volumeModel } from '../hosting/volumes.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { toNativeSeparators } from '../../platform/host-os/paths.js'
import { isCopyeditModel } from '../../tools/copyedit/engines/table.js'
import { GGUF_PROJECTOR } from './ggufModels.js'

export const GGUF_FOUND_WORDS = 'read as it is: nothing names its hashes'
export interface FoundGguf { recipe: HostRecipe; directory: string }

const sizeOf = (path: string): number | undefined => {
  try {
    const stat = lstatSync(path)
    return stat.isFile() ? stat.size : undefined
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

function filesUnder(directory: string, depth: number): HfFile[] {
  const files: HfFile[] = []
  const walk = (dir: string, left: number): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      passedOver(error)
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory() && left > 0) walk(path, left - 1)
      else if (entry.isFile() && /\.gguf$/i.test(entry.name)) {
        const size = sizeOf(path)
        if (size !== undefined) files.push({ path: relative(directory, path).split(sep).join(posix.sep), size })
      }
    }
  }
  walk(directory, depth)
  return files
}

function childFolders(folder: string): string[] {
  try {
    return readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => join(folder, entry.name)).sort()
  } catch (error) {
    passedOver(error)
    return []
  }
}

function foundRecipe(directory: string, quant: string, files: readonly HfFile[], projector: HfFile | undefined): HostRecipe {
  const template = HOST_RECIPES.find(recipe => recipe.engine === 'llamacpp')!
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path))
  const first = sorted[0]!.path
  const bytes = [...sorted, ...(projector ? [projector] : [])].reduce((sum, file) => sum + file.size, 0)
  const source = pathToFileURL(join(directory, first)).href
  const name = basename(first).replace(/-00001-of-\d{5}\.gguf$/i, '').replace(/\.gguf$/i, '')
  const label = name.toUpperCase().endsWith(quant) ? name.slice(0, -quant.length).replace(/[-_.]+$/, '') : name
  return { image: template.image, cuda: template.cuda, install: template.install, engine: 'llamacpp', gpu: 'local', count: 1, vramGb: bytes / 1e9, diskGb: Math.max(1, bytes / 1e9), id: 'found-' + createHash('sha256').update(directory + '\n' + first).digest('hex').slice(0, 20), label: label + ' · ' + quant, model: basename(directory), weightFile: first, ...(projector ? { mmproj: projector.path } : {}), include: first, weightsGb: bytes / 1e9, source, verification: GGUF_FOUND_WORDS, verified: { by: 'documented', source }, flags: [] }
}

export function foundGgufs(folder: string): FoundGguf[] {
  const known = new Set(bankedHostRecipes(folder).filter(recipe => recipe.weightFile !== undefined).map(recipe => bankModelPath(folder, recipe) + '\n' + recipe.weightFile))
  const found: FoundGguf[] = []
  for (const directory of childFolders(folder)) {
    const files = filesUnder(directory, 2)
    const projectors = files.filter(file => GGUF_PROJECTOR.test(file.path))
    for (const group of ggufQuantGroups(files, true)) {
      const recipe = foundRecipe(directory, group.quant, group.files, projectors.length === 1 ? projectors[0] : undefined)
      if (known.has(directory + '\n' + recipe.weightFile) || isCopyeditModel(recipe.model.replace('--', '/'))) continue
      found.push({ recipe, directory })
    }
  }
  return found
}

export function ggufOnDisk(recipe: HostRecipe, folder: string): string | undefined {
  const files = recipe.weightManifest?.files ?? []
  if (files.length === 0) return undefined
  return childFolders(folder).find(directory => files.every(file => sizeOf(join(directory, toNativeSeparators(file.path))) === file.size))
}

export async function adoptGgufOnDisk(recipe: HostRecipe, folder: string, directory: string, signal: AbortSignal, progress: (words: string) => void): Promise<void> {
  const registry = readBankRegistry()
  writeBankRegistry({ ...registry, models: { ...registry.models, [volumeModel(recipe)]: { path: directory, bytes: 0, recipeRow: recipe } } })
  await sealBank(recipe, folder, signal, progress)
}
