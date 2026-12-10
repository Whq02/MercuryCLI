import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs'
import { join } from 'node:path'

export const RUST_STD = {
  crate: 'std',
  name: 'Rust standard library',
  license: 'MIT OR Apache-2.0',
  copyright: 'The Rust Project Developers (see https://thanks.rust-lang.org)',
  repository: 'https://github.com/rust-lang/rust',
  licenseDir: 'vendor/rust-std-licences',
  licenseFiles: ['MIT.txt', 'Apache-2.0.txt'],
} as const

export type RustStdNotice = { name: string; version: string; license: string; repository: string; licenseFiles: string[] }
type CrateNotice = { name: string; version: string; license: string; licenseFiles?: readonly string[] }

const IMAGE_MAGIC = ['cffaedfe', 'cafebabe', '7f454c46', '0061736d']
const STD_SOURCE_PATH = /^[\\/]rustc[\\/][0-9a-f]{40}[\\/]library[\\/]/

export function rustcRelease(verbose: string): string | null {
  return /^release:\s*(\S+)\s*$/m.exec(verbose)?.[1] ?? null
}

export function rustStdTexts(root: string): Array<{ file: string; text: string }> {
  return RUST_STD.licenseFiles.map(file => ({ file, text: readFileSync(join(root, RUST_STD.licenseDir, file), 'utf8') }))
}

export function layRustStd(root: string, release: string, licenses: string): RustStdNotice {
  const dest = join(licenses, `${RUST_STD.crate}-${release}`)
  mkdirSync(dest, { recursive: true })
  for (const file of RUST_STD.licenseFiles) copyFileSync(join(root, RUST_STD.licenseDir, file), join(dest, file))
  return { name: RUST_STD.crate, version: release, license: RUST_STD.license, repository: RUST_STD.repository, licenseFiles: [...RUST_STD.licenseFiles] }
}

export function rustStdUnrecorded(root: string, packDir: string, crates: readonly CrateNotice[] | undefined): string | null {
  const std = crates?.find(crate => crate.name === RUST_STD.crate)
  if (std === undefined) return `NOTICES.json names no ${RUST_STD.name} (${RUST_STD.crate}) beside its crates`
  if (std.license !== RUST_STD.license) return `NOTICES.json names the ${RUST_STD.name} under ${std.license}, not ${RUST_STD.license}`
  for (const { file, text } of rustStdTexts(root)) {
    const laid = join(packDir, 'licenses', `${std.name}-${std.version}`, file)
    if (!std.licenseFiles?.includes(file) || !existsSync(laid) || readFileSync(laid, 'utf8') !== text) return `licenses/${std.name}-${std.version}/${file} is not the ${RUST_STD.name}'s text in ${RUST_STD.licenseDir}/${file}`
  }
  return null
}

function imageMagic(path: string): boolean {
  const head = Buffer.alloc(4)
  const fd = openSync(path, 'r')
  try {
    const read = readSync(fd, head, 0, 4, 0)
    return read >= 2 && (IMAGE_MAGIC.includes(head.toString('hex')) || head.toString('latin1', 0, 2) === 'MZ')
  } finally {
    closeSync(fd)
  }
}

function carriesRustStd(bytes: Buffer): boolean {
  for (let at = bytes.indexOf('rustc'); at !== -1; at = bytes.indexOf('rustc', at + 5)) {
    if (at > 0 && STD_SOURCE_PATH.test(bytes.toString('latin1', at - 1, at + 55))) return true
  }
  return false
}

export function rustBuiltFiles(dir: string): string[] {
  const found: string[] = []
  const walk = (rel: string): void => {
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const path = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile() && imageMagic(join(dir, path)) && carriesRustStd(readFileSync(join(dir, path)))) found.push(path)
    }
  }
  if (existsSync(dir)) walk('')
  return found.sort()
}
