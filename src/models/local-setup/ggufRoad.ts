import { join } from 'node:path'
import { passedOverAs } from '../../platform/errors/passedOver.js'
import { flagPair } from '../../platform/substrate/flagRegistry.js'
import { bankFolder, bankFree, bankModelPath, bankState, bytesWords, shortFolder, verifyBank } from '../hosting/bank.js'
import { pullIntoBank } from '../hosting/bankPull.js'
import { huggingFaceTokenRead, huggingFaceTokenUnreadNote, type HfFile } from '../hosting/hfRecipes.js'
import type { HostRunner } from '../hosting/ssh.js'
import type { HostRecipe } from '../hosting/recipes.js'
import { LLAMACPP_RELEASE, type LlamaGlibcShort, type LlamaReleasePick } from '../local-engine/server/identity.js'
import { llamaGlibcWords, pickLlamaRelease } from '../local-engine/server/llama.js'
import type { LocalServerKind } from '../roads/local/localDiscovery.js'
import { gibWords, tokensWords } from '../local-server/localServerMemory.js'
import { freeMemoryGapWords } from '../local-fit/index.js'
import { GGUF_CACHE_WORDS, ggufCacheWords, ggufOptionWords, ggufRoomWords, readGgufMachine, type GgufMachine } from './ggufFit.js'
import { adoptGgufOnDisk, GGUF_FOUND_WORDS, ggufOnDisk, type FoundGguf } from './ggufFound.js'
import { bankGgufModel, folderGgufModel, ggufCarriesDraftHead, ggufChoices, ggufHubOptions, ggufLargestFirst, ggufModelName, ggufPlanOf, ggufRowName, ggufTooLargeWords, localGgufHeaders, withProjector, type GgufChoice, type GgufModel } from './ggufModels.js'
import { sizeGgufModel, stubGgufModel } from './ggufSizing.js'
import { GGUF_RECOVERY_PAUSES_MS, ggufGaveUpWords, ggufRestartedWords, ggufRestartWords } from './ggufFault.js'
import { ggufComputeFault, ggufGpuMemorySaid } from './ggufRecover.js'
import { availableGgufMemory, GGUF_IDLE_SECONDS, ggufServerPlan, startGgufServer, stopGgufServer, type GgufServerIo } from './ggufServer.js'
import { ggufServiceOf } from './ggufServers.js'
import { fetchLlamaEngine, LLAMA_SLEEP_FLAG, llamaDevice, llamaEngineCandidates, llamaEngineFor, llamaEngineWords, llamaFetchChoice, llamaFetchWords, llamaPinLoads, llamaSizeLimit, nameLlamaServer, type LlamaEngine, type LlamaFetched } from './llamaEngine.js'
import { resolveSetupIo } from './setupIo.js'
import { pickAndProve } from './setupProve.js'
import { streamed } from './setupRoad.js'
import { SETUP_STOP, type ProveResult } from './setupTypes.js'

export type SetupLine = 'model' | 'engine' | 'window' | 'start' | 'prove'
export const SETUP_LINES: readonly SetupLine[] = ['model', 'engine', 'window', 'start', 'prove']
export const SETUP_LINE_WORDS: Readonly<Record<SetupLine, string>> = { model: 'the model', engine: 'the engine', window: 'the window', start: 'start it', prove: 'prove it' }
export type SetupLineState = 'waiting' | 'running' | 'done' | 'failed'
interface SetupChoice { value: string; words: string; short?: string; input?: string; note?: string }
export interface SetupAsk { line: SetupLine; words: string; choices: SetupChoice[] }
export type SetupAnswer = { value: string; text?: string } | typeof SETUP_STOP
type SetupAskFn = (ask: SetupAsk) => Promise<SetupAnswer>
export type ChecklistEvent =
  | { type: 'line'; line: SetupLine; state: SetupLineState; words: string }
  | { type: 'note'; words: string }
  | { type: 'done'; reason: 'finished' | 'stopped' | 'ended'; words: string; ready?: ProveResult }
export type GgufPick =
  | { kind: 'bank'; recipe: HostRecipe }
  | { kind: 'found'; found: FoundGguf }
  | { kind: 'hub'; repo: string; revision: string; model: GgufModel; projectors: HfFile[] }
  | { kind: 'server'; root: string; server: LocalServerKind; wireId: string; label: string; window?: number }
export interface GgufSetupIo extends GgufServerIo { hubBase?: string; bankRunner?: HostRunner; machine?: GgufMachine; release?: LlamaReleasePick }

const SETUP_ASK_KEEPS = '↵ keeps it'
const SETUP_PULL_VALUE = 'pull'
const SETUP_FETCH_VALUE = 'fetch'
const SETUP_NAME_VALUE = 'name'
const SETUP_LOOK_VALUE = 'look'
const SETUP_KEEP_VALUE = 'keep'
const SETUP_STOP_VALUE = SETUP_STOP
const SETUP_USE_VALUE = 'use:'
const ownEngineWords = (short: LlamaGlibcShort | undefined): string =>
  short !== undefined
    ? `build llama.cpp ${LLAMACPP_RELEASE.build} or newer from github.com/ggml-org/llama.cpp (${llamaGlibcWords(short, 'its release')}), then look again`
    : `install llama.cpp ${LLAMACPP_RELEASE.build} or newer from github.com/ggml-org/llama.cpp (it publishes no build that Mercury fetches for this machine), then look again`

const idleWords = `sleeps after ${GGUF_IDLE_SECONDS / 60} minutes idle`
const roomWords = (needBytes: number, freeBytes: number): string => `needs ${gibWords(needBytes)}, ${gibWords(freeBytes)} free now (${freeMemoryGapWords(needBytes, freeBytes)}) · other apps make room`
const waiting: Readonly<Record<SetupLine, string>> = { model: 'reading the file', engine: 'finding a llama.cpp that loads it', window: 'from the fit', start: 'serves on 127.0.0.1', prove: 'one turn that reads a file with a tool' }

function windowChoiceWords(model: GgufModel, choice: GgufChoice): { words: string; short: string } {
  if (choice.kind === 'derived') return { words: `${choice.option.window.toLocaleString('en-US')} tokens ${ggufCacheWords(choice.option)}`, short: ggufOptionWords(choice.option) }
  const window = model.fit!.window.toLocaleString('en-US')
  const head = ggufCarriesDraftHead(model) ? ' with the draft head' : ''
  if (!ggufLargestFirst(model)) return { words: `${window} tokens ${GGUF_CACHE_WORDS.f16}${head}`, short: `${window} ${GGUF_CACHE_WORDS.f16}${head}` }
  return { words: `${window} tokens ${GGUF_CACHE_WORDS.f16}${head}, as before`, short: `${window} as before` }
}

function nextChoiceWords(model: GgufModel, picked: GgufChoice): string | undefined {
  if (picked.kind !== 'derived') return undefined
  const option = picked.option
  const rungs = model.derived![option.draft ? 'drafted' : 'options']
  const next = (option.draft ? model.derived!.options.find(row => row.window === option.window) : undefined) ?? rungs[rungs.indexOf(option) + 1]
  return next !== undefined ? windowChoiceWords(model, { kind: 'derived', option: next }).words : undefined
}

function choiceValue(choice: GgufChoice): string {
  return choice.kind === 'today' ? 'today' : `${choice.option.window}:${choice.option.cache}${choice.option.draft ? ':draft' : ''}${choice.option.projector === 'cpu' ? ':cpu' : ''}${choice.option.ubatch !== undefined ? `:ub${choice.option.ubatch}` : ''}`
}

export async function* runGgufChecklist(pick: GgufPick, ask: SetupAskFn, seam: GgufSetupIo = {}): AsyncGenerator<ChecklistEvent> {
  const io = resolveSetupIo(seam)
  const signal = io.signal ?? new AbortController().signal
  let started: Awaited<ReturnType<typeof startGgufServer>> | undefined
  let kept = false
  const line = (at: SetupLine, state: SetupLineState, words: string): ChecklistEvent => ({ type: 'line', line: at, state, words })
  const choose = (at: SetupLine, words: string, choices: SetupChoice[]): Promise<SetupAnswer> => {
    signal.throwIfAborted()
    return ask({ line: at, words, choices })
  }
  const stopped = (words = ''): ChecklistEvent => ({ type: 'done', reason: 'stopped', words })
  let current: SetupLine = 'model'
  try {
    if (pick.kind === 'server') {
      yield line('model', 'done', `${pick.wireId} · served by ${pick.label}`)
      yield line('engine', 'done', `${pick.label} at ${pick.root}`)
      yield line('window', 'done', pick.window !== undefined ? `${tokensWords(pick.window)} window, set at the server` : 'the window the server set')
      const mine = ggufServiceOf(pick.root) !== undefined
      if (mine) {
        const answer = await choose('start', 'serving', [{ value: SETUP_KEEP_VALUE, words: 'keep it serving · ↵ proves it' }, { value: SETUP_STOP_VALUE, words: 'stop it' }])
        if (answer === SETUP_STOP) { yield stopped(); return }
        if (answer.value === SETUP_STOP_VALUE) {
          current = 'start'
          yield line('start', 'running', 'stopping')
          await stopGgufServer(pick.root)
          yield line('start', 'done', `stopped · nothing serves at ${pick.root}`)
          yield { type: 'done', reason: 'finished', words: `stopped the server at ${pick.root}` }
          return
        }
      }
      yield line('start', 'done', `serving at ${pick.root}`)
      current = 'prove'
      yield line('prove', 'running', waiting.prove)
      const ready = await pickAndProve(pick.wireId, { ...seam, signal, root: pick.root, server: pick.server })
      signal.throwIfAborted()
      yield* proved(ready)
      return
    }
    for (const at of SETUP_LINES) yield line(at, 'waiting', waiting[at])
    const folder = bankFolder() ?? join(io.home, 'mercury-model-bank')
    const machine = seam.machine ?? (await readGgufMachine(io.platform, io.totalMemoryBytes))
    let recipe: HostRecipe = pick.kind === 'bank' ? pick.recipe : pick.kind === 'found' ? pick.found.recipe : pick.model.recipe
    if (pick.kind === 'hub' && pick.projectors.length > 1) {
      const choices = pick.projectors.map(file => ({ value: file.path, words: `${file.path} · ${bytesWords(file.size)}` }))
      const answer = await choose('model', 'choose the vision projector', choices)
      if (answer === SETUP_STOP) { yield stopped(); return }
      const file = pick.projectors.find(row => row.path === answer.value)
      if (file === undefined) throw new Error('Choose a vision projector from the list.')
      recipe = withProjector(recipe, file)
    }
    if (pick.kind === 'hub' && pick.model.error !== undefined) {
      yield line('model', 'failed', pick.model.error)
      yield { type: 'done', reason: 'ended', words: pick.model.error }
      return
    }
    const headers = pick.kind === 'hub' ? (pick.model.headers ?? []) : await localGgufHeaders(pick.kind === 'found' ? pick.found.directory : bankModelPath(folder, recipe), recipe.weightFile!, signal)
    if (headers.length === 0) throw new Error('The GGUF header could not be read.')
    let engines = await llamaEngineCandidates(seam)
    let choice = llamaEngineFor(engines, headers)
    const tooLargeOn = (serving: LlamaEngine | undefined): ChecklistEvent[] => {
      const limit = llamaSizeLimit(machine, serving, headers)
      const words = limit !== undefined ? ggufTooLargeWords(recipe, limit) : undefined
      return words === undefined ? [] : [line('model', 'failed', words), { type: 'done', reason: 'ended', words: `${ggufRowName(recipe)} does not fit this machine: ${words}. Choose a smaller file, or free memory.` }]
    }
    let tooLarge = tooLargeOn(choice.known?.engine)
    if (tooLarge.length > 0) {
      yield* tooLarge
      return
    }
    current = 'engine'
    yield line('engine', 'running', waiting.engine)
    let said = ''
    let keptAs = ''
    let engine = choice.known?.engine
    let verdict = choice.known?.verdict.words
    while (engine === undefined) {
      const { asset, short } = seam.release ?? (await pickLlamaRelease({ platform: io.platform }))
      const judged = [...choice.refused, ...choice.unchecked].map(row => `${row.verdict.words} (${row.engine.path})`)
      const words = [said, ...judged].filter(Boolean).join(' · ') || 'no llama.cpp on this machine'
      const pinLoads = llamaPinLoads(headers)
      const look: SetupChoice = { value: SETUP_LOOK_VALUE, words: asset === undefined && pinLoads ? ownEngineWords(short) : 'look again' }
      const fetch: SetupChoice[] = asset !== undefined && pinLoads ? [{ value: SETUP_FETCH_VALUE, ...(await llamaFetchChoice(asset, seam)) }] : []
      const choices: SetupChoice[] = [
        ...(asset === undefined ? [look] : fetch),
        ...choice.unchecked.map(row => ({ value: SETUP_USE_VALUE + row.engine.path, words: `use ${llamaEngineWords(row.engine)} though Mercury cannot check it` })),
        { value: SETUP_NAME_VALUE, words: 'use a llama-server I name', input: '/path/to/llama-server' },
        ...(asset !== undefined ? [look] : []),
      ]
      const answer = await choose('engine', words, choices)
      if (answer === SETUP_STOP) { yield stopped(); return }
      const unchecked = choice.unchecked.find(row => SETUP_USE_VALUE + row.engine.path === answer.value)
      if (unchecked !== undefined) {
        engine = unchecked.engine
        verdict = unchecked.verdict.words
        break
      }
      try {
        if (answer.value === SETUP_FETCH_VALUE && asset !== undefined) {
          yield line('engine', 'running', llamaFetchWords(asset, io))
          const fetched = yield* streamed<ChecklistEvent, LlamaFetched>(emit => fetchLlamaEngine(asset, { ...seam, signal, onLine: words => emit(line('engine', 'running', words)) }))
          engines = [fetched.engine, ...engines.filter(row => row.path !== fetched.engine.path)]
          keptAs = fetched.kept ?? ''
        } else if (answer.value === SETUP_NAME_VALUE) {
          const named = await nameLlamaServer(answer.text ?? '', seam)
          engines = [named, ...engines.filter(row => row.path !== named.path)]
        } else engines = await llamaEngineCandidates(seam)
        said = ''
      } catch (error) {
        signal.throwIfAborted()
        said = error instanceof Error ? error.message : String(error)
      }
      choice = llamaEngineFor(engines, headers)
      engine = choice.known?.engine
      verdict = choice.known?.verdict.words
    }
    const engineWords = choice.known?.engine === engine ? `${llamaEngineWords(engine)} · new enough for this model` : `${llamaEngineWords(engine)} · ${verdict}`
    yield line('engine', 'done', keptAs === '' ? engineWords : `${engineWords} · the one that was there is kept as ${keptAs}`)
    tooLarge = tooLargeOn(engine)
    if (tooLarge.length > 0) {
      yield* tooLarge
      return
    }
    const device = llamaDevice(machine, engine)
    const port = seam.port ?? 8080
    const sleeps = engine.flags.has(LLAMA_SLEEP_FLAG)
    yield line('start', 'waiting', `serves on 127.0.0.1:${port}${sleeps ? ', ' + idleWords : ''}`)
    const serverSeam: GgufServerIo = { ...seam, signal, engine }
    current = 'model'
    if (pick.kind === 'hub' && !bankState(recipe, folder).banked && ggufOnDisk(recipe, folder) === undefined) {
      const stub = await stubGgufModel({ ...pick.model, recipe }, pick.repo, pick.revision, ggufHubOptions(seam.hubBase, signal), serverSeam)
      const sized = stub === undefined ? pick.model : await sizeGgufModel(stub.model, folder, engine, device.limitBytes, serverSeam).finally(stub.clear)
      signal.throwIfAborted()
      if (ggufChoices(sized).length === 0) {
        yield line('model', 'failed', sized.words)
        yield { type: 'done', reason: 'ended', words: `${ggufRowName(recipe)} does not fit this machine: ${sized.words}. Choose a smaller file, or free memory.` }
        return
      }
    }
    let model: GgufModel
    if (pick.kind === 'found') {
      model = await folderGgufModel(recipe, pick.found.directory, { machineBytes: io.totalMemoryBytes, platform: io.platform }, signal)
      yield line('model', 'done', `${bytesWords(recipe.weightsGb * 1e9)} on this drive · ${GGUF_FOUND_WORDS}`)
    } else {
      const size = bytesWords(recipe.weightsGb * 1e9)
      let words = `${size} on this drive, checked`
      if (pick.kind === 'hub' && !bankState(recipe, folder).banked) {
        const onDisk = ggufOnDisk(recipe, folder)
        if (onDisk !== undefined) {
          yield line('model', 'running', `found on this drive in ${shortFolder(onDisk)} · checking it against Hugging Face's sha256`)
          yield* streamed<ChecklistEvent, unknown>(emit => adoptGgufOnDisk(recipe, folder, onDisk, signal, said => emit(line('model', 'running', said))))
          words = `${size} on this drive, checked against Hugging Face's sha256 · not downloaded again`
        } else {
          const free = bankFree(folder)
          if (free !== undefined && free < recipe.weightsGb * 1e9) throw new Error(`${bytesWords(free)} free in ${shortFolder(folder)} · ${size} needed. Free space there, or choose another folder for the Bank on the list.`)
          const asked = `${size} to pull${recipe.mmproj ? ' · model and vision projector' : ''} · into ${shortFolder(folder)}`
          const answer = await choose('model', asked, [{ value: SETUP_PULL_VALUE, words: `↵ pulls it into ${shortFolder(folder)}` }])
          if (answer === SETUP_STOP) { yield stopped(); return }
          yield line('model', 'running', `pulling ${size} into ${shortFolder(folder)}`)
          const tokenRead = huggingFaceTokenRead()
          try {
            yield* streamed<ChecklistEvent, unknown>(emit => pullIntoBank(recipe, folder, { signal, ...(tokenRead.state === 'ok' ? { token: tokenRead.token } : {}), ...(seam.bankRunner !== undefined ? { runner: seam.bankRunner } : {}), hashProgress: said => emit(line('model', 'running', said)), progress: said => emit(line('model', 'running', said)) }))
          } catch (error) {
            if (tokenRead.state === 'unread' && !signal.aborted) throw new Error((error instanceof Error ? error.message : String(error)) + ' · ' + huggingFaceTokenUnreadNote(tokenRead.error))
            throw error
          }
          words = `${size} pulled into ${shortFolder(folder)}, checked`
        }
      } else {
        yield line('model', 'running', "checking the files against the Bank's SHA256SUMS")
        yield* streamed<ChecklistEvent, unknown>(emit => verifyBank(recipe, folder, signal, said => emit(line('model', 'running', said))))
      }
      model = await bankGgufModel(recipe, folder, io.totalMemoryBytes, io.platform, signal)
      yield line('model', 'done', words)
    }
    current = 'window'
    model = await sizeGgufModel(model, folder, engine, device.limitBytes, serverSeam)
    signal.throwIfAborted()
    const choices = ggufChoices(model)
    if (choices.length === 0) {
      yield line('window', 'failed', model.error ?? model.words)
      yield { type: 'done', reason: 'ended', words: `${ggufRowName(recipe)} does not fit this machine: ${model.words}. Choose a smaller file, or free memory.` }
      return
    }
    const noteOf = (choice: GgufChoice): string => {
      const plan = ggufPlanOf(model, choice)!
      return `It takes about ${gibWords(plan.takesBytes)} of the ${gibWords(device.limitBytes)} for models while it works${sleeps && !(ggufLargestFirst(model) && choice.kind === 'today') ? ', and gives the memory back when it sleeps' : ''}.${choice.kind === 'derived' ? ggufRoomWords(choice.option) : ''}`
    }
    let picked = choices[0]!
    if (choices.length > 1) {
      const rows = choices.map(row => ({ value: choiceValue(row), ...windowChoiceWords(model, row), note: noteOf(row) }))
      const words = `${rows[0]!.words} · ${SETUP_ASK_KEEPS}`
      const answer = await choose('window', words, rows)
      if (answer === SETUP_STOP) { yield stopped(); return }
      picked = choices.find(row => choiceValue(row) === answer.value) ?? picked
    }
    const plan = ggufPlanOf(model, picked)!
    const idles = sleeps && !(ggufLargestFirst(model) && picked.kind === 'today')
    yield line('window', 'done', windowChoiceWords(model, picked).words)
    yield { type: 'note', words: noteOf(picked) }
    current = 'start'
    const spec = await ggufServerPlan(model, folder, serverSeam, picked)
    const free = engine.card === undefined ? await availableGgufMemory(seam).catch(passedOverAs(undefined)) : undefined
    yield line('start', 'running', free !== undefined && free < plan.needBytes ? roomWords(plan.needBytes, free) : `starting on 127.0.0.1:${port}${idles ? ', ' + idleWords : ''}`)
    let restarts = 0
    let gpuMemory = false
    for (;;) {
      started = await startGgufServer(model, spec, serverSeam, picked)
      if (!(await ggufComputeFault(started.root, ggufModelName(recipe), seam))) break
      gpuMemory = await ggufGpuMemorySaid(started.root)
      await started.stop()
      started = undefined
      if (restarts === GGUF_RECOVERY_PAUSES_MS.length) {
        throw new Error(ggufGaveUpWords(windowChoiceWords(model, picked).words, plan.needBytes, restarts + 1, nextChoiceWords(model, picked)))
      }
      const pause = GGUF_RECOVERY_PAUSES_MS[restarts]!
      restarts++
      yield line('start', 'running', ggufRestartWords(restarts, GGUF_RECOVERY_PAUSES_MS.length, pause, gpuMemory))
      await io.sleep(pause)
      signal.throwIfAborted()
    }
    yield line('start', 'done', `on ${started.root.replace(/^http:\/\//, '')}${idles ? ' · ' + idleWords : ''}${restarts > 0 ? ' · ' + ggufRestartedWords(restarts, gpuMemory) : ''}`)
    current = 'prove'
    yield line('prove', 'running', waiting.prove)
    const ready = await pickAndProve(ggufModelName(recipe), { ...seam, signal, pickAfterReply: true, env: { ...io.env, ...flagPair('MERCURY_LOCAL_PROBE_TARGETS', 'llamacpp=' + started.root) }, root: started.root, server: 'llamacpp' })
    signal.throwIfAborted()
    if (ready.ok) kept = true
    yield* proved(ready, plan.window)
  } catch (error) {
    if (signal.aborted) yield stopped()
    else {
      const words = error instanceof Error ? error.message : String(error)
      yield line(current, 'failed', words)
      yield { type: 'done', reason: 'ended', words }
    }
  } finally {
    if (started && !kept) await started.stop()
  }
}

function* proved(ready: ProveResult, window?: number): Generator<ChecklistEvent> {
  if (!ready.ok || ['refused', 'unavailable'].includes(ready.settled)) {
    const words = ready.ok ? (ready.settledDetail ?? ready.words) : ready.words
    yield { type: 'line', line: 'prove', state: 'failed', words }
    yield { type: 'done', reason: 'ended', words }
    return
  }
  yield { type: 'line', line: 'prove', state: 'done', words: ready.words }
  yield { type: 'done', reason: 'finished', words: `ready · ${ready.model}${window !== undefined ? ` · ${tokensWords(window)} window` : ''}`, ready }
}
