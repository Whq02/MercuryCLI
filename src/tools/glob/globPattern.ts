import { existsSync, globSync, statSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { passedOver } from '../../platform/errors/passedOver.js'
import { ensureDriveRootSeparator, toPosixSeparators } from '../../platform/host-os/paths.js'

export function normalizeGlobPattern(pattern: string, platform: NodeJS.Platform = process.platform): string {
  return toPosixSeparators(pattern, platform)
}

export function splitGrepGlobField(field: string, platform: NodeJS.Platform = process.platform): string[] {
  const values: string[] = []
  for (const token of field.split(/\s+/).filter(Boolean)) {
    if (token.includes('{') && token.includes('}')) {
      values.push(normalizeGlobPattern(token, platform))
    } else {
      for (const piece of token.split(',').filter(Boolean)) {
        values.push(normalizeGlobPattern(piece, platform))
      }
    }
  }
  return values
}

export function resolveSearchGlob(pattern: string, root: string, intoMixed = true): string[] {
  if (pattern.startsWith('!')) return [pattern]
  const parts = pattern.split('/')
  let prefix = root
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    if (/[*?{\\]/.test(part)) break
    prefix = join(prefix, part)
    if (part.includes('[')) {
      if (!existsSync(prefix)) break
      parts[i] = part.replace(/[\[\]]/g, bracket => (bracket === '[' ? '[[]' : '[]]'))
    }
  }
  const escaped = parts.join('/')
  if (escaped.includes('**')) return [escaped]
  let matches: string[]
  try {
    matches = [...globSync(escaped.replace(/^\//, ''), { cwd: root })]
  } catch {
    return [escaped]
  }
  const directories = matches.filter(path => {
    try { return statSync(join(root, path)).isDirectory() } catch (error) { passedOver(error); return false }
  })
  if (directories.length === 0 || (!intoMixed && directories.length < matches.length)) return [escaped]
  const recursive = `${escaped.replace(/\/$/, '')}/**`
  return directories.length === matches.length ? [recursive] : [escaped, recursive]
}

export function globSearchDepth(patterns: readonly string[]): number | undefined {
  const positive = patterns.filter(pattern => !pattern.startsWith('!'))
  if (positive.length === 0 || positive.some(pattern => pattern.includes('**'))) return undefined
  return Math.max(...positive.map(pattern => {
    let depth = 1
    const alternatives: { start: number; max: number }[] = []
    const relative = pattern.replace(/^(?:\.\/|\/)/, '')
    for (let i = 0; i < relative.length; i++) {
      const char = relative[i]
      if (char === '\\') {
        i++
      } else if (char === '{') {
        alternatives.push({ start: depth, max: depth })
      } else if (char === ',' && alternatives.length > 0) {
        const branch = alternatives[alternatives.length - 1]!
        branch.max = Math.max(branch.max, depth)
        depth = branch.start
      } else if (char === '}' && alternatives.length > 0) {
        depth = Math.max(depth, alternatives.pop()!.max)
      } else if (char === '/') {
        depth++
      }
    }
    return depth
  }))
}

function lastSeparatorIndex(value: string): number {
  const slashIndex = value.lastIndexOf('/')
  if (sep === '/') return slashIndex
  return Math.max(slashIndex, value.lastIndexOf(sep))
}

export function extractGlobBaseDirectory(pattern: string): { baseDir: string; relativePattern: string } {
  const metaIndex = pattern.search(/[*?[{]/)
  const staticPrefix = metaIndex === -1 ? pattern : pattern.slice(0, metaIndex)
  const sepIndex = lastSeparatorIndex(staticPrefix)
  if (sepIndex === -1) {
    return {
      baseDir: metaIndex === -1 ? dirname(pattern) : '',
      relativePattern: pattern,
    }
  }
  if (sepIndex === 0) {
    return { baseDir: pattern.slice(0, 1), relativePattern: pattern.slice(1) }
  }
  return {
    baseDir: ensureDriveRootSeparator(pattern.slice(0, sepIndex)),
    relativePattern: pattern.slice(sepIndex + 1),
  }
}
