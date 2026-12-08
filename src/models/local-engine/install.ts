import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import { ENGINE_COMMAND_WORDS, engineCommand, type LocalEngine } from './engine.js'
import { LLAMACPP_RELEASE, LLAMACPP_RUNTIME_BIN, LLAMACPP_RUNTIME_BIN_WIN32, llamaReleaseFiles, type GraphicsDrivers } from './server/identity.js'
import { keptLlamaServer, llamaGlibcWords, llamaRefusalWords, llamaRuntimeBin, pickLlamaRelease } from './server/llama.js'
import { homeDisplayPath } from '../../platform/host-os/paths.js'

export type LlamaCppInstallPlan =
  | { kind: 'fetch'; entry: string; archive: string; commands: string[]; replaces?: string }
  | { kind: 'needs-llamacpp'; needs: string }

export const LLAMACPP_INSTALL_WORDS = `llama.cpp release ${LLAMACPP_RELEASE.build} · checksum verified`

export async function llamaCppInstallPlan(engine: Pick<LocalEngine, 'entry' | 'llamacpp'>, io: { platform?: NodeJS.Platform; arch?: string; home?: string; env?: NodeJS.ProcessEnv; drivers?: () => Promise<GraphicsDrivers>; glibc?: () => Promise<string | undefined> } = {}): Promise<LlamaCppInstallPlan | null> {
  if (engine.llamacpp.found) return null
  const platform = io.platform ?? process.platform
  const { asset, short } = await pickLlamaRelease(io)
  if (asset === undefined) {
    const where = `on PATH, or in ${llamaRuntimeBin(io.home ?? homedir(), platform, io.env)}`
    const needs = short !== undefined ? `a llama-server built from the tag ${LLAMACPP_RELEASE.build} ${where} · ${llamaGlibcWords(short)}` : `a llama-server ${where}`
    return { kind: 'needs-llamacpp', needs: `${needs} · then /model again` }
  }
  const files = llamaReleaseFiles(asset)
  const megabytes = (files.reduce((sum, file) => sum + file.bytes, 0) / 1e6).toFixed(0)
  const there = engine.llamacpp.refusals?.find(row => row.binary.startsWith(engine.llamacpp.runtime))
  const keep = there === undefined ? undefined : await keptLlamaServer(io)
  return {
    kind: 'fetch',
    entry: engine.entry,
    archive: asset.name,
    commands: [`${ENGINE_COMMAND_WORDS} install`, `fetches ${files.map(file => file.name).join(' and ')} (${megabytes} MB) from github.com/ggml-org/llama.cpp · sha256 ${files.map(file => `${file.sha256.slice(0, 12)}…`).join(' and ')} · into ${platform === 'win32' ? ['%LOCALAPPDATA%', ...LLAMACPP_RUNTIME_BIN_WIN32].join('\\') : homeDisplayPath(LLAMACPP_RUNTIME_BIN, platform)}`],
    ...(there !== undefined && keep !== undefined ? { replaces: `${llamaRefusalWords([there])} · ↵ replaces it · its llama-server alone is kept, as ${basename(keep.kept)}` } : {}),
  }
}

type InstallOutcome = { ok: true } | { ok: false; step: string; line: string }

export async function installLlamaCpp(plan: LlamaCppInstallPlan, onLine: (line: string) => void, io: { signal?: AbortSignal; spawnImpl?: typeof spawn; env?: NodeJS.ProcessEnv } = {}): Promise<InstallOutcome> {
  if (plan.kind !== 'fetch') return { ok: false, step: 'install', line: plan.needs }
  const { command, args } = engineCommand(plan.entry)
  const launch = io.spawnImpl ?? spawn
  return new Promise<InstallOutcome>(resolve => {
    let last = ''
    let child: ReturnType<typeof spawn>
    try {
      child = launch(command, [...args, 'install'], { env: io.env ?? subprocessEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      resolve({ ok: false, step: command, line: error instanceof Error ? error.message : String(error) })
      return
    }
    const take = (chunk: Buffer | string): void => {
      for (const line of String(chunk).split(/\r?\n/)) {
        const trimmed = line.trim()
        if (trimmed === '') continue
        last = trimmed
        onLine(trimmed)
      }
    }
    child.stdout?.on('data', take)
    child.stderr?.on('data', take)
    const abort = (): void => {
      child.kill('SIGTERM')
    }
    io.signal?.addEventListener('abort', abort, { once: true })
    child.on('error', error => resolve({ ok: false, step: command, line: error.message }))
    child.on('exit', code => {
      io.signal?.removeEventListener('abort', abort)
      resolve(code === 0 ? { ok: true } : { ok: false, step: `${ENGINE_COMMAND_WORDS} install`, line: last === '' ? `exit ${code ?? 'signal'}` : last })
    })
  })
}
