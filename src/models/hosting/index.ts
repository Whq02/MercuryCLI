import { createHash, randomUUID } from 'node:crypto'
import { createBoxRoad } from './boxRoad.js'
import { pollUntil } from '../../platform/async/deadline.js'
import { hostHuggingfaceScopeWords, hostPaidPodWords, LLM_HOST_WORDS as words } from '../../commands/llmhost/words.js'
import { runLlmHost, type LlmHostRoad, type LlmHostResult } from '../llm-host/index.js'
import { HOST_VENDORS, vendorClient, vendorKey, vendorLabel, saveVendorKey, vendorResourceWord, vendorStorage, vendorKeyNotice, runpodOnly, type HostVendorId } from './vendors/client.js'
import type { HostSpend, HostVendor } from './vendors/vendor.js'
import { askVendorKey, checkVendorKey, manageVendorKey, setupVendorTool } from './vendorKeys.js'
import { formatHostOfferLabel, hostRecipeVerificationWord, type HostRecipe } from './recipes.js'
import { currentHostRecipes } from './recipesFile.js'
import { choosePrivateRecipesFile, privateRecipesRow, PRIVATE_RECIPES_ROW } from './privateRecipes.js'
import { compatModelEndpoint } from '../roads/openaicompat/compatAccounts.js'
import { createHostResource, getHostResource, listHostResources, terminateHostResource, hostClusterRecord, hostCreateRefusal, hostResourceKind, hostResourceLabel, hostShape } from './cluster.js'
import { heavyWeights, hostPriceLines, hostShortStorageWords, hostSpendSoFar } from './costs.js'
import { cents, type RunpodClient, type HostOffer, type HostPod, stockRank } from './runpod.js'
import { closeHostTunnel, ensureHostKey, fitsSsh, hostRunner, inspectSsh, localKeyPath, openHostTunnel, sshAliases, startHostEngine, waitHostEngine, type HostRunner, type SshTarget } from './ssh.js'
import { hostRecords, readHostRecord, removeHostRecord, subscribeHostRecord, subscribeHostRecords, writeHostRecord, type HostRecord } from './store.js'
import { activeHostWatches as activeWatches, hostJobRunning, hostLogTail, queueHostSetup, queueHostWatch, requireHostJobOwner, stopHostSetup, watchModel } from './jobs.js'
import { hostJobReadOnly, hostScreenRead, HostTerminationUnconfirmed } from './retry.js'
import { HostVendorNetworkError } from './vendors/http.js'
import { getFocusedSessionConnector } from '../../engine/connector/focusedConnector.js'
import { getSessionId } from '../../boot/process-state/processState.js'
import { BANK_DOOR, bankAction, bankDoor, ensureBankFolder, keptDiskForPod, terminateVolumeChoice, volumeDeleteDoor, volumeFitsOffer } from './fastLoad.js'
import { deleteKeptVolume, matchesVolume, readKeptVolume, rentalVolume, reconcileVolumes, runpodKeptVolumes, vastVolumeBilling, volumeLabel, volumePrice, type KeptVolume } from './volumes.js'
import { VastClient, createVastRental } from './vendors/vast.js'
import { ModalClient } from './vendors/modal.js'
import { deleteVastKeptVolume, reconcileVastVolumes, vastKeptVolumes, vastRentalVolume, vastVolumeDeleteDoor, vastVolumeLabel } from './vastVolumes.js'
import { MODAL_VOLUME_ROW, listModalVolumes, modalVolumeDeleteDoor } from './modalVolumes.js'
import { hostMachineOf } from './reliability.js'
import { WEIGHTS_SOURCE_ROW, chooseWeightsSource, weightsSourceDefault, weightsSourceWords, type WeightsSource, type WeightsSourceContext } from './weightsSource.js'
import { huggingfaceStoredTokens, resolveHuggingfaceApiKey } from '../roads/huggingface/huggingfaceAccounts.js'
import { isTensorFoldPodBox } from './tensorfoldPod.js'
import { passedOver, passedOverAs } from '../../platform/errors/passedOver.js'
import { errorMessage } from '../../platform/errors/errors.js'

type VendorReadState = { credential: string; tail: Promise<void>; failure?: { summary: string; detail: string; parked: boolean; permission: boolean; operation: string; status: number } }
const vendorReadSessions = new Map<string, Map<string, VendorReadState>>()
const decoratedQuestions = new WeakSet<object>()
type HostOptions = { apiBaseUrl?: string; vendorApiBaseUrls?: Partial<Record<HostVendorId, string>>; runner?: HostRunner; pauseMs?: number; readyTimeoutMs?: number; screenReadMs?: number; startJob?: (record: HostRecord) => void; sessionId?: string; rental?: { client: HostVendor; offer: HostOffer } }
type VendorPod = HostPod & { vendor: HostVendorId; stateWords?: { readonly words: string }; spent?: HostSpend }
const paidValue = (pod: VendorPod): string => pod.vendor === 'runpod' ? pod.id : pod.vendor + ':' + pod.id
const paidWords = (pod: VendorPod): string => pod.vendor === 'huggingface' ? vendorResourceWord(pod.vendor) + ' ' + pod.id + ' · ' + pod.name + ' · ' + (pod.status === 'PROVISIONING' ? 'starting · ' + Math.max(0, Math.floor((Date.now() - Date.parse(pod.createdAt)) / 60_000)) + ' min' : pod.status) + ' · ' + price(pod.cost) : pod.family ? 'Runpod cluster ' + pod.id + ' · ' + hostResourceLabel(pod) + ' · ' + pod.status + ' · ' + price(pod.cost) : hostPaidPodWords(pod, readHostRecord(pod.id))
const price = (amount: number): string => '$' + amount.toFixed(2) + '/hr'
const shape = hostShape
const modelTitle = (recipe: HostRecipe): string => recipe.label.split(' · ')[0]!
const verifiedRank = (recipe: HostRecipe): number => ['measured', 'documented', 'community', 'unverified'].indexOf(hostRecipeVerificationWord(recipe))
const keepWords = (pod: HostPod, vendor: HostVendorId, api?: HostVendor): string => pod.id + ' · ' + (vendor === 'huggingface' ? vendorResourceWord(vendor) + ' · ' + (pod.status === 'EXITED' ? 'Paused · no compute bills' : pod.status === 'RUNNING' ? 'running · ' + price(pod.cost) + ' until Pause or Terminate' : pod.status + ' · may still bill') + ' · /llmhost → Machines I’m paying for' : api?.controlWords && api.stateWords ? api.stateWords(pod).words + ' · /llmhost → Machines I’m paying for' : pod.family ? 'cluster still billable · /llmhost → Machines I’m paying for → Terminate' : pod.status === 'EXITED' ? words.stoppedDisk : pod.status !== 'RUNNING' ? pod.status + ' · may still bill · /llmhost → Machines I’m paying for → Terminate' : 'machine still running · /llmhost → Machines I’m paying for → ' + (vendor === 'lambda' ? 'Terminate (Lambda has no Stop)' : 'Stop or Terminate'))

async function forgetEndedPods(live: readonly HostPod[]): Promise<string[]> {
  const { configuredCompatEndpoints } = await import('../roads/openaicompat/compatAccounts.js')
  const { removeLlmHostProvider, tensorFoldUnregisterFailedNote } = await import('../llm-host/index.js')
  const lines: string[] = []
  const listed = (id: string): boolean => live.some(row => row.id === id || row.nodes?.some(node => node.id === id))
  const removed = async (name: string): Promise<void> => {
    const outcome = await removeLlmHostProvider(name)
    const note = outcome.tensorFoldUnregisterError ? ' · ' + tensorFoldUnregisterFailedNote(outcome.tensorFoldUnregisterError) : ''
    lines.push(name + ' is no longer in the account — its model entry was removed' + note)
  }
  for (const record of hostRecords()) {
    if (record.jobKind === 'watch' || record.jobKind === 'bank' || record.creating) continue
    if (listed(record.id)) continue
    if (record.jobState === 'queued' || record.jobState === 'starting' || hostJobRunning(record)) continue
    if (record.provider) await removed(record.provider)
    closeHostTunnel(record.id)
    removeHostRecord(record.id)
    if (!record.provider) lines.push(record.name + ' · ' + record.id + ' is no longer in the account')
  }
  for (const endpoint of configuredCompatEndpoints()) {
    if (endpoint.hostPodId && !listed(endpoint.hostPodId) && !readHostRecord(endpoint.hostPodId)) await removed(endpoint.name)
  }
  return lines
}

export function createHostRoad(options: HostOptions = {}): LlmHostRoad {
  return async (ask, emit, lifetimeSignal) => {
    const signal = lifetimeSignal
    const sessionId = options.sessionId ?? (getFocusedSessionConnector().sessionId() || getSessionId())
    const runner = options.runner ?? hostRunner
    const pauseMs = options.pauseMs ?? 5000
    const timeoutMs = options.readyTimeoutMs ?? 90 * 60_000
    const run = hostRoadRun(options)
    const ports = { options, ask, emit, lifetimeSignal, signal, sessionId, runner, pauseMs }
    const reads = hostRoadReads(run, ports, id => connect(id))
    const { baseFor, failedRead, readVendor, clients, clientFor, vastClient, modalClient, bankOptionsFor, vastVolumeRows, modalVolumeRows } = reads
    const controls = hostRoadControls(run, ports, reads)
    const { stopped, question, connect, paidPods, paidCount, paidSummary, mark, finish } = controls
    const { cancelWatch, watchRoad } = hostRoadWatches(run, ports, reads, controls)
    try {
      const { runModelDoor, rentDoorVendor, isHostDoorReentry, initialDoorModel, modelTitle, sameModelTitle } = await import('./door.js')
      const { tuneBudget } = await import('./tune.js')
      const { listBoxes } = await import('./boxes.js')
      const { BOX_RECIPES } = await import('./boxRecipes.js')
      if (!isHostDoorReentry(ask)) return await runModelDoor(question, emit, signal, {
        initialModel: initialDoorModel(ask),
        ...(options.screenReadMs === undefined ? {} : { readMs: options.screenReadMs }),
        stock: async (id, readSignal) => {
          const client = clientFor(id)
          const offers = await readVendor(id, async () => { await client.checkKey?.(readSignal); return client.offers(readSignal) }, 'stock')
          return { offers, shapes: client.shapes() }
        },
        machines: async (id, readSignal) => {
          let complete = true
          const client = clientFor(id)
          const [pods, volumes] = await Promise.all([readVendor(id, () => listHostResources(client, readSignal, detail => { complete = false; failedRead(id, detail) })), client.keptVolumes?.(readSignal).catch(passedOverAs(undefined))])
          const spent = await Promise.all(pods.map(pod => client.spend?.(pod.id, readSignal).catch(passedOverAs(undefined))))
          return { pods: pods.map((pod, at) => ({ ...pod, stateWords: client.stateWords?.(pod), spent: spent[at] })), complete, volumes }
        },
        forgetEnded: async pods => hostRecords().every(row => vendorKey(row.vendor ?? 'runpod')) ? forgetEndedPods(pods) : [],
        get vendors() { return HOST_VENDORS.filter(id => id !== 'runpod' && vendorKey(id)).map(id => { const client = clientFor(id); return new Proxy(client, { get(target, property) { if (property === 'offers') return (abort: AbortSignal) => readVendor(id, () => target.offers(abort), 'stock'); const value = Reflect.get(target, property); return typeof value === 'function' ? value.bind(target) : value } }) }) },
        connectVendor: connect,
        manageKey: id => manageVendorKey(id, question, emit, signal, { apiBaseUrl: baseFor(id), changed: () => { clients.delete(id); if (id === run.vendor) { run.key = vendorKey(id); run.api = undefined } } }),
        confirmRental: question,
        rentVendor: (client, offer, rentAsk, rentEmit, rentSignal) => rentDoorVendor(createHostRoad({ ...options, rental: { client: clientFor(client.vendor as HostVendorId), offer } }), client, offer, rentAsk, rentEmit, rentSignal),
        records: hostRecords,
        road: createHostRoad(options),
        boxes: () => listBoxes().filter(box => !isTensorFoldPodBox(box)).map(box => ({ ...box, models: currentHostRecipes().filter(recipe => BOX_RECIPES.some(row => sameModelTitle(row.label.split(' · ')[0]!, modelTitle(recipe)))).map(modelTitle) })),
        startBox: (box, boxRecipe, boxAsk, boxEmit, boxSignal) => {
          const preset: Record<string, string | undefined> = { boxes: box.name, 'box-controls': 'model', 'box-recipes': boxRecipe }
          return createBoxRoad(runner)(plan => { const answer = preset[plan.step]; if (answer !== undefined && (!plan.rows || plan.rows.some(row => row.value === answer))) { delete preset[plan.step]; return Promise.resolve(answer) } return boxAsk(plan) }, boxEmit, boxSignal)
        },
        budgetLines: (recipe, gpuMemoryGb) => { const budget = tuneBudget(recipe, gpuMemoryGb / Math.max(1, recipe.count), recipe.count); return [budget.words, ...budget.candidates.filter(row => row.fits).slice(0, 4).map(row => row.label)] },
        connect: () => connect('runpod'),
        watch: async recipe => { const watched = await watchRoad(recipe, HOST_VENDORS.filter(id => vendorKey(id))); return watched === 'models' ? undefined : watched },
        bank: async (action, recipe) => {
          const bankOptions = bankOptionsFor()
          if (action === 'open') return bankDoor(question, emit, signal, bankOptions)
          const folder = await ensureBankFolder(question)
          return folder ? bankAction(recipe, action, folder, question, emit, signal, bankOptions) : undefined
        },
      })
      let pods = await paidPods()
      if (run.listsComplete && hostRecords().every(row => vendorKey(row.vendor ?? 'runpod'))) for (const line of await forgetEndedPods(pods)) emit({ title: words.paid, words: line })
      let volumes: Awaited<ReturnType<RunpodClient['volumes']>> = []
      let volumeListError = ''
      if (vendorKey('runpod')) try { volumes = await readVendor('runpod', () => reconcileVolumes(runpodOnly(clientFor('runpod'), 'Fast-load weights disks'), signal), 'volumes') } catch { volumeListError = ' + volumes unread' }
      let vastVolumes = vastClient() ? await vastVolumeRows() : []
      const watches = activeWatches()
      const door = await question({ step: 'where', title: words.where, found: '', willRun: '', rows: [{ value: 'rent', label: words.rent }, { value: 'ssh', label: words.ssh }, { value: 'existing', label: words.existing }, { value: 'boxes', label: 'One of my computers' }, { value: 'fast-load', label: BANK_DOOR }, privateRecipesRow(), ...(HOST_VENDORS.some(id => vendorKey(id)) ? [{ value: 'pods', label: words.paid + ' · ' + paidCount(pods) + volumeListError }] : []), ...watches.map(row => ({ value: 'watch:' + row.id, label: row.name + ' · ' + row.id + ' · WATCHING ≤ ' + price(row.maxPrice ?? row.price) + ' · Cancel' })), ...pods.map(row => ({ value: 'pod:' + paidValue(row), label: paidWords(row) }))] })
      if (!door) return stopped()
      if (door === 'existing') return runLlmHost(ask, emit, signal)
      if (door === 'boxes') return createBoxRoad(runner)(ask, emit, signal)
      if (door === 'fast-load') return bankDoor(question, emit, signal, bankOptionsFor())
      if (door === PRIVATE_RECIPES_ROW) {
        const loaded = await choosePrivateRecipesFile(question, signal)
        if (!loaded) return stopped()
        emit({ title: 'Private recipes', words: loaded })
        return createHostRoad(options)(plan => ask(plan), emit, signal)
      }
      let target: SshTarget
      let recipe: HostRecipe
      let docker = false
      let bank: string | undefined
      if (door === 'rent' || door === 'pods' || door.startsWith('pod:') || door.startsWith('watch:')) {
        if (door === 'rent') {
          const selected = await question({ step: 'rental-vendor', title: 'Rent from which vendor?', found: '', willRun: '', rows: HOST_VENDORS.map(id => ({ value: id, label: vendorLabel(id) + (vendorKey(id) ? '' : ' · connect →') })) })
          if (!selected || !HOST_VENDORS.includes(selected as HostVendorId)) return stopped()
          run.vendor = selected as HostVendorId
        }
        if (door === 'rent') {
          if (!vendorKey(run.vendor) && !await connect(run.vendor)) return stopped()
          run.key = vendorKey(run.vendor); run.api = clientFor(run.vendor)
        }
        if (door === 'pods' || door.startsWith('pod:') || door.startsWith('watch:')) {
          if (door.startsWith('watch:')) return cancelWatch(door.slice(6))
          let id: string | null
          do {
            pods = await paidPods()
            volumes = vendorKey('runpod') ? await readVendor('runpod', () => reconcileVolumes(runpodOnly(clientFor('runpod'), 'Fast-load weights disks'), signal), 'volumes').catch((error) => { passedOver(error); return [] }) : []
            vastVolumes = vastClient() ? await vastVolumeRows() : []
            const modalVolumes = await modalVolumeRows()
            const liveWatches = activeWatches()
            id = door.startsWith('pod:') ? door.slice(4) : await question({ step: 'paid-pods', title: words.paid, found: paidSummary(pods), willRun: '', keys: vastVolumes.length ? [{ key: 'd', value: 'delete', label: 'delete' }, { key: 'w', value: 'watch', label: 'watch stock' }] : undefined, rows: [...volumes.map(row => ({ value: 'volume:' + row.id, label: volumeLabel(row) })), ...vastVolumes, ...modalVolumes, ...liveWatches.map(row => ({ value: 'watch:' + row.id, label: row.name + ' · ' + row.id + ' · WATCHING ≤ ' + price(row.maxPrice ?? row.price) + ' · Cancel' })), ...pods.map(row => ({ value: paidValue(row), label: paidWords(row) }))] })
          } while (id === 'refresh' && !signal.aborted)
          if (!id) return stopped()
          if (id.startsWith(MODAL_VOLUME_ROW) || id.startsWith('delete:' + MODAL_VOLUME_ROW)) { const client = modalClient(); if (!client) return stopped(); return modalVolumeDeleteDoor(client, id.slice(id.indexOf(MODAL_VOLUME_ROW) + MODAL_VOLUME_ROW.length), question, signal, emit) }
          if (id.startsWith('volume:') || id.startsWith('delete:volume:')) return volumeDeleteDoor(runpodOnly(clientFor('runpod'), 'Fast-load weights disks'), id.slice(id.indexOf('volume:') + 7), question, signal)
          if (id.startsWith('vastvolume:') || id.startsWith('delete:vastvolume:')) { const client = vastClient(); if (!client) return stopped(); return vastVolumeDeleteDoor(client, id.slice(id.indexOf('vastvolume:') + 11), question, signal, emit) }
          if (id.startsWith('watch:vastvolume:')) {
            const kept = readKeptVolume(id.slice(17))
            if (!kept?.recipeRow) return { ok: false, words: 'That volume no longer names a recipe; nothing was started.' }
            const watched = await watchRoad(kept.recipeRow, ['vast'])
            return watched === 'models' ? stopped() : watched
          }
          if (id.startsWith('delete:') || id.startsWith('watch:') && !activeWatches().some(row => 'watch:' + row.id === id)) return stopped()
          if (id.startsWith('watch:')) { run.api = clientFor('runpod'); return cancelWatch(id.slice(6)) }
          const selected = pods.find(row => paidValue(row) === id)
          if (!selected) throw new Error('That machine could not be read. Refresh the paid-pods list before changing it.')
          run.vendor = selected.vendor; run.key = vendorKey(run.vendor); run.api = clientFor(run.vendor)
          run.pod = await getHostResource(run.api, selected.id, signal, selected.family)
          run.record = readHostRecord(selected.id)
          return finish()
        }
        run.api ??= clientFor(run.vendor)
        const stockWords = words.offersHelp
        const budgetText = await question({ step: 'budget', title: words.budget, found: words.budgetHelp, willRun: 'An estimate, not a spending cap. GPU billing starts at creation; storage is additional.' })
        if (budgetText === null) return stopped()
        const budget = budgetText.trim() ? Number(budgetText) : undefined
        if (budget !== undefined && (!Number.isFinite(budget) || budget <= 0)) throw new Error('Enter a positive budget, or leave it blank.')
        let offer: HostOffer | undefined
        let chosenModel: string | undefined
        let forceShapeList = false
        let placementFailure: string | undefined
        for (;;) {
          const offers = (await run.api.offers(signal)).filter(offer => run.vendor !== 'runpod' || volumeFitsOffer(offer))
          const clusterFailure = run.vendor === 'runpod' ? runpodOnly(run.api, 'Clusters').clusterReadError() : undefined
          if (run.api.offersNote()) emit({ title: run.api.label, words: run.api.offersNote() })
          if (clusterFailure) emit({ title: words.offers, words: 'Cluster stock could not be read, so multi-node shapes are not offered this time · ' + clusterFailure })
          if (!chosenModel) {
            const table = currentHostRecipes()
            const modelGroups = [...new Set(table.map(modelTitle))].map(name => {
              const recipes = table.filter(row => modelTitle(row) === name).sort((a, b) => verifiedRank(a) - verifiedRank(b) || a.id.localeCompare(b.id))
              const modelOffers = offers.filter(row => modelTitle(row.recipe) === name)
              const cheapest = [...modelOffers].sort((a, b) => a.price - b.price || stockRank(b.availability) - stockRank(a.availability))[0]
              const variants = [...new Set(recipes.map(row => row.label.split(' · ').slice(1).join(' · ')).filter(Boolean))].join(' / ')
              const lead = cheapest?.recipe ?? recipes[0]!
              const summary = variants
              const stockText = cheapest ? (heavyWeights(lead) ? shape(lead) + ' · ' : '') + price(cheapest.price) + (budget ? ' · ~' + (budget / cheapest.price).toFixed(1) + 'h for $' + budget : '') : 'no stock now'
              return { name, recipes, modelOffers, cheapest, label: name + ' · ' + summary + ' · ' + stockText + (heavyWeights(lead) ? ' · ' + hostShortStorageWords(lead) : '') }
            }).sort((a, b) => Number(!a.cheapest) - Number(!b.cheapest) || (a.cheapest?.price ?? 0) - (b.cheapest?.price ?? 0))
            const cheapestModel = modelGroups[0]?.cheapest ? modelGroups[0].name : undefined
            const selectedModel = await question({ step: 'models', title: run.vendor === 'runpod' ? words.offers : 'Choose a model · live ' + run.api.label + ' stock', found: offers.length ? stockWords : words.noStock, willRun: '', initial: cheapestModel, rows: [...modelGroups.map(group => ({ value: group.name, label: group.label })), { value: 'refresh', label: 'Refresh stock and prices' }, { value: 'cancel', label: words.cancel }] })
            if (!selectedModel || selectedModel === 'cancel') return stopped()
            if (selectedModel === 'refresh') continue
            if (!modelGroups.some(group => group.name === selectedModel)) throw new Error(words.inputError)
            chosenModel = selectedModel
            forceShapeList = false
          }
          const modelOffers = offers.filter(row => modelTitle(row.recipe) === chosenModel)
          if (modelOffers.length === 0 && run.vendor !== 'runpod') {
            const next = await question({ step: 'vendor-no-stock', title: run.api.label + ' · no stock', found: chosenModel + ' has no in-stock offer from ' + run.api.label + '.', willRun: 'Watch stock from the model screen (/llmhost → the model → Watch stock) to be told when any connected provider has it. Nothing was rented.', rows: [{ value: 'refresh', label: 'Refresh stock' }, { value: 'models', label: 'Choose another model' }, { value: 'cancel', label: words.cancel }] })
            if (!next || next === 'cancel') return stopped()
            if (next === 'models') chosenModel = undefined
            continue
          }
          if (modelOffers.length === 0 && !forceShapeList) {
            const modelRecipes = currentHostRecipes().filter(row => modelTitle(row) === chosenModel)
            const knownShape = run.api.shapes().filter(row => modelTitle(row.recipe) === chosenModel).sort((a, b) => a.price - b.price)[0]
            const watched = await watchRoad(knownShape?.recipe ?? modelRecipes[0]!, [run.vendor], budget)
            if (watched !== 'models') return watched
            chosenModel = undefined
            continue
          }
          if (run.selectedRental) {
            offer = modelOffers.find(row => row.recipe.id === run.selectedRental!.recipe.id && row.gpuId === run.selectedRental!.gpuId && row.dataCenter === run.selectedRental!.dataCenter && row.hostingType === run.selectedRental!.hostingType && row.price === run.selectedRental!.price)
            if (!offer) throw new Error('That offer changed. Open the model again for fresh stock and prices; no machine was created.')
            run.selectedRental = undefined
          } else if (modelOffers.length === 1 && !forceShapeList) {
            offer = modelOffers[0]!
          } else {
            const selectedShape = await question({ step: 'offers', title: run.vendor === 'runpod' ? words.shapes : 'Choose a GPU shape · live ' + run.api.label + ' stock', found: (placementFailure ? placementFailure + '\n' : '') + chosenModel + ' · ' + (modelOffers.length ? stockWords : 'no stock now'), willRun: '', initial: modelOffers.length ? '0' : undefined, rows: [...modelOffers.map((row, index) => ({ value: String(index), label: formatHostOfferLabel(row.recipe, shape(row.recipe) + ' · ' + price(row.price) + (heavyWeights(row.recipe) ? ' · ' + hostShortStorageWords(row.recipe) : '') + ' · ' + (run.vendor === 'runpod' ? 'Secure Cloud' : run.api!.label) + (row.dataCenter ? ' · ' + row.dataCenter : '') + (row.hostingType ? ' · ' + row.hostingType : '') + (budget ? ' · ~' + (budget / row.price).toFixed(1) + 'h for $' + budget : '') + (row.machineId ? ' · machine ' + row.machineId + (row.recipe.engine !== 'tensorfold' && vastKeptVolumes().some(volume => volume.state === 'kept' && volume.machineId === row.machineId && volume.model === row.recipe.model && volume.include === (row.recipe.include ?? '')) ? ' · boots from your volume' : '') : '')) })), ...(modelOffers.length === 0 ? [{ value: 'watch', label: words.watchConfirm }] : []), { value: 'models', label: 'Choose another model' }, { value: 'refresh', label: 'Refresh stock and prices' }, { value: 'cancel', label: words.cancel }] })
            placementFailure = undefined
            if (!selectedShape || selectedShape === 'cancel') return stopped()
            if (selectedShape === 'models') { chosenModel = undefined; forceShapeList = false; continue }
            if (selectedShape === 'refresh') continue
            if (selectedShape === 'watch') { forceShapeList = false; continue }
            offer = modelOffers[Number(selectedShape)]
            if (!offer) throw new Error(words.inputError)
          }
          const { confirmTunedRental } = await import('./tune.js')
          const client = run.api
          const sources = new Map<string, WeightsSource>()
          const sourceContext = async (row: HostOffer): Promise<WeightsSourceContext> => {
            const managed = Boolean(client.capabilities.managed)
            let volume: KeptVolume | undefined
            let volumeReason: string | undefined
            if (!managed && run.vendor === 'runpod') volume = await rentalVolume(runpodOnly(client, 'Fast-load weights disks'), row.recipe, signal)
            else if (run.vendor === 'vast' && client instanceof VastClient) {
              const mount = await vastRentalVolume(client, row.recipe, row, signal)
              volume = mount ? readKeptVolume(mount.id) : undefined
              const elsewhere = volume || row.recipe.engine === 'tensorfold' ? undefined : vastKeptVolumes().find(kept => kept.state === 'kept' && kept.model === row.recipe.model && kept.include === (row.recipe.include ?? ''))
              if (elsewhere) volumeReason = 'your Vast.ai volume ' + elsewhere.id + ' lives on machine ' + elsewhere.machineId + ', not this one (' + (row.machineId ?? 'machine unknown') + '); it stays there and bills ' + vastVolumeBilling(elsewhere)
            }
            const remembered = sources.get(row.recipe.id)
            return { recipe: row.recipe, vendor: run.vendor, managed, offer: row, volume, volumeReason, remembered: remembered?.kind === 'private-repo' ? remembered.repo : undefined }
          }
          const sourceDecor = (row: HostOffer, source: WeightsSource, context: WeightsSourceContext): { willRun: string; lines?: string[]; confirmLabel: string } => {
            const consent = 'Billing starts now and continues after closing. Setup failures pause; Resume or Terminate.'
            if (context.managed) return { willRun: vendorKeyNotice(run.vendor) + '. ' + consent, lines: [...(client.priceLines?.(row.price) ?? []), vendorStorage(run.vendor)], confirmLabel: 'Confirm ' + price(row.price) + ' · create this ' + vendorResourceWord(run.vendor) }
            const kept = source.kind === 'volume' ? context.volume : undefined
            const privateWords = source.kind === 'private-repo' ? 'The machine downloads ' + source.repo + ' with your Hugging Face sign-in. ' : ''
            if (run.vendor === 'runpod') return {
              willRun: privateWords + consent,
              lines: [...(hostPriceLines(row.recipe, row.price) ?? [row.recipe.diskGb + ' GB disk extra · Runpod bills it per GB-month (runpod.io/pricing).']), ...((row.recipe.nodes ?? 1) > 1 ? [] : [vendorStorage(run.vendor)])],
              confirmLabel: 'Confirm ' + price(row.price) + (kept ? ' + ' + volumePrice(kept) + ' disk (bills without a pod)' : ' + storage') + ' · create this ' + hostResourceKind(row.recipe),
            }
            return {
              willRun: privateWords + vendorKeyNotice(run.vendor) + ' ' + consent,
              lines: [...(kept ? ['volume ' + kept.id + ' · ' + vastVolumeBilling(kept) + ' · bills without an instance'] : []), ...(context.volumeReason ? [context.volumeReason] : []), vendorStorage(run.vendor)],
              confirmLabel: 'Confirm ' + price(row.price) + (kept ? ' + volume $' + kept.price.toFixed(2) + '/month' : '') + ' · create this instance',
            }
          }
          offer = await confirmTunedRental(offer, offers, budget, question, emit, signal, async row => {
            const context = await sourceContext(row)
            let source = sources.get(row.recipe.id)
            if (!source || source.kind === 'volume' && source.volumeId !== context.volume?.id) { source = weightsSourceDefault(context); sources.set(row.recipe.id, source) }
            const chosen = source
            return { ...sourceDecor(row, chosen, context), rows: [{ value: WEIGHTS_SOURCE_ROW, label: 'Weights: ' + weightsSourceWords(chosen, row.recipe, context.volume) + ' — change' }], choose: async () => { const picked = await chooseWeightsSource(context, chosen, question, emit, signal); if (picked) sources.set(row.recipe.id, picked) } }
          })
          if (!offer) return stopped()
          const source = sources.get(offer.recipe.id) ?? weightsSourceDefault(await sourceContext(offer))
          const volume: KeptVolume | undefined = source.kind === 'volume' ? readKeptVolume(source.volumeId) : undefined
          if (source.kind === 'volume' && !volume) throw new Error('The chosen weights volume ' + source.volumeId + ' can no longer be read; no ' + hostResourceKind(offer.recipe) + ' was created.')
          if (!options.startJob) await requireHostJobOwner()
          recipe = offer.recipe
          emit({ title: run.api.capabilities.managed ? vendorResourceWord(run.vendor) : words.publicKey, words: vendorKeyNotice(run.vendor) })
          const sshKey = run.api.capabilities.managed ? undefined : await ensureHostKey(runner, signal)
          signal.throwIfAborted()
          run.pendingName = 'mercury-' + randomUUID().slice(0, 12)
          emit({ title: run.api.capabilities.managed ? 'Creating the ' + vendorResourceWord(run.vendor) : words.creating, words: run.pendingName + ' · ' + price(offer.price) + (run.api.capabilities.managed ? '' : ' + storage') + ' · closing does not cancel billing' })
          try {
            const vast = run.api instanceof VastClient ? run.api : undefined
            if (vast) {
              const rented = await createVastRental(vast, offer, sshKey?.publicKey ?? '', run.pendingName, question, emit, signal, volume)
              if (!rented) { run.pendingName = ''; return stopped() }
              run.pod = rented.pod; offer = rented.offer; recipe = offer.recipe
            } else run.pod = await createHostResource(run.api, offer, sshKey?.publicKey ?? '', run.pendingName, volume)
          } catch (error) {
            const refusal = hostCreateRefusal(offer.recipe, error)
            if (!refusal) throw error
            run.pendingName = ''
            if (signal.aborted || ![400, 410].includes(refusal.status ?? 0)) throw error
            run.selectedRental = undefined
            placementFailure = run.api.label + ' could not place ' + shape(offer.recipe) + ' · ' + price(offer.price) + (offer.dataCenter ? ' in ' + offer.dataCenter : '') + ' · no ' + hostResourceKind(offer.recipe) + ' was created · nothing bills' + (refusal.detail ? ' · ' + refusal.detail : '')
            emit({ title: words.creating, words: placementFailure })
            forceShapeList = true
            continue
          }
          run.record = queueHostSetup({ ...hostClusterRecord(run.pod), vendor: run.vendor, id: run.pod.id, machineId: hostMachineOf(run.vendor, offer), name: run.pod.name, recipe: recipe.id, weightsSource: source, ...(run.api.capabilities.managed ? { recipeRow: recipe } : {}), volumeId: volume?.id, price: offer.price, startedAt: run.pod.startedAt ?? run.pod.createdAt, status: run.pod.status, sessionId, workspace: process.cwd(), sshKey: sshKey?.path, ...(baseFor(run.vendor) ? { apiBaseUrl: baseFor(run.vendor) } : {}) })
          break
        }
        options.startJob?.(run.record)
        mark()
        return finish()
      } else if (door === 'ssh') {
        const host = await question({ step: 'ssh-host', title: words.sshHost, found: sshAliases().join(' · ') || 'Use an existing SSH config alias, or a host name.', willRun: 'Read nvidia-smi through SSH; no model starts yet.' })
        if (!host) return stopped()
        const user = await question({ step: 'ssh-user', title: words.sshUser, found: host, willRun: '' }); if (user === null) return stopped()
        const port = await question({ step: 'ssh-port', title: words.sshPort, found: host, willRun: '' }); if (port === null) return stopped()
        const path = await question({ step: 'ssh-key', title: words.sshKey, found: host, willRun: '' }); if (path === null) return stopped()
        target = { host: host.trim(), ...(user.trim() ? { user: user.trim() } : {}), ...(port.trim() ? { port: Number(port) } : {}), key: localKeyPath(path.trim()) }
        const hardware = await inspectSsh(target, runner, signal)
        docker = hardware.docker
        const fits = currentHostRecipes().filter(row => fitsSsh(row, hardware.gpus) && (docker || Boolean(row.pythonInstall) || row.engine === 'tensorfold'))
        const selected = await question({ step: 'ssh-recipe', title: 'Models for this SSH box', found: hardware.gpus.map(gpu => gpu.name + ' ' + gpu.memory + ' GB').join(' · '), willRun: fits.length ? '' : 'No model fits these GPUs and installed engines.', rows: fits.map(row => ({ value: row.id, label: row.label + ' · ' + shape(row) })) })
        if (!selected) return stopped()
        recipe = fits.find(row => row.id === selected)!
        if (!recipe) throw new Error(words.inputError)
        const folder = await question({ step: 'ssh-bank', title: words.sshBank, found: recipe.model, willRun: 'Use the selected model’s complete folder, or download its weights to /workspace.' }); if (folder === null) return stopped()
        bank = folder.trim() || undefined
        const confirm = await question({ step: 'ssh-confirm', title: words.sshConfirm, found: target.host + ' · ' + recipe.label, willRun: '/workspace · ' + recipe.diskGb + ' GB disk required · ' + (docker ? 'run the model image' : 'install SGLang'), rows: [{ value: 'start', label: 'Start the model' }, { value: 'cancel', label: words.cancel }] })
        if (confirm !== 'start' || signal.aborted) return stopped()
      } else throw new Error(words.inputError)
      emit({ title: words.engine, words: recipe.model + ' · ' + recipe.source })
      await startHostEngine(target, recipe, runner, signal, docker, Boolean(run.pod), bank)
      emit({ title: words.health, words: 'Model download and loading may take 20–90 min. Escape stops waiting, not the remote engine.' })
      await waitHostEngine(target, recipe, runner, signal, pauseMs, timeoutMs)
      emit({ title: words.tunnel, words: target.host + ' · engine stays on the remote loopback interface' })
      const localPort = await openHostTunnel(run.pod?.id ?? target.host, target, runner, signal)
      if (run.record) { run.record.localPort = localPort; run.record.status = 'RUNNING'; writeHostRecord(run.record) }
      run.saved = await runLlmHost(plan => plan.step === 'servers' ? Promise.resolve('__add__') : plan.step === 'address' ? Promise.resolve('http://127.0.0.1:' + localPort + '/v1') : plan.step === 'dialect' ? Promise.resolve(recipe.engine ?? 'sglang') : plan.step === 'key' && plan.found === words.keyOptional ? Promise.resolve('') : question(plan), emit, signal)
      if (run.record && run.saved.registered && run.saved.model) { run.record.provider = compatModelEndpoint(run.saved.model)?.endpoint.name; writeHostRecord(run.record) }
      emit({ title: words.done, words: run.saved.words })
      if (run.pod) return finish()
      return { ...run.saved, words: run.saved.words + ' · SSH engine keeps running; /workspace/mercury-host/' + recipe.id + '/engine.log on ' + target.host }
    } catch (error) {
      const detail = run.key ? String(error).split(run.key).join('[redacted]') : String(error)
      if (run.pod) { run.saved = { ok: false, words: detail }; mark(); emit({ title: words.manage, words: detail }); if (!lifetimeSignal.aborted) return finish() }
      return { ok: false, words: (signal.aborted ? stopped().words : run.pod ? detail + ' · ' + keepWords(run.pod, run.vendor, run.api) : run.pendingName ? run.pendingName + ' may exist; check Machines I’m paying for before retrying · ' + detail : detail) }
    }
  }
}

interface HostRoadRun {
  vendor: HostVendorId
  key: ReturnType<typeof vendorKey>
  api: HostVendor | undefined
  selectedRental: HostOffer | undefined
  pod: HostPod | undefined
  record: HostRecord | undefined
  saved: LlmHostResult | undefined
  pendingName: string
  listsComplete: boolean
  listErrors: string[]
}

interface HostRoadPorts {
  options: HostOptions
  ask: Parameters<LlmHostRoad>[0]
  emit: Parameters<LlmHostRoad>[1]
  lifetimeSignal: AbortSignal
  signal: AbortSignal
  sessionId: string
  runner: HostRunner
  pauseMs: number
}

function hostRoadRun(options: HostOptions): HostRoadRun {
  const vendor: HostVendorId = options.rental?.client.vendor ?? 'runpod'
  const key = vendorKey(vendor)
  const api: HostVendor | undefined = options.rental?.client
  const selectedRental = options.rental?.offer
  return { vendor, key, api, selectedRental, pod: undefined, record: undefined, saved: undefined, pendingName: '', listsComplete: true, listErrors: [] }
}

function hostRoadReads(run: HostRoadRun, { options, signal, sessionId, runner }: HostRoadPorts, connect: (id: HostVendorId) => Promise<boolean>) {
  const baseFor = (id: HostVendorId): string | undefined => options.vendorApiBaseUrls?.[id] ?? (id === 'runpod' ? options.apiBaseUrl : undefined)
  const states = vendorReadSessions.get(sessionId) ?? new Map<string, VendorReadState>()
  vendorReadSessions.set(sessionId, states)
  const stateFor = (id: HostVendorId, operation = 'machines'): VendorReadState => {
    const identity = id + ':' + (baseFor(id) ?? '') + ':' + operation
    const credential = createHash('sha256').update(vendorKey(id) ?? '').digest('hex')
    let state = states.get(identity)
    if (!state || state.credential !== credential) { state = { credential, tail: Promise.resolve() }; states.set(identity, state) }
    return state
  }
  const failedRead = (id: HostVendorId, error: unknown, operation = 'machines'): void => {
    const secret = vendorKey(id)
    const text = error instanceof Error ? error.message : String(error)
    const scrubbed = secret ? text.split(secret).join('[redacted]') : text
    const status = error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : Number(/HTTP\s+(\d{3})/.exec(scrubbed)?.[1])
    const permission = id === 'huggingface' && status === 403 && /inference\.endpoints|\/(?:provider|endpoint)\//.test(scrubbed)
    const oauthScopes = permission && resolveHuggingfaceApiKey()?.source === 'oauth' ? huggingfaceStoredTokens()?.scope?.split(/\s+/) ?? [] : undefined
    const signIn = oauthScopes && !oauthScopes.includes('write-endpoints') ? hostHuggingfaceScopeWords(oauthScopes.length > 0) : undefined
    const detail = (status && !/HTTP\s+\d{3}/.test(scrubbed) ? 'HTTP ' + status + ' · ' + scrubbed : scrubbed) + (permission ? '\n' + (signIn ?? 'Hugging Face Inference Endpoints need a token with the Inference Endpoints permission — create one at https://huggingface.co/settings/tokens and paste it with /logins huggingface.') : '')
    const parked = status === 401 || status === 403
    const reason = status ? 'HTTP ' + status : error instanceof HostVendorNetworkError ? error.reason : ''
    const scope = operation === 'volumes' ? 'weights disks unread; storage may still bill' : operation === 'stock' ? 'stock unread' : 'could not be read'
    const summary = signIn ?? (permission ? 'Hugging Face: Inference Endpoints permission required (HTTP 403) · select the row for details' : vendorLabel(id) + ': ' + scope + (reason ? ' (' + reason + ')' : '') + (parked ? id === 'huggingface' ? ' · sign in again with /logins huggingface' : ' · replace the key to reconnect' : ''))
    stateFor(id, operation).failure = { detail, parked, permission, operation, status, summary }
  }
  const readVendor = <T,>(id: HostVendorId, read: () => Promise<T>, operation = 'machines'): Promise<T> => {
    const state = stateFor(id, operation)
    const turn = state.tail.then(async () => {
      signal.throwIfAborted()
      const parked = [state.failure, ...(id === 'huggingface' ? ['machines', 'volumes', 'stock'].map(other => stateFor(id, other).failure) : [])].find(failure => failure?.parked)
      if (parked) throw new Error(parked.detail)
      const previous = state.failure
      try {
        const result = await hostScreenRead(read, signal)
        if (state.failure === previous) state.failure = undefined
        return result
      } catch (error) {
        if (signal.aborted) throw error
        failedRead(id, error, operation)
        throw Object.assign(new Error(state.failure?.detail ?? errorMessage(error)), { status: state.failure?.status })
      }
    })
    state.tail = turn.then(() => {}, passedOver)
    return turn
  }
  const clients = new Map<HostVendorId, HostVendor>()
  if (run.api) clients.set(run.vendor, run.api)
  const clientFor = (id: HostVendorId): HostVendor => {
    let client = clients.get(id)
    if (!client) { client = vendorClient(id, { apiBaseUrl: baseFor(id) }); clients.set(id, client) }
    return client
  }
  const vastClient = (): VastClient | undefined => { if (!vendorKey('vast')) return; const client = clientFor('vast'); return client instanceof VastClient ? client : undefined }
  const bankOptionsFor = () => ({ runner, sessionId, apiBaseUrl: baseFor('runpod'), vastApiBaseUrl: baseFor('vast'), startJob: options.startJob, api: () => vendorKey('runpod') ? runpodOnly(clientFor('runpod'), 'Fast-load weights disks') : undefined, vast: vastClient, connect: () => connect('runpod'), refreshVolumes: async () => {
    if (vendorKey('runpod')) await readVendor('runpod', () => reconcileVolumes(runpodOnly(clientFor('runpod'), 'Fast-load weights disks'), signal), 'volumes').catch(passedOverAs(undefined))
    const vast = vastClient()
    if (vast) await readVendor('vast', () => reconcileVastVolumes(vast, signal), 'volumes').catch(passedOverAs(undefined))
  } })
  const vastVolumeRows = async (): Promise<{ value: string; label: string }[]> => {
    const client = vastClient()
    if (!client) return []
    try { await readVendor('vast', () => reconcileVastVolumes(client, signal), 'volumes') } catch (error) { passedOver(error); return [] }
    const rows: { value: string; label: string }[] = []
    for (const row of vastKeptVolumes().filter(row => row.state !== 'gone')) {
      let stock = ''
      if (row.recipeRow && row.machineId) try { const offer = (await readVendor('vast', () => client.recipeOffers([row.recipeRow!], signal), 'stock')).find(item => item.machineId === row.machineId); stock = offer ? ' · ' + shape(offer.recipe) + ' in stock on that machine at ' + price(offer.price) : ' · no stock on that machine right now · w watch it' } catch { stock = ' · stock on that machine unread' }
      rows.push({ value: 'vastvolume:' + row.id, label: vastVolumeLabel(row) + stock })
    }
    return rows
  }
  const modalClient = (): ModalClient | undefined => { if (!vendorKey('modal')) return; const client = clientFor('modal'); return client instanceof ModalClient ? client : undefined }
  const modalVolumeRows = async (): Promise<{ value: string; label: string }[]> => { const client = modalClient(); return client ? readVendor('modal', () => listModalVolumes(client, signal), 'volumes').catch(passedOverAs([])) : [] }
  return { baseFor, stateFor, failedRead, readVendor, clients, clientFor, vastClient, modalClient, bankOptionsFor, vastVolumeRows, modalVolumeRows }
}

function hostRoadControls(run: HostRoadRun, { options, ask, emit, lifetimeSignal, signal, runner, pauseMs }: HostRoadPorts, { baseFor, stateFor, failedRead, readVendor, clients, clientFor, vastClient }: ReturnType<typeof hostRoadReads>) {
  const stopped = (): LlmHostResult => ({ ok: false, words: run.pod ? keepWords(run.pod, run.vendor, run.api) : run.pendingName ? run.pendingName + ' · creation may still be running. /llmhost → Machines I’m paying for; no retry was sent.' : words.stopped })
  const question: Parameters<LlmHostRoad>[0] = async plan => {
    if (decoratedQuestions.has(plan)) return ask(plan)
    while (!lifetimeSignal.aborted) {
      const failures = HOST_VENDORS.flatMap(id => {
        if (!vendorKey(id) || !['door-models', 'paid-pods', 'where', 'door-bank', 'door-keys'].includes(plan.step) && (plan.step.startsWith('door-') || id !== run.vendor)) return []
        const entries = ['machines', 'volumes', 'stock'].flatMap(operation => { const failure = stateFor(id, operation).failure; return failure && (plan.step !== 'door-models' || failure.operation === 'volumes' || failure.permission) ? [failure] : [] })
        const summaries = entries.filter(row => !(row.operation === 'stock' && row.parked && entries.some(other => other.operation === 'machines' && other.status === row.status)))
        return entries.length ? [{ id, entries, summary: [...new Set(summaries.map(row => plan.step === 'door-models' ? row.summary.replace(/ · select the row for details$/, '') : row.summary))].join('\n'), detail: entries.map(row => row.detail).join('\n'), parked: entries.every(row => row.parked), permission: entries.some(row => row.permission) }] : []
      })
      const next = { ...plan, found: [...failures.map(row => row.summary), plan.found].filter(Boolean).join('\n'), ...(plan.rows ? { rows: [...plan.rows, ...failures.map(row => ({ value: 'vendor-error:' + row.id, label: vendorLabel(row.id) + (row.entries.every(entry => entry.operation === 'volumes') ? ' · weights disks' : '') + (row.permission ? ' · token permission · details →' : row.parked ? ' · sign in again' : ' · read error · Retry / details →') }))] } : {}) }
      decoratedQuestions.add(next)
      const choice = await ask(next)
      if (!choice?.startsWith('vendor-error:')) return choice
      const failure = failures.find(row => row.id === choice.slice(13))
      if (!failure) continue
      const detail = { step: 'door-vendor-error', title: vendorLabel(failure.id), found: failure.detail, willRun: failure.entries.some(row => row.operation === 'volumes') ? 'Weights disks unread; storage may still bill.' : '', rows: [...(failure.parked ? [] : [{ value: 'retry', label: 'Retry' }]), { value: 'back', label: 'Back' }] }
      decoratedQuestions.add(detail)
      const action = await ask(detail)
      if (action === 'retry' && !failure.parked) {
        const client = clientFor(failure.id)
        for (const entry of failure.entries.filter(row => !row.parked)) {
          await readVendor<unknown>(failure.id, () => entry.operation === 'volumes'
            ? client instanceof VastClient ? reconcileVastVolumes(client, signal) : reconcileVolumes(runpodOnly(client, 'Weights disks'), signal)
            : entry.operation === 'stock' ? client.offers(signal) : listHostResources(client, signal, detail => failedRead(failure.id, detail)), entry.operation).catch(passedOverAs(undefined))
        }
        if (['door-models', 'paid-pods'].includes(plan.step) && failure.entries.every(row => !stateFor(failure.id, row.operation).failure)) return 'refresh'
        continue
      }
      if (action !== 'back') return null
    }
    return null
  }
  const connect = async (id: HostVendorId): Promise<boolean> => {
    if (id === 'huggingface') {
      if (!vendorKey(id)) {
        const choice = await question({ step: 'huggingface-signin', title: 'Hugging Face sign-in', found: 'Inference Endpoints permission and model access required.', willRun: '', rows: [{ value: 'login', label: 'Sign in' }, { value: 'saved', label: 'Use saved sign-in' }, { value: 'cancel', label: words.cancel }] })
        if (choice === 'login') await question({ step: 'huggingface-login', title: 'Hugging Face sign-in', found: '', willRun: '' })
        else if (choice !== 'saved') return false
      }
      const savedKey = vendorKey(id)
      if (!savedKey) { emit({ title: 'Hugging Face', words: 'No Hugging Face sign-in is saved. Connect with /logins huggingface, then return to /llmhost.' }); return false }
      const client = vendorClient(id, { apiBaseUrl: baseFor(id) })
      try { await readVendor(id, () => client.pods(signal)) } catch (error) { passedOver(error); return false }
      clients.set(id, client)
      if (id === run.vendor) { run.key = savedKey; run.api = client }
      return true
    }
    if (!await setupVendorTool(id, question, emit, signal)) return false
    const saved = vendorKey(id)
    const held = saved ? await checkVendorKey(id, saved, baseFor(id), signal) : undefined
    if (held !== undefined && typeof held !== 'string') return true
    const entered = await askVendorKey(id, question, signal, { ...(baseFor(id) ? { apiBaseUrl: baseFor(id) } : {}), willRun: '', failed: ' · nothing was saved', ...(held ? { found: held + ' · nothing was saved' } : {}) })
    if (!entered) return saved !== undefined
    saveVendorKey(id, entered.key); clients.set(id, entered.client)
    if (id === run.vendor) { run.key = entered.key; run.api = entered.client }
    return true
  }
  const paidPods = async (): Promise<VendorPod[]> => {
    run.listsComplete = true
    run.listErrors = []
    const rows = await Promise.all(HOST_VENDORS.filter(id => vendorKey(id)).map(async id => {
      try {
        const client = clientFor(id)
        const rows = (await readVendor(id, () => listHostResources(client, signal, detail => { run.listsComplete = false; run.listErrors.push(vendorLabel(id)); failedRead(id, detail) }))).map(row => ({ ...row, vendor: id }))
        return client.controlWords ? await Promise.all(rows.map(async row => ({ ...row, stateWords: client.stateWords?.(row), spent: await client.spend?.(row.id, signal).catch(passedOverAs(undefined)) }))) : rows
      }
      catch { run.listsComplete = false; run.listErrors.push(vendorLabel(id)); return [] }
    }))
    return rows.flat()
  }
  const paidCount = (pods: readonly VendorPod[]): string => String(pods.length) + (run.listsComplete ? '' : '+? · ' + [...new Set(run.listErrors)].map(label => label + ' unread').join(' · '))
  const paidSummary = (pods: readonly VendorPod[]): string => HOST_VENDORS.filter(id => vendorKey(id)).map(id => {
    const label = vendorLabel(id)
    const count = pods.filter(row => row.vendor === id).length
    return label + ': ' + (run.listErrors.includes(label) ? 'unread' : count ? count + ' ' + vendorResourceWord(id).split(' ').at(-1) + (count === 1 ? '' : 's') : id === 'vast' || id === 'lambda' ? 'no instances' : id === 'huggingface' ? 'no endpoints' : 'none')
  }).join(' · ') || 'No vendors connected; connect a vendor to read its account.'
  const resumeLabel = (): string => (run.pod?.status === 'EXITED' ? run.api?.controlWords?.(run.pod).wake.row : undefined) ?? (run.api?.capabilities.managed ? 'Resume endpoint' : 'Resume setup')
  const canResume = (): boolean => Boolean(run.api?.capabilities.managed && run.pod?.status === 'EXITED' || run.record && !run.record.externalJob && !hostJobRunning(run.record) && run.pod?.status === 'RUNNING')
  const refreshRecord = (): void => {
    if (!run.pod) return
    const previous = run.record
    run.record = readHostRecord(run.pod.id)
    if (run.record && (run.record.status !== previous?.status || run.record.generation !== previous?.generation)) run.pod = { ...run.pod, status: run.record.status }
  }
  const mark = (): void => {
    if (!run.pod) return
    const resume = canResume()
    emit({ title: words.manage, words: run.record?.error ?? '', host: { id: run.pod.id, managed: run.api?.capabilities.managed, stateWords: run.api?.stateWords?.(run.pod).words, price: run.pod.cost, startedAt: run.pod.startedAt ?? run.pod.createdAt, status: run.pod.status, canResume: resume, resumeLabel: resumeLabel(), canTune: Boolean(run.vendor === 'runpod' && run.record?.provider && run.record.target && run.pod.status === 'RUNNING' && !run.pod.family), step: run.record?.jobState === 'paused' ? resume ? 'paused · Resume or Terminate' : 'paused · Terminate' : run.record?.step === 'ready' ? 'ready' : run.record && ['queued', 'starting', 'running'].includes(run.record.jobState ?? '') ? run.record.step : undefined } })
  }
  const finish = async (): Promise<LlmHostResult> => {
    if (!run.pod || !run.api) return run.saved ?? stopped()
    for (;;) {
      refreshRecord()
      if (run.record?.status === 'TERMINATED') return { ok: false, words: run.record.error ?? 'Instance terminated.' }
      if (run.record?.retuning) { const { reconcileHostTune } = await import('./tune.js'); run.record = await reconcileHostTune(run.pod.id, runner, signal) }
      mark()
      const refresh = (): void => { refreshRecord(); mark() }
      const stopRefresh = subscribeHostRecord(run.pod.id, refresh, 1000, refresh)
      let action: string | null
      const control = run.api.controlWords?.(run.pod)
      try { action = await question({ step: 'pod-controls', title: words.manage, found: run.api.label + ' · ' + run.pod.name + ' · ' + run.pod.id + ' · ' + price(run.pod.cost), willRun: run.pod.family ? 'Cluster nodes and disks bill until Terminate.' : '', rows: [...(run.vendor === 'runpod' && run.record?.provider && run.record.target && run.pod.status === 'RUNNING' && !run.pod.family ? [{ value: 'tune', label: 'Tune · quality, conversations × context, thinking' }] : []), ...(canResume() ? [{ value: 'resume', label: resumeLabel() }] : []), ...(!run.api.capabilities.stop || run.pod.family || run.pod.status === 'EXITED' ? [] : [{ value: 'stop', label: run.api.capabilities.managed ? 'Pause · end compute billing' : words.stopPod }]), { value: 'logs', label: 'Logs' }, { value: 'terminate', label: control?.terminate.row ?? (run.api.capabilities.managed ? 'Terminate · delete the endpoint' : words.terminatePod) }, { value: 'close', label: control?.close ?? (run.pod.status === 'EXITED' ? run.api.capabilities.managed ? 'Close · keep the paused endpoint' : words.closePod : run.pod.status === 'RUNNING' ? words.keepPod : 'Close') }] }) } finally { stopRefresh() }
      refreshRecord()
      if (run.record?.status === 'TERMINATED') return { ok: false, words: run.record.error ?? 'Instance terminated.' }
      if (!action || action === 'close') return { ...(run.saved ?? { ok: true }), words: keepWords(run.pod, run.vendor, run.api) }
      if (action === 'logs') {
        const engineLog = run.record ? hostLogTail(run.record) : ''
        await ask({ step: 'pod-logs', title: engineLog ? 'Engine log' : run.api.label + ' logs', found: engineLog || await run.api.logs(run.pod.id), willRun: '', rows: [] })
        continue
      }
      if (action === 'tune' && run.record) {
        runpodOnly(run.api, 'Tune reload')
        const { runTune } = await import('./tune.js')
        const recipe = currentHostRecipes().find(row => row.id === run.record!.recipe)
        if (recipe) await runTune(modelTitle(recipe), { recipes: currentHostRecipes(), pod: run.record, runner, signal, pauseMs, timeoutMs: options.readyTimeoutMs }, question, emit)
        continue
      }
      if (action === 'resume') {
        if (!canResume()) continue
        if (run.api.capabilities.managed && run.api.resume && run.pod.status === 'EXITED') {
          const confirmed = await question({ step: 'hf-resume', title: control?.wake.title ?? 'Resume ' + vendorResourceWord(run.vendor), found: run.pod.name, willRun: control?.wake.words ?? 'HF resumes compute billing at the current hardware rate. No new endpoint is created.', rows: [{ value: 'resume', label: control?.wake.confirm ?? 'Confirm resume' }, { value: 'cancel', label: words.cancel }] })
          if (confirmed !== 'resume') continue
          run.pod = await run.api.resume(run.pod.id)
        }
        if (run.record) {
          if (!options.startJob) await requireHostJobOwner()
          run.record = queueHostSetup({ ...run.record, status: run.pod.status })
          options.startJob?.(run.record)
        }
        continue
      }
      if (!['stop', 'terminate'].includes(action) || action === 'stop' && (run.pod.family || !run.api.capabilities.stop)) continue
      const confirm = await question({ step: 'pod-confirm', title: run.api.capabilities.managed ? (action === 'stop' ? 'Pause ' : 'Terminate ') + vendorResourceWord(run.vendor) : action === 'stop' ? words.stopPod : words.terminatePod, found: run.pod.name + ' · ' + run.pod.id, willRun: run.api.capabilities.managed ? action === 'stop' ? 'End compute billing. No disk bills.' : control?.terminate.words ?? 'Permanently delete this ' + vendorResourceWord(run.vendor) + '.' : action === 'stop' ? words.stoppedDisk : run.pod.family ? 'Permanently delete this cluster, all ' + run.pod.family.compute.podCount + ' nodes and everything on their disks.' : run.pod.mounts?.network?.length || run.pod.mounts?.global?.length ? 'Delete this pod. Attached weights disks bill separately; choose keep or delete next.' : run.vendor === 'runpod' ? 'Permanently delete this pod and everything on its volume disk.' : 'Permanently delete this ' + run.api.label + ' instance and everything on its disk.', rows: [{ value: action, label: 'Confirm ' + action }, { value: 'cancel', label: words.cancel }] })
      if (confirm !== action || lifetimeSignal.aborted) continue
      const volumeId = keptDiskForPod(run.pod, run.record)
      const weightsChoice = action === 'terminate' ? await terminateVolumeChoice(volumeId, question, signal) : 'keep'
      if (!weightsChoice) continue
      if (run.record) { await stopHostSetup(run.pod.id); run.record = readHostRecord(run.pod.id) }
      const progress = (step: string): void => emit({ title: words.manage, words: run.pod!.id + ' · ' + step, host: { id: run.pod!.id, price: run.pod!.cost, startedAt: run.pod!.startedAt ?? run.pod!.createdAt, status: run.pod!.status, step } })
      const confirming = hostJobReadOnly({ label: run.api.label, pauseMs, timeoutMs: options.readyTimeoutMs ?? 4 * 60_000, signal, mark: progress })
      const plain = (error: unknown): string => { const text = error instanceof Error ? error.message : String(error); return run.key ? text.split(run.key).join('[redacted]') : text }
      if (action === 'terminate') {
        progress('terminating')
        try { await terminateHostResource(run.api, run.pod, confirming) } catch (error) {
          const detail = run.pod.id + ' · ' + plain(error) + (error instanceof HostTerminationUnconfirmed ? ' · it may still bill; Terminate again once ' + run.api.label + ' answers' : ' · it may still bill · /llmhost → Machines I’m paying for → Terminate again')
          emit({ title: words.manage, words: detail })
          run.saved = { ok: false, words: detail }
          continue
        }
        closeHostTunnel(run.pod.id)
        const { configuredCompatEndpoints } = await import('../roads/openaicompat/compatAccounts.js')
        const { removeLlmHostProvider, tensorFoldUnregisterFailedNote } = await import('../llm-host/index.js')
        let unregisterNote = ''
        for (const endpoint of configuredCompatEndpoints()) {
          if (endpoint.hostPodId === run.pod.id || endpoint.name === run.record?.provider) {
            const removed = await removeLlmHostProvider(endpoint.name)
            if (removed.tensorFoldUnregisterError && !unregisterNote) unregisterNote = ' · ' + tensorFoldUnregisterFailedNote(removed.tensorFoldUnregisterError)
          }
        }
        let restoreNote = ''
        if (run.record) {
          const { restoreRentingSessionOutcome } = await import('./worker.js')
          const restored = await restoreRentingSessionOutcome(run.record)
          if (restored.state === 'failed') restoreNote = ' · this session stays on a model that is gone (' + restored.detail + ') — run /model ' + run.record.sessionModelBefore
        }
        removeHostRecord(run.pod.id)
        if (weightsChoice === 'delete' && volumeId) {
          const vastApi = vastClient()
          try { if (readKeptVolume(volumeId)?.kind === 'vast' && vastApi) await deleteVastKeptVolume(vastApi, volumeId); else await deleteKeptVolume(runpodOnly(run.api, 'Fast-load weights disks'), volumeId) } catch (error) {
            const detail = words.terminatedPod + ' · weights disk ' + volumeId + ' deletion is not verified and it may still bill. Machines I’m paying for → Delete. ' + String(error) + restoreNote + unregisterNote
            emit({ title: words.manage, words: detail, host: { id: run.pod.id, price: 0, startedAt: run.pod.createdAt, status: 'TERMINATED' } })
            return { ok: false, words: detail }
          }
        }
        const spent = hostSpendSoFar([{ status: 'RUNNING', cost: run.pod.cost, startedAt: run.pod.startedAt, createdAt: run.pod.createdAt }])
        const endedWords = (control ? control.terminate.ended + '.' : run.api.capabilities.managed ? vendorResourceWord(run.vendor) + ' terminated · no compute bills.' : words.terminatedPod.replace(/\.$/, '') + ' · ~$' + spent.toFixed(2) + ' + storage.') + restoreNote + unregisterNote
        emit({ title: words.manage, words: endedWords, host: { id: run.pod.id, managed: run.api.capabilities.managed, stateWords: run.api.stateWords?.({ status: 'TERMINATED', cost: run.pod.cost }).words, price: 0, startedAt: run.pod.createdAt, status: 'TERMINATED' } })
        return { ...(run.saved ?? { ok: true }), words: endedWords }
      }
      progress('stopping')
      try {
        await run.api.stop(run.pod.id)
        await pollUntil(
          async () => { run.pod = await confirming('pod', readSignal => run.api!.get(run.pod!.id, readSignal)); if (run.pod.status === 'EXITED') return true },
          pauseMs,
          120_000,
          () => { throw new Error('Stop requested but the pod has not stopped yet. It may still be billing compute.') },
          { signal },
        )
      } catch (error) {
        const detail = run.pod.id + ' · ' + plain(error) + ' · compute may still bill · /llmhost → Machines I’m paying for → Stop again or Terminate'
        emit({ title: words.manage, words: detail })
        run.saved = { ok: false, words: detail }
        continue
      }
      closeHostTunnel(run.pod.id)
      if (run.record) { run.record.status = run.pod.status; if (run.api.capabilities.managed) run.record.step = 'Paused · no compute bills'; writeHostRecord(run.record) }
      if (run.record) { const { tensorFoldPodFacts, tensorFoldPodHostName } = await import('./tensorfoldPod.js'); if (tensorFoldPodFacts(run.record, undefined) !== undefined) { const { forgetTensorFoldHost } = await import('../roads/local/tensorfoldHosts.js'); const podId = run.pod.id; await forgetTensorFoldHost(tensorFoldPodHostName(podId)).catch((error: unknown) => emit({ title: words.manage, words: podId + ' · stopped · its TensorFold host entry could not be removed (' + plain(error) + '), so this machine still lists it as a TensorFold host' })) } }
    }
  }
  return { stopped, question, connect, paidPods, paidCount, paidSummary, mark, finish }
}

function hostRoadWatches(run: HostRoadRun, { options, emit, signal, sessionId, runner }: HostRoadPorts, { baseFor, readVendor, clientFor }: ReturnType<typeof hostRoadReads>, { stopped, question, finish }: ReturnType<typeof hostRoadControls>) {
  const adoptRented = async (rented: HostRecord): Promise<LlmHostResult> => {
    run.vendor = rented.vendor ?? 'runpod'
    if (!vendorKey(run.vendor)) return { ok: true, words: rented.id + ' · rented by the stock watch on ' + vendorLabel(run.vendor) + ' · /llmhost → Machines I’m paying for' }
    run.key = vendorKey(run.vendor); run.api = clientFor(run.vendor)
    run.pod = await getHostResource(run.api, rented.id, signal); run.record = readHostRecord(rented.id)
    return finish()
  }
  const cancelWatch = async (watchId: string): Promise<LlmHostResult> => {
    const rentedBy = (): HostRecord | undefined => hostRecords().find(row => row.watchedFrom === watchId)
    let rented = rentedBy()
    if (!rented) { await stopHostSetup(watchId); rented = rentedBy() }
    if (rented) {
      emit({ title: words.paid, words: 'The stock watch already rented ' + rented.id + ' · billing has started' })
      return adoptRented(rented)
    }
    const creating = readHostRecord(watchId)?.creating
    removeHostRecord(watchId)
    const ended = creating ? 'Stock watch cancelled while creating ' + creating + ' · that machine may exist: /llmhost → Machines I’m paying for' : 'Stock watch cancelled · no machine was created.'
    emit({ title: words.paid, words: ended })
    return { ok: !creating, words: ended }
  }
  const finishWatch = async (watchId: string): Promise<LlmHostResult> => {
    for (;;) {
      const rented = hostRecords().find(row => row.watchedFrom === watchId)
      if (rented) return adoptRented(rented)
      const watch = readHostRecord(watchId)
      if (!watch || watch.jobState === 'stopped' || watch.jobState === 'failed') return { ok: watch?.jobState !== 'failed', words: watch?.error ?? 'Stock watch ended · no machine was created.' }
      const markWatch = (current: HostRecord): void => emit({ title: words.manage, words: current.step ?? 'watching for stock ≤ ' + price(current.maxPrice ?? current.price), host: { id: current.id, price: current.maxPrice ?? current.price, startedAt: current.startedAt, status: 'WATCHING', step: current.step } })
      markWatch(watch)
      const refresh = (): void => {
        const nextRented = hostRecords().find(row => row.watchedFrom === watchId)
        if (nextRented) { emit({ title: words.manage, words: 'Rented ' + nextRented.name + ' · setting up', host: { id: nextRented.id, price: nextRented.price, startedAt: nextRented.startedAt, status: nextRented.status, step: nextRented.step } }); return }
        const current = readHostRecord(watchId)
        if (current) markWatch(current)
      }
      const stopRefresh = subscribeHostRecords(refresh, refresh)
      let action: string | null
      try {
        action = await question({ step: 'watch-controls', title: words.manage, found: watch.name + ' · watching ≤ ' + price(watch.maxPrice ?? watch.price), willRun: '', rows: [{ value: 'cancel', label: 'Cancel · stop watching for stock' }, { value: 'close', label: 'Keep watching and close' }] })
      } finally { stopRefresh() }
      const rentedAfter = hostRecords().find(row => row.watchedFrom === watchId)
      if (rentedAfter) return adoptRented(rentedAfter)
      if (!action || action === 'close') return { ok: true, words: watch.id + ' · watching for stock ≤ ' + price(watch.maxPrice ?? watch.price) + ' · /llmhost → Machines I’m paying for → Cancel' }
      if (action === 'cancel') return cancelWatch(watchId)
    }
  }
  const watchRoad = async (watchRecipe: HostRecipe, watchVendors: HostVendorId[], budget?: number): Promise<LlmHostResult | 'models'> => {
    const chosenModel = modelTitle(watchRecipe)
    const watching = activeWatches().find(row => watchModel(row) === chosenModel)
    if (watching) { emit({ title: words.paid, words: 'A stock watch for ' + chosenModel + ' is already running · ' + watching.id }); return finishWatch(watching.id) }
    const connected = watchVendors.filter(id => vendorKey(id))
    if (!connected.length) return { ok: false, words: 'No connected provider to watch. Connect one from the model screen first; nothing was rented.' }
    const watchVolume = connected.length === 1 && connected[0] === 'vast' ? vastKeptVolumes().find(row => row.state === 'kept' && row.model === watchRecipe.model && row.include === (watchRecipe.include ?? '')) : undefined
    if (watchVolume) await readVendor('vast', () => clientFor('vast').offers(signal), 'stock').catch(passedOverAs(undefined))
    const shapes = connected.flatMap(id => clientFor(id).shapes().filter(row => modelTitle(row.recipe) === chosenModel && (!watchVolume || row.machineId === watchVolume.machineId)).map(row => ({ vendor: id, row }))).sort((a, b) => a.row.price - b.row.price)
    const watchScope = watchVolume ? 'Watch only Vast.ai machine ' + watchVolume.machineId + ', where your volume keeps the weights; other machines are not rented. The volume bills ' + vastVolumeBilling(watchVolume) + '. ' : ''
    const knownShape = shapes[0]
    const cataloguePrice = knownShape?.row.price
    const catalogueWords = cataloguePrice === undefined ? 'no catalogue price now' : 'catalogue ' + price(cataloguePrice) + (connected.length > 1 && knownShape ? ' at ' + vendorLabel(knownShape.vendor) : '')
    const providers = connected.map(vendorLabel).join(', ')
    const watchContext = (): WeightsSourceContext => {
      const runpodVolume = connected.includes('runpod') ? runpodKeptVolumes().find(row => matchesVolume(row, watchRecipe) && row.state !== 'gone') : undefined
      const volume = watchVolume ?? runpodVolume
      return { recipe: watchRecipe, vendor: connected.find(id => id !== 'huggingface') ?? connected[0]!, managed: connected.every(id => clientFor(id).capabilities.managed), volume, ...(volume ? {} : { volumeReason: 'no kept volume for this model on the watched providers · /llmhost → Bank → m mirrors to one' }), remembered: watchSource?.kind === 'private-repo' ? watchSource.repo : undefined }
    }
    let watchSource: WeightsSource | undefined
    let ceiling = cataloguePrice
    for (;;) {
      const ctx = (watchRecipe as HostRecipe & { contextPerSlot?: number }).contextPerSlot ?? watchRecipe.context
      const context = watchContext()
      watchSource ??= weightsSourceDefault(context)
      const confirmWatch = await question({ step: 'rent-confirm', lines: hostPriceLines(watchRecipe, ceiling), title: words.rentalConfirm, found: watchRecipe.label + ' · ' + shape(watchRecipe) + ' · ' + (shapes.length ? 'watch for stock' : 'no stock now') + ' · ' + (ceiling === undefined ? catalogueWords + ' · set a price ceiling' : 'ceiling ' + price(ceiling) + ' (' + catalogueWords + ')' + (budget ? ' · ~' + (budget / ceiling).toFixed(1) + 'h for $' + budget : '')) + (connected.length > 1 ? ' · ' + providers : ''), willRun: watchScope + (ctx ? ctx.toLocaleString('en-US') + ' context · ' : '') + watchRecipe.diskGb + ' GB disk extra. Rents automatically at or below the ceiling; storage bills separately. Stops after 12 hours or on Cancel.', rows: [...(ceiling === undefined ? [] : [{ value: 'watch', label: words.watchConfirm + ' (' + price(ceiling) + ')' }]), { value: 'ceiling', label: cataloguePrice === undefined ? 'Set a price ceiling' : 'Set a lower price ceiling (catalogue ' + price(cataloguePrice) + ')' }, { value: WEIGHTS_SOURCE_ROW, label: 'Weights: ' + weightsSourceWords(watchSource, watchRecipe, context.volume) + ' — change' }, { value: 'models', label: 'Choose another model' }, { value: 'cancel', label: words.cancel }] })
      if (!confirmWatch || confirmWatch === 'cancel' || signal.aborted) return stopped()
      if (confirmWatch === 'models') return 'models'
      if (confirmWatch === WEIGHTS_SOURCE_ROW) {
        const picked = await chooseWeightsSource(context, watchSource, question, emit, signal)
        if (signal.aborted) return stopped()
        if (picked) watchSource = picked
        continue
      }
      if (confirmWatch === 'ceiling') {
        const entered = await question({ step: 'watch-ceiling', title: 'Price ceiling in USD/hr', found: watchRecipe.label + ' · ' + shape(watchRecipe) + ' · ' + (cataloguePrice === undefined ? catalogueWords : 'last known catalogue price ' + price(cataloguePrice)), willRun: 'Rent only when a fitting shape has stock at or under this hourly price' + (watchRecipe.count > 1 ? ' for all ' + watchRecipe.count * (watchRecipe.nodes ?? 1) + ' GPUs' : '') + (connected.length > 1 ? ' at any of ' + providers : '') + '.', initial: ceiling?.toFixed(2) ?? '' })
        if (entered === null) return stopped()
        const next = entered.trim() ? Number(entered) : cataloguePrice
        if (next === undefined || !Number.isFinite(next) || next <= 0 || cataloguePrice !== undefined && cents(next) > cents(cataloguePrice)) { emit({ title: words.rentalConfirm, words: cataloguePrice === undefined ? 'Enter a positive hourly ceiling.' : 'Enter a positive hourly ceiling at or under ' + price(cataloguePrice) + '.' }); continue }
        ceiling = next
        continue
      }
      if (confirmWatch === 'watch' && ceiling !== undefined) {
        if (!options.startJob) await requireHostJobOwner()
        const needsSsh = connected.some(id => !clientFor(id).capabilities.managed)
        if (needsSsh) emit({ title: words.publicKey, words: '' })
        const sshKey = needsSsh ? await ensureHostKey(runner, signal) : undefined
        signal.throwIfAborted()
        const id = 'watch-' + randomUUID().slice(0, 12)
        run.record = queueHostWatch({ id, name: watchRecipe.label, recipe: watchRecipe.id, price: ceiling, maxPrice: ceiling, watchVendors: connected, weightsSource: watchSource, ...(options.pauseMs ? { pollIntervalMs: options.pauseMs } : {}), startedAt: new Date().toISOString(), status: 'WATCHING', sessionId, workspace: process.cwd(), sshKey: sshKey?.path, ...(baseFor('runpod') ? { apiBaseUrl: baseFor('runpod') } : {}) })
        if (run.record.id !== id) emit({ title: words.paid, words: 'A stock watch for ' + chosenModel + ' is already running · ' + run.record.id })
        else options.startJob?.(run.record)
        return finishWatch(run.record.id)
      }
    }
  }
  return { cancelWatch, watchRoad }
}

export const runHostedModel = createHostRoad()
