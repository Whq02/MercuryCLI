import { join } from 'node:path'
import { flagPair } from '../../platform/substrate/flagRegistry.js'
import { bankedHostRecipes, bankFolder, bankFree, bankModelPath, bankState, bytesWords, rememberBankFolder, verifyBank } from '../hosting/bank.js'
import { pullIntoBank } from '../hosting/bankPull.js'
import { huggingFaceHubBase, huggingFaceTokenRead, huggingFaceTokenUnreadNote } from '../hosting/hfRecipes.js'
import type { HostRunner } from '../hosting/ssh.js'
import { shQuote } from '../hosting/boxExecution.js'
import { bankGgufModel, ggufModelName, ggufModelRow, listGgufModels, withProjector, type GgufModel } from './ggufModels.js'
import { ggufServerPlan, startGgufServer, type GgufServerIo } from './ggufServer.js'
import { resolveSetupIo } from './setupIo.js'
import { pickAndProve } from './setupProve.js'
import { pickOf, runSetupRoad, streamed } from './setupRoad.js'
import type { SetupConsentFn, SetupEvent, SetupStepLabel, SetupStepPlan, SetupSummary } from './setupTypes.js'
import { closeSettingsPopup } from '../../screen/cockpit/settingsPopup.js'
import { requestCommandDispatch } from '../../screen/cockpit/helmFocus.js'
import { COPYEDIT_ROWS } from '../../tools/copyedit/engines/table.js'

const TENSORFOLD_SOURCE = 'TensorFold'

function tensorFoldSourceRow(platform: NodeJS.Platform): { tag: string; on: 'server'; words: string }[] {
  if (platform !== 'darwin' && platform !== 'linux') return []
  return [{ tag: TENSORFOLD_SOURCE, on: 'server', words: `serve an MLX model on ${platform === 'darwin' ? 'this Mac' : "this machine's NVIDIA GPU"} · /tensorfold` }]
}

export interface GgufSetupIo extends GgufServerIo { repo?: string; hubBase?: string; bankRunner?: HostRunner }
const choiceKeys = '↑↓ choose · ↵ pick · esc keeps your model'
export async function* runLocalSetupRoad(consent: SetupConsentFn, seam: GgufSetupIo = {}): AsyncGenerator<SetupEvent> {
  const io = resolveSetupIo(seam)
  const signal = io.signal ?? new AbortController().signal
  const ran: SetupStepLabel[] = []
  const skipped: SetupStepLabel[] = []
  let current: SetupStepLabel = '1'
  let started: Awaited<ReturnType<typeof startGgufServer>> | undefined
  let keptServer = false
  const plan = (label: SetupStepLabel, title: string, found = '', willRun = ''): SetupStepPlan => ({ step: Number(label[0]) as SetupStepPlan['step'], label, kind: 'choose', title, found, willRun, needsSudo: false, keys: '↵ run · esc stop', skippable: false })
  const ask = async (row: SetupStepPlan): Promise<Awaited<ReturnType<SetupConsentFn>>> => { current = row.label; signal.throwIfAborted(); return consent(row) }
  const done = (reason: SetupSummary['reason'], words: string, ready?: SetupSummary['ready']): SetupEvent => ({ type: 'done', summary: { ran, skipped, failed: reason === 'ended' && !ran.includes(current) ? [current] : [], notDone: [], reason, words, ...(ready ? { ready, model: ready.model } : { kept: io.currentModel() ?? undefined }) } })
  const result = (label: SetupStepLabel, words: string): SetupEvent => { ran.push(label); return { type: 'result', result: { step: Number(label[0]) as SetupStepPlan['step'], label, kind: 'choose', outcome: 'ran', lastLine: words } } }
  try {
    let source = 'Hugging Face'
    if (!seam.repo) {
      const row = { ...plan('1', 'Local models', 'Choose where to get the model'), keys: '↑↓ choose · ↵ pick · s skip · esc keeps your model', skippable: true, rows: [{ tag: 'Hugging Face', on: 'pull' as const, words: 'pull a GGUF by repository id' }, { tag: 'Bank', on: 'server' as const, words: 'use downloaded GGUF weights' }, { tag: 'Ollama / running server', on: 'server' as const, words: 'choose a server model or install Ollama' }, ...tensorFoldSourceRow(io.platform)] }
      yield { type: 'step', plan: row }
      const answer = await ask(row)
      if (answer === 'skip') {
        skipped.push('1')
        yield { type: 'result', result: { step: 1, label: '1', kind: 'choose', outcome: 'skipped', lastLine: '' } }
      } else {
        const picked = pickOf(answer)
        if (!picked) { yield done('stopped', ''); return }
        if (!row.rows.some(row => row.tag === picked)) throw new Error('Choose a model source from the list.')
        source = picked
        yield result('1', source)
        if (source === 'Ollama / running server') { yield* runSetupRoad(consent, seam); return }
        if (source === TENSORFOLD_SOURCE) {
          closeSettingsPopup()
          requestCommandDispatch('/tensorfold')
          yield done('stopped', '')
          return
        }
      }
    }
    let folder = bankFolder() ?? join(io.home, 'mercury-model-bank')
    let model: GgufModel
    if (source === 'Bank') {
      const recipes = bankedHostRecipes(folder).filter(row => row.engine === 'llamacpp' && row.weightFile && !COPYEDIT_ROWS.some(engine => engine.repo === row.model) && bankState(row, folder).banked)
      if (!recipes.length) throw new Error('No GGUF models in the Bank. Choose Hugging Face to pull one.')
      const models: GgufModel[] = []
      for (const recipe of recipes) models.push(await bankGgufModel(recipe, folder, io.totalMemoryBytes, io.platform, signal))
      const row = { ...plan('4', 'Bank', folder), keys: choiceKeys, rows: models.map(model => ({ tag: model.recipe.model + '/' + model.recipe.weightFile, on: 'server' as const, words: model.words })) }
      yield { type: 'step', plan: row }
      const picked = pickOf(await ask(row))
      if (!picked) { yield done('stopped', ''); return }
      const selected = models.find(model => model.recipe.model + '/' + model.recipe.weightFile === picked)
      if (!selected) throw new Error('Choose a model from the Bank list.')
      model = selected
      yield result('4', model.recipe.label)
    } else {
      let repo = seam.repo
      if (!repo) {
        const row = { ...plan('2', 'Hugging Face', 'Repository id'), input: 'author/model-GGUF', keys: 'type repository id · ↵ list files · esc keeps your model' }
        yield { type: 'step', plan: row }
        repo = pickOf(await ask(row))
        if (!repo) { yield done('stopped', ''); return }
        yield result('2', repo)
      }
      const tokenRead = huggingFaceTokenRead()
      let listing: Awaited<ReturnType<typeof listGgufModels>>
      try {
        listing = await listGgufModels(repo, { base: seam.hubBase ?? huggingFaceHubBase(), token: tokenRead.state === 'ok' ? tokenRead.token : undefined, signal, machineBytes: io.totalMemoryBytes, platform: io.platform })
      } catch (error) {
        if (tokenRead.state === 'unread' && !signal.aborted) {
          throw new Error((error instanceof Error ? error.message : String(error)) + ' · ' + huggingFaceTokenUnreadNote(tokenRead.error))
        }
        throw error
      }
      const row = { ...plan('4', 'GGUF files', repo), keys: choiceKeys, rows: listing.models.map(model => ({ tag: model.recipe.weightFile!, on: 'pull' as const, words: model.words })) }
      yield { type: 'step', plan: row }
      const picked = pickOf(await ask(row))
      if (!picked) { yield done('stopped', ''); return }
      const selected = listing.models.find(model => model.recipe.weightFile === picked)
      if (!selected) throw new Error('Choose a GGUF file from the list.')
      model = selected
      yield result('4', model.recipe.weightFile!)
      if (listing.projectors.length > 1) {
        const row = { ...plan('4', 'Vision projector', repo), keys: choiceKeys, rows: listing.projectors.map(file => ({ tag: file.path, on: 'pull' as const, words: bytesWords(file.size) })) }
        yield { type: 'step', plan: row }
        const picked = pickOf(await ask(row))
        if (!picked) { yield done('stopped', ''); return }
        const file = listing.projectors.find(file => file.path === picked)
        if (!file) throw new Error('Choose a vision projector from the list.')
        model = ggufModelRow(withProjector(model.recipe, file), model.header, io.totalMemoryBytes, io.platform)
        yield result('4', file.path)
      }
    }
    if (model.error || !model.fit?.fits) throw new Error(model.error ?? 'This file does not fit in memory.')
    const spec = await ggufServerPlan(model, folder, seam)
    const banked = bankState(model.recipe, folder).banked
    if (!banked) {
      const free = bankFree(folder)
      if (free !== undefined && free < model.recipe.weightsGb * 1e9) throw new Error(bytesWords(free) + ' free in the Bank · ' + bytesWords(model.recipe.weightsGb * 1e9) + ' needed.')
      const row = plan('4b', 'Pull into the Bank', bytesWords(model.recipe.weightsGb * 1e9) + ' · ' + (model.recipe.mmproj ? 'model + vision projector · ' : '') + folder, 'download ' + model.recipe.model + ' → ' + bankModelPath(folder, model.recipe))
      yield { type: 'step', plan: row }
      if (await ask(row) !== 'run') { yield done('stopped', ''); return }
      signal.throwIfAborted()
      folder = rememberBankFolder(folder)
      const pullTokenRead = huggingFaceTokenRead()
      try {
        yield* streamed<SetupEvent, unknown>(emit => pullIntoBank(model.recipe, folder, { signal, token: pullTokenRead.state === 'ok' ? pullTokenRead.token : undefined, runner: seam.bankRunner, hashProgress: () => {}, progress: line => emit({ type: 'progress', step: 4, label: '4b', line }) }))
      } catch (error) {
        if (pullTokenRead.state === 'unread' && !signal.aborted) {
          throw new Error((error instanceof Error ? error.message : String(error)) + ' · ' + huggingFaceTokenUnreadNote(pullTokenRead.error))
        }
        throw error
      }
      yield result('4b', bytesWords(model.recipe.weightsGb * 1e9) + ' · ' + folder)
    }
    const row = plan('5', 'Start llama-server', model.fit.words, [spec.command, ...spec.args].map(shQuote).join(' '))
    yield { type: 'step', plan: row }
    if (await ask(row) !== 'run') { yield done('stopped', ''); return }
    await verifyBank(model.recipe, folder, signal)
    model = await bankGgufModel(model.recipe, folder, io.totalMemoryBytes, io.platform, signal)
    if (!model.fit?.fits) throw new Error(model.error ?? 'This file does not fit in memory.')
    started = await startGgufServer(model, spec, seam)
    yield result('5', 'local/' + ggufModelName(model.recipe) + ' · ' + started.root)
    const use = plan('6', 'Use this model', 'local/' + ggufModelName(model.recipe), 'reply with the single word ready')
    yield { type: 'step', plan: use }
    if (await ask(use) !== 'run') { yield done('stopped', ''); return }
    const ready = await pickAndProve(ggufModelName(model.recipe), { ...seam, signal, pickAfterReply: true, env: { ...io.env, ...flagPair('MERCURY_LOCAL_PROBE_TARGETS', 'llamacpp=' + started.root) }, root: started.root, server: 'llamacpp' })
    if (!ready.ok || ['refused', 'unavailable'].includes(ready.settled)) throw new Error(ready.fault ?? ready.settledDetail ?? ready.words)
    io.writeWindow(ready.wireId, model.fit.window)
    keptServer = true
    yield result('6', ready.firstLine)
    yield done('finished', ready.words, { ...ready, window: model.fit.window })
  } catch (error) {
    if (signal.aborted) yield done('stopped', '')
    else yield done('ended', error instanceof Error ? error.message : String(error))
  } finally { if (started && !keptServer) await started.stop() }
}
