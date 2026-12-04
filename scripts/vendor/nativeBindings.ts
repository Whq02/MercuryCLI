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
export const NATIVE_PACK_BINDINGS = 'bindings.d.ts'
export const NATIVE_PACK_EXPORTS = 'exports.json'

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

function typedefLines(typedefDirs: readonly string[]): string[] {
  const lines: string[] = []
  for (const dir of typedefDirs) {
    for (const name of readdirSync(dir).sort()) {
      for (const line of readFileSync(join(dir, name), 'utf8').split('\n')) {
        if (line.trim() !== '' && !lines.includes(line)) lines.push(line)
      }
    }
  }
  return lines
}

export async function renderNativeBindings(typedefDirs: readonly string[]): Promise<string> {
  const merged = mkdtempSync(join(tmpdir(), 'mercury-native-typedef-'))
  try {
    writeFileSync(join(merged, 'mercury_native'), `${typedefLines(typedefDirs).join('\n')}\n`)
    const { dts } = await generateTypeDef({ typeDefDir: merged, cwd: merged, noDtsHeader: true, constEnum: false })
    return `${withoutComments(dts).trimEnd()}\n`
  } finally {
    rmSync(merged, { recursive: true, force: true })
  }
}

export function nativeExportsOfTypedefs(typedefDirs: readonly string[], packs: readonly NativePack[]): Partial<NativeExportNames> {
  const out: Partial<NativeExportNames> = {}
  for (const pack of packs) out[pack] = []
  for (const line of typedefLines(typedefDirs)) {
    const row = JSON.parse(line) as { kind?: string; name?: string; js_mod?: string }
    if (row.kind !== 'fn' || typeof row.name !== 'string' || typeof row.js_mod !== 'string') continue
    const names = (out as Record<string, string[] | undefined>)[row.js_mod]
    if (names !== undefined && !names.includes(row.name)) names.push(row.name)
  }
  for (const names of Object.values(out)) names.sort()
  return out
}

export function renderNativeExports(table: Record<NativeSystem, NativeExportNames>): string {
  const out = [
    "import type * as bindings from './bindings.js'",
    '',
    `type Declared = { [Pack in ${NATIVE_PACKS.map(pack => `'${pack}'`).join(' | ')}]: readonly (keyof (typeof bindings)[Pack])[] }`,
    '',
    'export const NATIVE_EXPORTS = {',
  ]
  for (const system of NATIVE_SYSTEMS) {
    out.push(`  ${system}: {`)
    for (const pack of NATIVE_PACKS) {
      out.push(`    ${pack}: [`)
      for (const name of [...table[system][pack]].sort()) out.push(`      '${name}',`)
      out.push('    ],')
    }
    out.push('  },')
  }
  out.push(`} as const satisfies Record<${NATIVE_SYSTEMS.map(system => `'${system}'`).join(' | ')}, Declared>`, '')
  return out.join('\n')
}

export function nativeNamesDrift(held: NativeExportNames, built: Partial<NativeExportNames>): string[] {
  return NATIVE_PACKS.flatMap(pack => {
    const names = built[pack]
    if (names === undefined) return []
    const added = names.filter(name => !held[pack].includes(name))
    const gone = held[pack].filter(name => !names.includes(name))
    return added.length + gone.length === 0 ? [] : [`${pack}: built and not held ${added.join(', ') || 'none'} · held and not built ${gone.join(', ') || 'none'}`]
  })
}
