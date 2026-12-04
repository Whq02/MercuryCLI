import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plant, Take } from './frameCodec.ts'

export type CorpusTake = Take & { profiles: string[]; seals: string[] }

export type SceneFile = { scene: string; size: [number, number]; takes: CorpusTake[] }

export const PLANTS: ReadonlyArray<{ scene: string; what: Plant['what'] }> = [
  { scene: 'overlay', what: 'glyph' },
  { scene: 'scripts', what: 'fg' },
]

export function readCorpus(dir: string): SceneFile[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter(name => name.endsWith('.json'))
    .sort()
    .map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')) as SceneFile)
}

export function takesFor(corpus: readonly SceneFile[], profile: string): Record<string, Take> {
  return Object.fromEntries(corpus.flatMap(file => file.takes.filter(take => take.profiles.includes(profile)).map(take => [file.scene, take] as const)))
}

export function writeCorpus(dir: string, files: readonly SceneFile[]): number {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  let bytes = 0
  for (const file of files) {
    const text = `${JSON.stringify(file)}\n`
    writeFileSync(join(dir, `${file.scene}.json`), text)
    bytes += Buffer.byteLength(text)
  }
  return bytes
}
