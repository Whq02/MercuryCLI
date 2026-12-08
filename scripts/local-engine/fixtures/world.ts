import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { GgufSource } from '../../../src/models/local-engine/hfCache.ts'
import type { EngineMachine } from '../../../src/models/local-engine/fit.ts'

export const GIB = 1024 ** 3
export const FIXTURES = import.meta.dir
export const FAKE_BIN = join(FIXTURES, 'bin')
export const FAKE_LLAMA_SCRIPT = join(FIXTURES, 'fake-llama-server.ts')
export const ENGINE_ENTRY = join(FIXTURES, 'engine-entry.ts')
export const CLOSED_ADDRESS = 'http://127.0.0.1:1'
export const SEALED_ENV: Readonly<Record<string, string>> = { HF_ENDPOINT: CLOSED_ADDRESS, HTTP_PROXY: CLOSED_ADDRESS, HTTPS_PROXY: CLOSED_ADDRESS, ALL_PROXY: CLOSED_ADDRESS, http_proxy: CLOSED_ADDRESS, https_proxy: CLOSED_ADDRESS, all_proxy: CLOSED_ADDRESS, NO_PROXY: '127.0.0.1,::1', no_proxy: '127.0.0.1,::1' }

export type StandIn = 'script' | 'program'
const hostStandIn = (platform: NodeJS.Platform = process.platform): StandIn => (platform === 'win32' ? 'program' : 'script')

let programs: string | undefined

function builtLlamaServer(): string {
  if (programs === undefined) {
    const made = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'engine-stand-ins-'))
    process.on('exit', () => {
      try {
        rmSync(made, { recursive: true, force: true })
      } catch {
        return
      }
    })
    programs = made
  }
  const program = join(programs, 'llama-server.exe')
  if (existsSync(program)) return program
  const built = spawnSync(process.execPath, ['build', '--compile', FAKE_LLAMA_SCRIPT, '--outfile', program], { cwd: programs, encoding: 'utf8', env: { ...process.env, ...SEALED_ENV } })
  if (built.status !== 0 || !existsSync(program)) throw new Error(`the stand-in llama-server.exe was not built (exit ${built.status}): ${`${built.stderr ?? ''}${built.stdout ?? ''}${built.error?.message ?? ''}`.trim().slice(-600)}`)
  return program
}

function twin(from: string, to: string): void {
  try {
    linkSync(from, to)
  } catch {
    copyFileSync(from, to)
  }
}

export function placeLlamaServer(dir: string, kind: StandIn = hostStandIn()): string {
  mkdirSync(dir, { recursive: true })
  const plain = join(dir, 'llama-server')
  if (kind === 'script') {
    copyFileSync(join(FAKE_BIN, 'llama-server'), plain)
    return plain
  }
  const program = `${plain}.exe`
  twin(builtLlamaServer(), program)
  twin(program, plain)
  return program
}

export const machineOf = (ramGib: number, platform: NodeJS.Platform = 'darwin', chip = 'Apple M5 Pro'): EngineMachine => ({ platform, ramBytes: ramGib * GIB, usableBytes: Math.round(ramGib * GIB * 0.7), chip })
export const MACHINE_16 = machineOf(16, 'win32', 'Intel Core i7')
export const MACHINE_48 = machineOf(48)
export const METAL_DEVICES = 'MTL0: Apple M5 Pro (38338 MiB, 38338 MiB free)|BLAS: Accelerate (0 MiB, 0 MiB free)'

export function seedGgufCache(root: string, seeds: readonly (GgufSource & { partialBytes?: number })[]): void {
  for (const seed of seeds) {
    const base = join(root, `models--${seed.repo.replace('/', '--')}`)
    mkdirSync(join(base, 'blobs'), { recursive: true })
    mkdirSync(join(base, 'snapshots', seed.revision), { recursive: true })
    if (seed.partialBytes !== undefined) {
      writeFileSync(join(base, 'blobs', `${seed.sha256}.incomplete`), '')
      truncateSync(join(base, 'blobs', `${seed.sha256}.incomplete`), seed.partialBytes)
      continue
    }
    writeFileSync(join(base, 'blobs', seed.sha256), '')
    truncateSync(join(base, 'blobs', seed.sha256), seed.bytes)
    linkSync(join(base, 'blobs', seed.sha256), join(base, 'snapshots', seed.revision, seed.file))
  }
}

export type FakeWorld = { root: string; cache: string; home: string; cwd: string; env: NodeJS.ProcessEnv; serviceEnv: Record<string, string>; bin: string }

export function fakeWorld(prefix: string, opts: { ggufSeeds?: readonly (GgufSource & { partialBytes?: number })[]; env?: Record<string, string>; standIn?: StandIn } = {}): FakeWorld {
  const root = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', `${prefix}-`))
  const home = join(root, 'home')
  const cache = join(home, '.cache', 'huggingface', 'hub')
  const cwd = join(root, 'project')
  mkdirSync(cache, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  seedGgufCache(cache, opts.ggufSeeds ?? [])
  const asPrograms = (opts.standIn ?? hostStandIn()) === 'program'
  const bin = asPrograms ? join(root, 'bin') : FAKE_BIN
  if (asPrograms) placeLlamaServer(bin, 'program')
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: asPrograms ? [bin, '/usr/bin', '/bin'].join(delimiter) : `${FAKE_BIN}:/usr/bin:/bin`,
    HOME: home,
    ...(asPrograms ? { USERPROFILE: home, LOCALAPPDATA: join(home, 'AppData', 'Local') } : {}),
    HF_HUB_CACHE: cache,
    FAKE_LLAMA_BUN: process.execPath,
    FAKE_LLAMA_SCRIPT,
    ...opts.env,
  }
  const serviceEnv: Record<string, string> = {}
  for (const key of ['PATH', 'HOME', ...(asPrograms ? ['USERPROFILE', 'LOCALAPPDATA'] : []), 'HF_HUB_CACHE', 'FAKE_LLAMA_BUN', 'FAKE_LLAMA_SCRIPT', ...Object.keys(opts.env ?? {})]) if (env[key] !== undefined) serviceEnv[key] = env[key]!
  return { root, cache, home, cwd, env, serviceEnv, bin }
}
