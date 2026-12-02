import { createServer } from 'node:net'
import { getSessionId } from '../../../../boot/process-state/processState.js'
import { gibWords } from '../../../../models/local-server/localServerMemory.js'
import { availableGgufMemory, findLlamaServer, type GgufServerIo } from '../../../../models/local-setup/ggufServer.js'
import { resolveSetupIo } from '../../../../models/local-setup/setupIo.js'
import { passedOver } from '../../../../platform/errors/passedOver.js'
import { getCwd } from '../../../../platform/files/cwd.js'
import { logForDebugging } from '../../../../platform/logs/debugLog.js'
import type { ServiceSpec } from '../../../engines/project-services/contracts.js'
import { readRecord, startService, stopService, waitForReady } from '../../../engines/project-services/serviceManager.js'
import type { CopyeditEngine, CopyeditEngineRow, CopyeditReply } from '../../engine.js'
import { proseParts } from '../../prose.js'
import { copyeditFilePath, copyeditFileRefusal, locateCopyeditFile } from './files.js'
import { COPYEDIT_WINDOW, copyeditFit, copyeditNeededBytes, copyeditOnCpu, readCopyeditMachine, type CopyeditMachine } from './fit.js'

export interface CopyeditHostIo extends GgufServerIo {
  machine?: CopyeditMachine
  bank?: string
}

type Refusal = { sentence: string }
type Served = { root: string; spec: ServiceSpec }

const START_WAIT_MS = 5 * 60_000
const ANSWER_WAIT_MS = 10 * 60_000
const UPSTREAM_BUILD_FLOOR = 1000
const LONGEST_PART = 4
const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length + (text.match(/[\u3400-\u9fff]/g)?.length ?? 0)

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      probe.close(() => (typeof address === 'object' && address !== null ? resolve(address.port) : reject(new Error('no loopback port'))))
    })
  })
}

async function buildOf(command: string, io: CopyeditHostIo): Promise<{ version: string; build: number } | undefined> {
  try {
    const ran = await resolveSetupIo(io).exec(command, [...(io.serverArgs ?? []), '--version'], { timeoutMs: 5000 })
    const found = /version:\s*(\S+)\s*\(build (\d+)/.exec(ran.stdout + '\n' + ran.stderr)
    return found === null ? undefined : { version: found[1]!, build: Number(found[2]) }
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

export function localCopyeditEngine(row: CopyeditEngineRow, io: CopyeditHostIo = {}): CopyeditEngine {
  let served: Served | undefined
  let spawned: ServiceSpec | undefined

  const stop = async (): Promise<void> => {
    const spec = spawned
    spawned = undefined
    served = undefined
    if (spec === undefined) return
    const stopped = await stopService(spec.cwd, spec.name)
    if ('error' in stopped || stopped.note) logForDebugging(`[copyedit] ${spec.name} was not stopped cleanly: ${'error' in stopped ? stopped.error : stopped.note}`)
  }

  const start = async (signal: AbortSignal): Promise<Served | Refusal> => {
    if (served !== undefined) return served
    const machine = io.machine ?? (await readCopyeditMachine())
    const fit = copyeditFit(row, machine)
    if (!fit.fits) return { sentence: fit.sentence }
    const place = locateCopyeditFile(row, io.bank)
    const refusal = copyeditFileRefusal(row, place)
    if (refusal !== undefined) return { sentence: refusal }
    const command = await findLlamaServer(io)
    if (command === undefined) return { sentence: 'Copyedit runs its local engines on llama.cpp and none is installed: install it (macOS: brew install llama.cpp; Windows: winget install llama.cpp), then run Copyedit again.' }
    let available: number | undefined
    try {
      available = await availableGgufMemory(io)
    } catch (error) {
      passedOver(error)
    }
    const needed = copyeditNeededBytes(row)
    if (available !== undefined && available < needed) return { sentence: `${row.label} needs ${gibWords(needed)} free and ${gibWords(available)} is free right now: close other apps and run Copyedit again, or rewrite with /paraphrase (enable paraphrase in /extensions).` }
    signal.throwIfAborted()
    const port = io.port ?? (await freePort())
    const root = 'http://127.0.0.1:' + port
    const spec: ServiceSpec = {
      name: 'copyedit-' + String(getSessionId()).slice(0, 8),
      command,
      args: [...(io.serverArgs ?? []), '-m', copyeditFilePath(row, place.folder), '-c', String(COPYEDIT_WINDOW), '-np', '1', ...(copyeditOnCpu(row, machine) ? ['-ngl', '0', '--no-repack'] : []), '--host', '127.0.0.1', '--port', String(port)],
      cwd: io.cwd ?? getCwd(),
      lifecycle: 'session',
      readiness: [{ kind: 'http', url: root + '/health' }],
      readinessMode: 'all',
      restart: 'never',
    }
    if (readRecord(spec.cwd, spec.name) !== null) await stopService(spec.cwd, spec.name)
    const started = await startService({ spec, sessionId: getSessionId(), ...(io.owner !== undefined ? { owner: io.owner } : {}) })
    if ('error' in started) return { sentence: `llama-server did not start (${started.error.replace(/[.\s]+$/, '')}): run Copyedit again.` }
    spawned = spec
    const now = resolveSetupIo(io).now
    const deadline = now() + (io.startWaitMs ?? START_WAIT_MS)
    try {
      for (;;) {
        signal.throwIfAborted()
        const ready = await waitForReady(spec.cwd, spec.name, 500)
        if (ready.ready) break
        const gone = !ready.record || ['failed', 'stopped'].includes(ready.record.state)
        if (!gone && now() < deadline) continue
        const log = started.record.logFile
        await stop()
        const found = gone && row.needsBuild !== undefined ? await buildOf(command, io) : undefined
        if (found !== undefined && row.needsBuild !== undefined && found.build >= UPSTREAM_BUILD_FLOOR && found.build < row.needsBuild) {
          return { sentence: `This llama.cpp is ${found.version} (build ${found.build}) and ${row.label} needs build ${row.needsBuild} or newer: update llama.cpp (macOS: brew upgrade llama.cpp; Windows: winget upgrade llama.cpp), then run Copyedit again.` }
        }
        return { sentence: gone ? `llama-server stopped while loading ${row.label}: read its log at ${log}, then run Copyedit again.` : `llama-server has not loaded ${row.label} in time: read its log at ${log}, then run Copyedit again.` }
      }
    } catch (error) {
      await stop()
      throw error
    }
    served = { root, spec }
    return served
  }

  const sample = async (root: string, text: string, signal: AbortSignal): Promise<string> => {
    const response = await resolveSetupIo(io).fetchImpl(root + row.recipe.path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(row.recipe.body(text)),
      signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_WAIT_MS)]),
    })
    if (!response.ok) throw new Error(`llama-server answered ${response.status}`)
    return (row.recipe.read(await response.json()) ?? '').trim()
  }

  return {
    async rewrite({ text, signal }): Promise<CopyeditReply> {
      const parts = wordCount(text) <= row.recipe.partWords ? [{ text, gap: '' }] : proseParts(text, candidate => wordCount(candidate) <= row.recipe.partWords)
      const long = parts.find(part => wordCount(part.text) > row.recipe.partWords * LONGEST_PART)
      if (long !== undefined) return { ok: false, sentence: `One sentence of this piece runs to ${wordCount(long.text)} words, more than ${row.label} can take at once: break it up, then run Copyedit again.` }
      const ready = await start(signal)
      if ('sentence' in ready) return { ok: false, sentence: ready.sentence }
      let whole = ''
      for (const part of parts) {
        let reply: CopyeditReply
        try {
          reply = await row.recipe.settle(part.text, () => sample(ready.root, part.text, signal))
        } catch (error) {
          signal.throwIfAborted()
          logForDebugging(`[copyedit] ${row.id} did not answer: ${error instanceof Error ? error.message : String(error)}`)
          await stop()
          return { ok: false, sentence: `${row.label} stopped answering: run Copyedit again and it starts afresh.` }
        }
        if (!reply.ok) return reply
        whole += reply.text + part.gap
      }
      return { ok: true, text: whole }
    },
    close: stop,
  }
}
