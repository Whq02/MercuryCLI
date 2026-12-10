import { Agent, request } from 'node:http'
import { createServer } from 'node:net'
import { getSessionId } from '../../../../boot/process-state/processState.js'
import { gibWords } from '../../../../models/local-server/localServerMemory.js'
import { CRITICAL_PRESSURE_WORDS, START_REFUSED_WORDS, admitLocalEngineStart, freeMemoryGapWords, startLocalEngineService } from '../../../../models/local-fit/index.js'
import { availableGgufMemory, findLlamaServer, type GgufServerIo } from '../../../../models/local-setup/ggufServer.js'
import { resolveSetupIo } from '../../../../models/local-setup/setupIo.js'
import { sleep } from '../../../../platform/async/sleep.js'
import { passedOver } from '../../../../platform/errors/passedOver.js'
import { getCwd } from '../../../../platform/files/cwd.js'
import { logForDebugging } from '../../../../platform/logs/debugLog.js'
import { pidAlive } from '../../../../platform/processes/pidAlive.js'
import type { ServiceSpec } from '../../../engines/project-services/contracts.js'
import { listRecords, readRecord, reconcileRecord, stopService, waitForReady } from '../../../engines/project-services/serviceManager.js'
import { copyeditFaults, copyeditKeepNames, copyeditPutBack, type CopyeditFault } from '../../check.js'
import type { CopyeditEngine, CopyeditEngineRow, CopyeditReply, CopyeditSample } from '../../engine.js'
import { proseParts } from '../../prose.js'
import { copyeditFilePath, copyeditFileRefusal, locateCopyeditFile } from './files.js'
import { COPYEDIT_WINDOW, copyeditFit, readCopyeditMachine, type CopyeditMachine } from './fit.js'

export interface CopyeditHostIo extends GgufServerIo {
  machine?: CopyeditMachine
  bank?: string
}

type Refusal = { sentence: string }
type Served = { port: number; agent: Agent; spec: ServiceSpec }

const START_WAIT_MS = 5 * 60_000
const ANSWER_WAIT_MS = 10 * 60_000
const PROBE_WAIT_MS = 2000
const UPSTREAM_BUILD_FLOOR = 1000
const LONGEST_PART = 4
const MOSTLY_NAMES = 0.8
const KEEP_AS_WRITTEN = ' Keep it as written; do not rewrite it yourself.'
const TRIES = 4
const FAULT_WORDS: Record<CopyeditFault, string> = {
  missing: 'a name, number, link or code of the draft missing',
  lowered: 'a name in lower case',
  'small start': 'a sentence starting with a small letter',
  dash: 'a dash between words',
  length: 'too short or too long',
  praise: 'a praise word the draft does not use',
  we: '"we", "us" or "our" where the draft has none',
  script: 'another alphabet',
  unchanged: 'the draft handed back unchanged or nearly so',
  echo: 'the instruction or an example handed back',
  placeholder: "a name's placeholder made up, doubled or lost",
  brace: 'a brace the draft does not have',
}
const SERVICE_PREFIX = 'copyedit-'
const KEEPER_MARK = 'copyedit-engine'
const KEEPER = `const { spawn } = require('node:child_process')
const [command, ...args] = process.argv.slice(process.argv.indexOf('${KEEPER_MARK}') + 2)
const engine = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true })
let ended = false
const end = () => {
  if (ended) return
  ended = true
  engine.kill()
  setTimeout(() => engine.kill('SIGKILL'), 5000).unref()
}
process.stdin.on('end', end).on('close', end).on('error', end).resume()
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, end)
engine.on('error', () => process.exit(127))
engine.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
`
const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length + (text.match(/[\u3400-\u9fff]/g)?.length ?? 0)

function failedTries(tries: readonly CopyeditFault[][]): string {
  const counts = new Map<CopyeditFault, number>()
  for (const faults of tries) for (const fault of faults) counts.set(fault, (counts.get(fault) ?? 0) + 1)
  const listed = [...counts].sort((a, b) => b[1] - a[1]).map(([fault, count]) => `${FAULT_WORDS[fault]} in ${count}`)
  return `Copyedit returned this as written: none of its ${tries.length} tries passed every check (${listed.length > 1 ? `${listed.slice(0, -1).join(', ')} and ${listed.at(-1)}` : listed[0]}).${KEEP_AS_WRITTEN}`
}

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

function ask(agent: Agent, port: number, path: string, body: string | undefined, signal: AbortSignal, waitMs: number): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const sent = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: body === undefined ? 'GET' : 'POST',
        agent,
        signal: AbortSignal.any([signal, AbortSignal.timeout(waitMs)]),
        headers: body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      },
      response => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('error', reject)
        response.on('end', () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
      },
    )
    sent.on('error', reject)
    sent.end(body)
  })
}

function servedFile(props: string): string | undefined {
  try {
    const path = (JSON.parse(props) as { model_path?: unknown } | null)?.model_path
    return typeof path === 'string' ? path : undefined
  } catch (error) {
    passedOver(error)
    return undefined
  }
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

function recordAlive(spec: ServiceSpec): boolean {
  const own = reconcileRecord(spec.cwd, spec.name)
  return own !== null && own.pid !== null && ['starting', 'ready', 'running'].includes(own.state)
}

function ownerGone(args: readonly string[]): boolean {
  const at = args.indexOf(KEEPER_MARK)
  const owner = at < 0 ? Number.NaN : Number(args[at + 1])
  return Number.isInteger(owner) && owner > 0 && owner !== process.pid && !pidAlive(owner)
}

export async function stopOrphanedCopyeditEngines(cwd: string = getCwd()): Promise<void> {
  for (const record of listRecords(cwd)) {
    if (!record.spec.name.startsWith(SERVICE_PREFIX) || record.pid === null || !ownerGone(record.spec.args)) continue
    const stopped = await stopService(cwd, record.spec.name)
    if ('error' in stopped || stopped.note) logForDebugging(`[copyedit] ${record.spec.name}, whose owner is gone, was not stopped cleanly: ${'error' in stopped ? stopped.error : stopped.note}`)
  }
}

export function localCopyeditEngine(row: CopyeditEngineRow, io: CopyeditHostIo = {}): CopyeditEngine {
  let served: Served | undefined
  let spawned: { spec: ServiceSpec; agent: Agent } | undefined

  const stop = async (): Promise<void> => {
    const mine = spawned
    spawned = undefined
    served = undefined
    if (mine === undefined) return
    mine.agent.destroy()
    const stopped = await stopService(mine.spec.cwd, mine.spec.name)
    if ('error' in stopped || stopped.note) logForDebugging(`[copyedit] ${mine.spec.name} was not stopped cleanly: ${'error' in stopped ? stopped.error : stopped.note}`)
  }

  const start = async (signal: AbortSignal): Promise<Served | Refusal> => {
    if (served !== undefined) {
      if (recordAlive(served.spec)) return served
      await stop()
    }
    const machine = io.machine ?? (await readCopyeditMachine())
    const fit = copyeditFit(row, machine)
    if (!fit.fits) return { sentence: fit.sentence }
    const place = locateCopyeditFile(row, io.bank)
    const refusal = copyeditFileRefusal(row, place)
    if (refusal !== undefined) return { sentence: refusal }
    const command = await findLlamaServer(io)
    if (command === undefined) return { sentence: 'Copyedit runs its local engines on llama.cpp and none is installed: install it (macOS: brew install llama.cpp; Windows: winget install llama.cpp), then run Copyedit again.' }
    const cwd = io.cwd ?? getCwd()
    await stopOrphanedCopyeditEngines(cwd)
    let available: number | undefined
    try {
      available = await availableGgufMemory(io)
    } catch (error) {
      passedOver(error)
    }
    const gate = await admitLocalEngineStart({ needBytes: fit.neededBytes, onDiscreteCard: false, platform: resolveSetupIo(io).platform, ...(available !== undefined ? { availableRamBytes: available } : {}) })
    if (!gate.ok) {
      const why =
        gate.reason === 'critical-pressure'
          ? `${row.label} was not started: ${CRITICAL_PRESSURE_WORDS} — run Copyedit again then`
          : `${row.label} needs ${gibWords(gate.needBytes)} free and ${gibWords(gate.freeBytes)} is free right now (${freeMemoryGapWords(gate.needBytes, gate.freeBytes)}): ${START_REFUSED_WORDS} — close other apps and run Copyedit again`
      return { sentence: `${why}, or use /paraphrase, which sends the text to Scribbr's site (enable paraphrase in /extensions).` }
    }
    signal.throwIfAborted()
    const port = io.port ?? (await freePort())
    const file = copyeditFilePath(row, place.folder)
    const offloadArgs =
      fit.placement === 'cpu'
        ? ['-ngl', '0', '--no-repack']
        : fit.placement === 'gpu-cpu'
          ? ['--fit', 'on', '--fit-target', String(fit.fitTargetMib ?? 1024), '--fit-ctx', String(COPYEDIT_WINDOW)]
          : ['--n-gpu-layers', 'all']
    const spec: ServiceSpec = {
      name: SERVICE_PREFIX + String(getSessionId()).slice(0, 8).toLowerCase(),
      command: process.execPath,
      args: ['-e', KEEPER, '--', KEEPER_MARK, String(process.pid), command, ...(io.serverArgs ?? []), '-m', file, '-c', String(COPYEDIT_WINDOW), '-np', '1', ...offloadArgs, '--cache-ram', String(fit.promptCacheMib), '--host', '127.0.0.1', '--port', String(port)],
      cwd,
      lifecycle: 'session',
      readiness: [{ kind: 'tcp', port }],
      readinessMode: 'all',
      restart: 'never',
    }
    if (readRecord(spec.cwd, spec.name) !== null) await stopService(spec.cwd, spec.name)
    const started = await startLocalEngineService(gate.pass, { spec, sessionId: getSessionId(), ...(io.owner !== undefined ? { owner: io.owner } : {}) })
    if ('error' in started) return { sentence: `llama-server did not start (${started.error.replace(/[.\s]+$/, '')}): run Copyedit again.` }
    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    spawned = { spec, agent }
    const answers = async (path: string): Promise<{ status: number; text: string } | undefined> => {
      try {
        return await ask(agent, port, path, undefined, signal, PROBE_WAIT_MS)
      } catch (error) {
        signal.throwIfAborted()
        passedOver(error)
        return undefined
      }
    }
    const now = resolveSetupIo(io).now
    const deadline = now() + (io.startWaitMs ?? START_WAIT_MS)
    try {
      for (;;) {
        signal.throwIfAborted()
        const ready = await waitForReady(spec.cwd, spec.name, 500)
        const gone = !ready.record || ['failed', 'stopped'].includes(ready.record.state)
        if (!gone && ready.ready && (await answers('/health'))?.status === 200) break
        if (!gone && now() < deadline) {
          if (ready.ready) await sleep(250, signal)
          continue
        }
        const log = started.record.logFile
        await stop()
        const found = gone && row.needsBuild !== undefined ? await buildOf(command, io) : undefined
        if (found !== undefined && row.needsBuild !== undefined && found.build >= UPSTREAM_BUILD_FLOOR && found.build < row.needsBuild) {
          return { sentence: `This llama.cpp is ${found.version} (build ${found.build}) and ${row.label} needs build ${row.needsBuild} or newer: update llama.cpp (macOS: brew upgrade llama.cpp; Windows: winget upgrade llama.cpp), then run Copyedit again.` }
        }
        return { sentence: gone ? `llama-server stopped while loading ${row.label}: read its log at ${log}, then run Copyedit again.` : `llama-server has not loaded ${row.label} in time: read its log at ${log}, then run Copyedit again.` }
      }
      const alive = recordAlive(spec)
      const props = await answers('/props')
      if (!alive || props?.status !== 200 || servedFile(props.text) !== file) {
        await stop()
        return { sentence: `Another server answered on port ${port} while ${row.label} was loading: run Copyedit again.` }
      }
    } catch (error) {
      await stop()
      throw error
    }
    served = { port, agent, spec }
    return served
  }

  const tokensOf = async (ready: Served, text: string, signal: AbortSignal): Promise<number> => {
    const answer = await ask(ready.agent, ready.port, '/tokenize', JSON.stringify({ content: text }), signal, ANSWER_WAIT_MS)
    const tokens = answer.status === 200 ? (JSON.parse(answer.text) as { tokens?: unknown } | null)?.tokens : undefined
    if (!Array.isArray(tokens)) throw new Error(`llama-server answered ${answer.status} to /tokenize`)
    return tokens.length
  }

  const sample = async (ready: Served, body: Record<string, unknown>, signal: AbortSignal): Promise<CopyeditSample> => {
    const answer = await ask(ready.agent, ready.port, row.recipe.path, JSON.stringify(body), signal, ANSWER_WAIT_MS)
    if (answer.status !== 200) throw new Error(`llama-server answered ${answer.status}`)
    const read = row.recipe.read(JSON.parse(answer.text))
    return { text: (read?.text ?? '').trim(), capped: read?.capped ?? false }
  }

  return {
    async rewrite({ text, signal, voice }): Promise<CopyeditReply> {
      const held = copyeditKeepNames(text)
      if (held.share >= MOSTLY_NAMES) return { ok: true, text, asWritten: `Copyedit returned this as written: ${Math.round(held.share * 100)}% of it is names, links and code, which never go to its engine, so too little prose was left to rewrite.${KEEP_AS_WRITTEN}` }
      const parts = wordCount(held.text) <= row.recipe.partWords ? [{ text: held.text, gap: '' }] : proseParts(held.text, candidate => wordCount(candidate) <= row.recipe.partWords)
      const long = parts.find(part => wordCount(part.text) > row.recipe.partWords * LONGEST_PART)
      if (long !== undefined) return { ok: false, sentence: `One sentence of this piece runs to ${wordCount(long.text)} words, more than ${row.label} can take at once: break it up, then run Copyedit again.` }
      const ready = await start(signal)
      if ('sentence' in ready) return { ok: false, sentence: ready.sentence }
      const examples = voice?.map(pair => `${pair.bland}\n${pair.words}`)
      let whole = ''
      for (const part of parts) {
        const draft = copyeditPutBack(part.text, held.kept)
        const failed: CopyeditFault[][] = []
        let kept: string | undefined
        try {
          const body = row.recipe.body(part.text, await tokensOf(ready, part.text, signal), voice)
          if (voice !== undefined && voice.length > 0) {
            const over = (await tokensOf(ready, String(body.prompt), signal)) + Number(body.n_predict) - COPYEDIT_WINDOW
            if (over > 0) return { ok: false, sentence: `The voice's ${voice.length} examples take ${await tokensOf(ready, row.recipe.examples(voice), signal)} of the engine's ${COPYEDIT_WINDOW} tokens, which leaves too little for this piece and its answer: cut about ${over} tokens from the examples, or send a shorter piece.` }
          }
          while (kept === undefined && failed.length < TRIES) {
            const answer = await sample(ready, body, signal)
            const text = copyeditPutBack(answer.text, held.kept)
            const faults = copyeditFaults(draft, text, { instruction: row.recipe.instruction, ...(examples !== undefined ? { examples } : {}), capped: answer.capped, placeholders: { sent: part.text, answer: answer.text } })
            if (faults.length === 0) kept = text
            else failed.push(faults)
          }
        } catch (error) {
          signal.throwIfAborted()
          logForDebugging(`[copyedit] ${row.id} did not answer: ${error instanceof Error ? error.message : String(error)}`)
          await stop()
          return { ok: false, sentence: `${row.label} stopped answering: run Copyedit again and it starts afresh.` }
        }
        if (kept === undefined) return { ok: true, text, asWritten: failedTries(failed) }
        whole += kept + part.gap
      }
      return { ok: true, text: whole }
    },
    close: stop,
  }
}
