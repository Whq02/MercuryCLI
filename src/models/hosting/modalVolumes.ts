import type { LlmHostResult, LlmHostRoad } from '../llm-host/index.js'
import { bytesWords } from './bank.js'
import { MODAL_VOLUME_PRICE, modalVolumeUseWords, type ModalClient } from './vendors/modal.js'
import type { HostKeptVolume } from './vendors/vendor.js'

type Ask = Parameters<LlmHostRoad>[0]
type Emit = Parameters<LlmHostRoad>[1]
export const MODAL_VOLUME_ROW = 'modalvolume:'

const volumeWords = (volume: HostKeptVolume): string => [volume.name, ...(volume.model ? [volume.model] : []), bytesWords(volume.bytes), MODAL_VOLUME_PRICE].join(' · ')

export async function listModalVolumes(api: ModalClient, signal: AbortSignal): Promise<{ value: string; label: string }[]> {
  const [volumes, use] = await Promise.all([api.keptVolumes(signal), api.volumeUse(signal)])
  return volumes.map(volume => ({ value: MODAL_VOLUME_ROW + volume.name, label: 'Modal Volume ' + volumeWords(volume) + ' · weights' + modalVolumeUseWords(use, volume.name).row }))
}

export async function modalVolumeDeleteDoor(api: ModalClient, name: string, ask: Ask, signal: AbortSignal, emit?: Emit): Promise<LlmHostResult> {
  const [volumes, use] = await Promise.all([api.keptVolumes(signal), api.volumeUse(signal)])
  const volume = volumes.find(row => row.name === name)
  if (!volume) return { ok: true, words: 'The Modal Volume is gone. The next rental downloads the weights again.' }
  const { refusal } = modalVolumeUseWords(use, name)
  if (refusal) return { ok: false, words: refusal }
  const choice = await ask({ step: 'volume-delete', title: 'Delete Modal Volume?', found: volumeWords(volume), willRun: 'The weights are gone after deletion; the next rental downloads them again. Modal may still bill the deleted data for up to four days.', rows: [{ value: 'delete', label: 'Confirm Delete Modal Volume' }, { value: 'cancel', label: 'Cancel' }] })
  if (choice !== 'delete' || signal.aborted) return { ok: true, words: 'Kept the Modal Volume. It bills ' + MODAL_VOLUME_PRICE + ' until deleted.' }
  emit?.({ title: 'Delete Modal Volume', words: name + ' · deleting · waiting for Modal to drop it from the volume list' })
  try { await api.deleteKeptVolume(name, signal) } catch (error) { return { ok: false, words: error instanceof Error ? error.message : String(error) } }
  return { ok: true, words: 'Modal Volume deleted · verified absent from the volume list · Modal may still bill its data for up to four days · the next rental downloads the weights again.' }
}
