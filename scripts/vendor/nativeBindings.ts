import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateTypeDef } from '@napi-rs/cli'
import { NATIVE_PACKS, type NativePack } from '../../src/platform/native/pack.ts'

export const NATIVE_SYSTEMS = ['darwin', 'linux', 'win32'] as const
export type NativeSystem = (typeof NATIVE_SYSTEMS)[number]
export type NativeExportNames = Record<NativePack, string[]>

export const NATIVE_BINDINGS_FILE = 'src/platform/native/bindings.d.ts'
export const NATIVE_EXPORTS_FILE = 'src/platform/native/exports.ts'
export const NATIVE_BINDINGS_SYSTEM: NativeSystem = 'darwin'
export const NATIVE_BINDINGS_COMMAND = 'bun run scripts/vendor/build-native.ts --write-bindings'

export function isNativeSystem(value: string): value is NativeSystem {
  return (NATIVE_SYSTEMS as readonly string[]).includes(value)
}

function withoutComments(dts: string): string {
  return dts
    .replace(/[ \t]*\/\*[\s\S]*?\*\/[ \t]*\n?/g, '')
    .split('\n')
    .filter(line => !line.trimStart().startsWith('//'))
    .join('\n')
}

export async function renderNativeBindings(typedefDirs: string[]): Promise<string> {
  const lines: string[] = []
  for (const dir of typedefDirs) {
    for (const name of readdirSync(dir).sort()) {
      for (const line of readFileSync(join(dir, name), 'utf8').split('\n')) {
        if (line.trim() !== '' && !lines.includes(line)) lines.push(line)
      }
    }
  }
  const merged = mkdtempSync(join(tmpdir(), 'mercury-native-typedef-'))
  try {
    writeFileSync(join(merged, 'mercury_native'), `${lines.join('\n')}\n`)
    const { dts } = await generateTypeDef({ typeDefDir: merged, cwd: merged, noDtsHeader: true, constEnum: false })
    return `${withoutComments(dts).trimEnd()}\n`
  } finally {
    rmSync(merged, { recursive: true, force: true })
  }
}

export function nativeExportNames(namespace: unknown): string[] {
  if (typeof namespace !== 'object' || namespace === null) return []
  return Object.entries(namespace)
    .filter(([, value]) => typeof value === 'function')
    .map(([name]) => name)
    .sort()
}

export function renderNativeExports(table: Record<NativeSystem, NativeExportNames>): string {
  const out = ['export const NATIVE_EXPORTS = {']
  for (const system of NATIVE_SYSTEMS) {
    out.push(`  ${system}: {`)
    for (const pack of NATIVE_PACKS) {
      out.push(`    ${pack}: [`)
      for (const name of [...table[system][pack]].sort()) out.push(`      '${name}',`)
      out.push('    ],')
    }
    out.push('  },')
  }
  out.push('} as const', '')
  return out.join('\n')
}

export function nativeDeclarations(dts: string): Map<string, string[]> {
  const out = new Map<string, string[]>()
  let namespace = ''
  let item: string[] | null = null
  const close = (): void => {
    if (item !== null) out.set(namespace, [...(out.get(namespace) ?? []), item.join('\n')])
    item = null
  }
  for (const line of dts.split('\n')) {
    const opened = /^export declare namespace (\w+) \{$/.exec(line)
    if (opened) {
      close()
      namespace = opened[1]!
      continue
    }
    if (line === '}') {
      close()
      namespace = ''
      continue
    }
    if (/^(export |  export )/.test(line)) {
      close()
      item = [line.trim()]
      continue
    }
    if (item !== null && line.trim() !== '') item.push(line.trim())
  }
  close()
  return out
}

export function missingNativeDeclarations(built: string, committed: string): string[] {
  const held = nativeDeclarations(committed)
  const missing: string[] = []
  for (const [namespace, items] of nativeDeclarations(built)) {
    const known = new Set(held.get(namespace) ?? [])
    for (const item of items) if (!known.has(item)) missing.push(`${namespace === '' ? '' : `${namespace}.`}${item.split('\n')[0]}`)
  }
  return missing
}
