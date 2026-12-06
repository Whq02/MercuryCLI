import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import { ENGINE_COMMAND_WORDS, engineCommand, type LocalEngine } from './engine.js'
import { LLAMACPP_RELEASE, LLAMACPP_RUNTIME_BIN, llamaReleaseAsset } from './server/identity.js'

export type LlamaCppInstallPlan =
  | { kind: 'fetch'; entry: string; archive: string; commands: string[]; found: string }
  | { kind: 'needs-llamacpp'; needs: string; found: string }

export const LLAMACPP_INSTALL_WORDS = `llama.cpp release ${LLAMACPP_RELEASE.build} · checksum verified`

function runtimeDisplayPath(platform: NodeJS.Platform): string {
  return platform === 'win32' ? `~\\${LLAMACPP_RUNTIME_BIN.join('\\')}` : `~/${LLAMACPP_RUNTIME_BIN.join('/')}`
}

export function llamaCppInstallPlan(engine: Pick<LocalEngine, 'entry' | 'llamacpp'>, io: { platform?: NodeJS.Platform; arch?: string; home?: string } = {}): LlamaCppInstallPlan | null {
  if (engine.llamacpp.found) return null
  const platform = io.platform ?? process.platform
  const asset = llamaReleaseAsset(platform, io.arch ?? process.arch)
  if (asset === undefined) return { kind: 'needs-llamacpp', needs: `a llama-server on PATH, or in ${join(io.home ?? homedir(), ...LLAMACPP_RUNTIME_BIN)} · then /model again`, found: engine.llamacpp.refused ?? 'llama.cpp not installed' }
  const megabytes = (asset.bytes / 1e6).toFixed(0)
  return {
    kind: 'fetch',
    entry: engine.entry,
    archive: asset.name,
    commands: [`${ENGINE_COMMAND_WORDS} install`, `fetches ${asset.name} (${megabytes} MB) from github.com/ggml-org/llama.cpp · sha256 ${asset.sha256.slice(0, 12)}… · into ${runtimeDisplayPath(platform)}`],
    found: `llama.cpp not installed · release ${LLAMACPP_RELEASE.build} (${megabytes} MB) · ↵ installs it`,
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
