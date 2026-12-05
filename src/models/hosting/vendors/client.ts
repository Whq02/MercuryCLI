import { readStoredRunpodApiKey, readStoredVastApiKey, readStoredLambdaApiKey, writeStoredRunpodApiKey, writeStoredVastApiKey, writeStoredLambdaApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { readStoredHyperstackApiKey, writeStoredHyperstackApiKey, readStoredVerdaApiKey, writeStoredVerdaApiKey, readStoredDigitaloceanApiKey, writeStoredDigitaloceanApiKey, readStoredModalToken, writeStoredModalToken } from '../../sign-in/account-ledger/providerSecrets.js'
import { HyperstackClient, HYPERSTACK_STORAGE_NOTICE, HYPERSTACK_KEY_NOTICE } from './hyperstack.js'
import { VerdaClient, VERDA_STORAGE_NOTICE, VERDA_KEY_NOTICE } from './verda.js'
import { DigitalOceanClient, DIGITALOCEAN_STORAGE_NOTICE, DIGITALOCEAN_KEY_NOTICE } from './digitalocean.js'
import { ModalClient, MODAL_KEY_NOTICE, MODAL_STORAGE_NOTICE, modalSetup, modalToken } from './modal.js'
import { RunpodClient } from '../runpod.js'
import type { HostRecord } from '../store.js'
import { HOST_VENDOR_INFO, runpodVendor, type HostVendor, type HostVendorSetup } from './vendor.js'
import { VastClient, VAST_STORAGE_NOTICE, VAST_KEY_NOTICE } from './vast.js'
import { LambdaClient, LAMBDA_STORAGE_NOTICE, LAMBDA_KEY_NOTICE } from './lambda.js'
import { HuggingfaceClient, HF_ENDPOINTS_STORAGE_NOTICE, HF_ENDPOINTS_KEY_NOTICE } from './huggingface.js'
import { resolveHuggingfaceApiKey } from '../../roads/huggingface/huggingfaceAccounts.js'
import { hostHuggingfaceCredential, hostHuggingfaceDispatchCredential } from '../jobCredentials.js'
import { runpodClients } from './runpodOnly.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
export { runpodOnly } from './runpodOnly.js'

export type HostVendorId = HostVendor['vendor']
export const HOST_VENDORS: readonly HostVendorId[] = ['runpod', 'vast', 'lambda', 'huggingface', 'hyperstack', 'verda', 'digitalocean', 'modal']
export const vendorLabel = (vendor: HostVendorId): string => HOST_VENDOR_INFO[vendor].label
export const vendorResourceWord = (vendor: HostVendorId): string => HOST_VENDOR_INFO[vendor].resourceWord
export const vendorNoneWords = (vendor: HostVendorId): string => HOST_VENDOR_INFO[vendor].none ?? 'none'
export const vendorKey = (vendor: HostVendorId): string | undefined => vendor === 'huggingface' ? resolveHuggingfaceApiKey()?.key : ({ runpod: readStoredRunpodApiKey, vast: readStoredVastApiKey, lambda: readStoredLambdaApiKey, hyperstack: readStoredHyperstackApiKey, verda: readStoredVerdaApiKey, digitalocean: readStoredDigitaloceanApiKey, modal: readStoredModalToken })[vendor]()
export const saveVendorKey = (vendor: HostVendorId, key: string | null): void => {
  if (vendor === 'huggingface') throw new Error('Hugging Face uses the existing /logins huggingface sign-in.')
  if (vendor === 'modal' && key?.trim()) { writeStoredModalToken(modalToken(key)); return }
  ;({ runpod: writeStoredRunpodApiKey, vast: writeStoredVastApiKey, lambda: writeStoredLambdaApiKey, hyperstack: writeStoredHyperstackApiKey, verda: writeStoredVerdaApiKey, digitalocean: writeStoredDigitaloceanApiKey, modal: writeStoredModalToken })[vendor](key)
}
export const vendorStorage = (vendor: HostVendorId): string => vendor === 'modal' ? MODAL_STORAGE_NOTICE : vendor === 'hyperstack' ? HYPERSTACK_STORAGE_NOTICE : vendor === 'verda' ? VERDA_STORAGE_NOTICE : vendor === 'digitalocean' ? DIGITALOCEAN_STORAGE_NOTICE : vendor === 'huggingface' ? HF_ENDPOINTS_STORAGE_NOTICE : vendor === 'vast' ? VAST_STORAGE_NOTICE : vendor === 'lambda' ? LAMBDA_STORAGE_NOTICE : 'Stop keeps the volume disk and its storage bill; terminate deletes the pod’s volume disk. Attached weights disks bill separately.'
const VENDOR_SETUPS: Partial<Record<HostVendorId, (signal: AbortSignal) => Promise<HostVendorSetup | undefined>>> = { modal: modalSetup }
export const vendorSetup = (vendor: HostVendorId, signal: AbortSignal): Promise<HostVendorSetup | undefined> => VENDOR_SETUPS[vendor]?.(signal) ?? Promise.resolve(undefined)
export const vendorKeyNotice = (vendor: HostVendorId): string => vendor === 'modal' ? MODAL_KEY_NOTICE : vendor === 'hyperstack' ? HYPERSTACK_KEY_NOTICE : vendor === 'verda' ? VERDA_KEY_NOTICE : vendor === 'digitalocean' ? DIGITALOCEAN_KEY_NOTICE : vendor === 'huggingface' ? HF_ENDPOINTS_KEY_NOTICE : vendor === 'vast' ? VAST_KEY_NOTICE : vendor === 'lambda' ? LAMBDA_KEY_NOTICE : 'Mercury’s SSH key is added to this pod only, never to your Runpod account.'
const savedRecordKey = (record: Pick<HostRecord, 'vendor' | 'apiBaseUrl' | 'id' | 'huggingfaceCredential'>, vendor: HostVendorId): string | undefined => {
  if (vendor !== 'huggingface') return vendorKey(vendor)
  try { return hostHuggingfaceCredential(record)?.key } catch (error) { passedOver(error); return undefined }
}
export function vendorClient(record: Pick<HostRecord, 'vendor' | 'apiBaseUrl' | 'id' | 'huggingfaceCredential'> | HostVendorId = 'runpod', options: { key?: string; apiBaseUrl?: string } = {}): HostVendor {
  const vendor = typeof record === 'string' ? record : record.vendor ?? 'runpod'
  const key = options.key ?? (typeof record === 'string' ? vendorKey(vendor) : vendor === 'huggingface' ? hostHuggingfaceCredential(record)?.key : vendorKey(vendor))
  if (!key) throw new Error('The saved ' + vendorLabel(vendor) + ' key is unavailable. Connect ' + vendorLabel(vendor) + ' from /llmhost.')
  const base = options.apiBaseUrl ?? (typeof record === 'string' ? undefined : record.apiBaseUrl)
  if (vendor === 'vast') return new VastClient(key, base)
  if (vendor === 'lambda') return new LambdaClient(key, base)
  if (vendor === 'hyperstack') return new HyperstackClient(key, base)
  if (vendor === 'verda') return new VerdaClient(key, base)
  if (vendor === 'digitalocean') return new DigitalOceanClient(key, base)
  if (vendor === 'modal') return new ModalClient(key)
  if (vendor === 'huggingface') {
    const saved = options.key ? (typeof record === 'string' ? vendorKey(vendor) : savedRecordKey(record, vendor)) : key
    return new HuggingfaceClient(key, base, {}, !options.key || options.key === saved ? refresh => hostHuggingfaceDispatchCredential(typeof record === 'string' ? undefined : record, refresh) : undefined)
  }
  const raw = new RunpodClient(key, base)
  const client = runpodVendor(raw)
  runpodClients.set(client, raw)
  return client
}
