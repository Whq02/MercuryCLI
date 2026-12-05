import './loopbackOnly.ts'
import assert from 'node:assert/strict'
import { pinSourceRef, waitFor } from '../lib/settingsPopupHarness.ts'
import { hostListRow, hostListSettled, unsettled } from './hostList.ts'
import { llmhostFixture } from '../providers/lib/llmhostFixture.ts'
import { runpodFixture, fakeSshRunner } from './runpodFixture.mjs'

pinSourceRef()
if (!process.env.MERCURY_CONFIG_DIR) throw new Error('A scratch MERCURY_CONFIG_DIR is required')
const f = await llmhostFixture()
const rp = await runpodFixture()
let ssh: ReturnType<typeof fakeSshRunner> | undefined
let checks = 0
try {
  const { createHostRoad } = await import('../../src/models/hosting/index.ts')
  const { hostRunner } = await import('../../src/models/hosting/ssh.ts')
  const { runHostJob } = await import('../../src/models/hosting/worker.ts')
  const { queueHostSetup } = await import('../../src/models/hosting/jobs.ts')
  const { hostRecords, readHostRecord, removeHostRecord } = await import('../../src/models/hosting/store.ts')
  const { vendorClient, saveVendorKey } = await import('../../src/models/hosting/vendors/client.ts')
  const { configuredCompatEndpoints } = await import('../../src/models/roads/openaicompat/compatAccounts.ts')
  const { namedCompatModelOptions } = await import('../../src/models/roads/openaicompat/compatCatalogue.ts')
  saveVendorKey('runpod', rp.key)
  const api = vendorClient('runpod', { key: rp.key, apiBaseUrl: rp.baseUrl })
  ssh = fakeSshRunner(f.baseUrl, hostRunner)
  const road = createHostRoad({ apiBaseUrl: rp.baseUrl, runner: ssh.runner, pauseMs: 1 })
  const check = (name: string, truth: unknown): void => { assert.ok(truth, name); checks++; console.log('PASS ' + name) }
  const offer = (await api.offers(new AbortController().signal)).find(row => row.recipe.id === 'qwen38-27b-rtx-pro-6000')!
  const create = async () => {
    const pod = await api.create(offer, 'ssh-ed25519 fixture', 'cleanup-reading')
    const record = queueHostSetup({ id: pod.id, vendor: 'runpod', name: pod.name, recipe: offer.recipe.id, price: pod.cost, startedAt: pod.createdAt, status: pod.status, apiBaseUrl: rp.baseUrl })
    await runHostJob(record.id, record.generation!, { runner: ssh!.runner, pauseMs: 5, timeoutMs: 3000, keepAlive: false })
    const ready = readHostRecord(record.id)!
    assert.equal(ready.jobState, 'ready', ready.error)
    assert.ok(configuredCompatEndpoints().some(row => row.name === ready.provider && row.hostPodId === pod.id), `ready host job did not register compat endpoint for provider=${ready.provider} pod=${pod.id}; check runHostJob`)
    return ready
  }
  const gone = (id: string, provider: string | undefined): boolean => !readHostRecord(id) && !configuredCompatEndpoints().some(row => row.hostPodId === id || row.name === provider) && !namedCompatModelOptions().some(row => row.value.startsWith('compat/' + provider + '/'))
  for (const loseRecord of [false, true]) {
    const record = await create()
    if (loseRecord) removeHostRecord(record.id)
    let billed = false
    const result = await road(async q => {
      if (q.step === 'door-models') { if (!hostListSettled(q.list)) return unsettled(); billed = hostListRow(q.list, 'pod:' + record.id) !== undefined && q.list.groups.find(group => group.id === 'host:running')!.status.startsWith('1 model'); return 'pods' }
      if (q.step === 'paid-pods') { assert.ok(q.rows?.some(row => row.value === record.id && row.label.includes(record.id)), `paid-pods rows missing live pod ${record.id} (loseRecord=${loseRecord}); check paid-pods listing`); return record.id }
      if (q.step === 'pod-controls' || q.step === 'pod-confirm') return 'terminate'
      return null
    }, () => {}, new AbortController().signal)
    check('RUNNING names the live billed pod' + (loseRecord ? ' without a local record' : ''), billed)
    check('termination verifies absence and removes its provider' + (loseRecord ? ' without a local record' : ''), result.ok && !rp.state.pods.has(record.id) && gone(record.id, record.provider))
  }
  for (const loseRecord of [false, true]) {
    const record = await create()
    if (loseRecord) removeHostRecord(record.id)
    await api.terminate(record.id)
    let count = false
    await road(async q => { if (q.step !== 'door-models') return null; if (!hostListSettled(q.list)) return unsettled(); count = !q.list.groups.some(group => group.id === 'host:running'); await waitFor(() => gone(record.id, record.provider), 5000); return null }, () => {}, new AbortController().signal)
    check('reopening after vendor-side termination removes the ghost endpoint' + (loseRecord ? ' without a local record' : ''), count && gone(record.id, record.provider))
  }
  check('cleanup leaves no fixture pods or local records', rp.state.pods.size === 0 && hostRecords().length === 0)
  console.log('HOST CLEANUP GREEN · ' + checks + ' checks; live-shaped REST and reply fixtures, zero paid calls')
} finally { ssh?.close(); await rp.close(); f.close() }
