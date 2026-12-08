import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'

export const GRAMMAR_ZSTD_LEVEL = 19

export function grammarWasmNames(dir: string): string[] {
  return readdirSync(dir).filter(name => /^tree-sitter-.+\.wasm$/.test(name)).sort()
}

export function zstdGrammar(raw: Uint8Array): Buffer {
  return zstdCompressSync(raw, {
    params: { [constants.ZSTD_c_compressionLevel]: GRAMMAR_ZSTD_LEVEL, [constants.ZSTD_c_checksumFlag]: 1 },
  })
}

function prepackedName(raw: Uint8Array): string {
  const key = createHash('sha256')
    .update(raw)
    .update(`zstd ${process.versions.zstd} level ${GRAMMAR_ZSTD_LEVEL} checksum`)
    .digest('hex')
  return `${key}.wasm.zst`
}

function decodesTo(packed: Buffer, raw: Uint8Array): boolean {
  try {
    return zstdDecompressSync(packed).equals(raw)
  } catch (error) {
    if (/^(?:ZSTD_error_|Z_BUF_ERROR$)/.test((error as NodeJS.ErrnoException).code ?? '')) return false
    throw error
  }
}

export function prepackGrammars(prepackDir: string, raws: Uint8Array[]): { packed: number; kept: number; dropped: number } {
  mkdirSync(prepackDir, { recursive: true })
  const wanted = new Set<string>()
  let packed = 0
  for (const raw of raws) {
    const name = prepackedName(raw)
    if (wanted.has(name)) continue
    wanted.add(name)
    const file = join(prepackDir, name)
    if (existsSync(file) && decodesTo(readFileSync(file), raw)) continue
    const stage = `${file}.stage-${process.pid}`
    writeFileSync(stage, zstdGrammar(raw))
    renameSync(stage, file)
    packed++
  }
  let dropped = 0
  for (const name of readdirSync(prepackDir)) {
    if (wanted.has(name)) continue
    rmSync(join(prepackDir, name), { force: true })
    dropped++
  }
  return { packed, kept: wanted.size - packed, dropped }
}

export function zstdShippedGrammars(dir: string, prepackDir: string): { grammars: number; rawBytes: number; packedBytes: number; packedNow: number } {
  const names = grammarWasmNames(dir)
  let rawBytes = 0
  let packedBytes = 0
  let packedNow = 0
  for (const name of names) {
    const raw = readFileSync(join(dir, name))
    const prepacked = join(prepackDir, prepackedName(raw))
    let packed: Buffer | null = existsSync(prepacked) ? readFileSync(prepacked) : null
    if (packed === null || !decodesTo(packed, raw)) {
      packed = zstdGrammar(raw)
      packedNow++
    }
    writeFileSync(join(dir, `${name}.zst`), packed)
    unlinkSync(join(dir, name))
    rawBytes += raw.length
    packedBytes += packed.length
  }
  return { grammars: names.length, rawBytes, packedBytes, packedNow }
}
