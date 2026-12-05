import type { RunpodClient } from '../runpod.js'
import type { HostReadOnly } from '../retry.js'
import type { HostRecord } from '../store.js'

export type { HostOffer, HostPod } from '../runpod.js'
type HostKeyJoin = { readonly key: string } | { readonly kept: string; readonly words: string }
type HostVendorInfo = { readonly label: string; readonly keyHelp: string; readonly keyWord: string; readonly resourceWord: string; readonly heading?: string; readonly joinKey?: (paste: string, kept: string | undefined) => HostKeyJoin }
export const HOST_VENDOR_INFO: Readonly<Record<'runpod' | 'vast' | 'lambda' | 'huggingface' | 'hyperstack' | 'verda' | 'digitalocean', HostVendorInfo>> = {
  runpod: { label: 'Runpod', keyHelp: 'Create a Runpod API key at https://console.runpod.io/user/credentials (Credentials → API Keys).', keyWord: 'API key', resourceWord: 'Runpod pod' },
  vast: { label: 'Vast.ai', keyHelp: 'Create a Vast.ai API key at https://cloud.vast.ai/manage-keys/.', keyWord: 'API key', resourceWord: 'Vast.ai instance' },
  lambda: { label: 'Lambda', keyHelp: 'Create a Lambda Cloud API key at https://cloud.lambda.ai/api-keys.', keyWord: 'API key', resourceWord: 'Lambda instance' },
  huggingface: { label: 'Hugging Face', keyHelp: 'Use the Hugging Face account saved by /logins huggingface, with Inference Endpoints management permission.', keyWord: 'API key', resourceWord: 'HF endpoint' },
  hyperstack: { label: 'Hyperstack', keyHelp: 'Create a key at https://console.hyperstack.cloud/api-keys.', keyWord: 'API key', resourceWord: 'Hyperstack instance' },
  verda: { label: 'Verda', keyHelp: 'API Credentials at https://console.verda.com · paste Client ID:Client Secret.', keyWord: 'API key', resourceWord: 'Verda instance' },
  digitalocean: { label: 'DigitalOcean', keyHelp: 'Create a token at https://cloud.digitalocean.com/account/api/tokens with Droplet, size, image, region and SSH-key access.', keyWord: 'API key', resourceWord: 'DigitalOcean instance' },
}
export interface HostSpend { readonly usd: number; readonly through: string }
export interface HostKeptVolume { readonly name: string; readonly model?: string; readonly bytes: number; readonly createdAt: string }
export interface HostVendorSetup { readonly words: string; run(signal: AbortSignal, mark: (words: string) => void): Promise<void> }
export interface HostVendor extends Pick<RunpodClient, 'offers' | 'watchOffer' | 'create' | 'pods' | 'get' | 'stop' | 'logs' | 'rateLimitPolicy' | 'shapes'> {
  terminate(id: string, readOnly?: HostReadOnly): Promise<void>
  readonly vendor: keyof typeof HOST_VENDOR_INFO
  readonly label: string
  readonly keyHelp: string
  readonly capabilities: { readonly stop: boolean; readonly dataCenters: boolean; readonly persistentDisk: 'volume' | 'root' | 'filesystem' | 'none'; readonly managed?: boolean; readonly vm?: boolean; readonly sleeps?: boolean }
  checkKey?(signal: AbortSignal): Promise<void>
  managedEndpoint?(id: string, signal?: AbortSignal): Promise<{ pod: import('../runpod.js').HostPod; baseUrl?: string }>
  endpointKey?(record: HostRecord): Promise<string | undefined>
  endpointAnswers?(baseUrl: string, key: string | undefined, signal: AbortSignal): Promise<{ ok: boolean; why: string }>
  spend?(id: string, signal?: AbortSignal): Promise<HostSpend | undefined>
  priceLines?(price: number): string[]
  stateWords?(pod: Pick<import('../runpod.js').HostPod, 'status' | 'cost'>): { readonly state: string; readonly words: string }
  controlWords?(pod: Pick<import('../runpod.js').HostPod, 'id' | 'status' | 'cost'>): { readonly close: string; readonly wake: { readonly row: string; readonly title: string; readonly words: string; readonly confirm: string } }
  keptVolumes?(signal?: AbortSignal): Promise<HostKeptVolume[]>
  deleteKeptVolume?(name: string, signal?: AbortSignal): Promise<void>
  resume?(id: string): Promise<import('../runpod.js').HostPod>
  offersNote(): string
}

export function runpodVendor(client: RunpodClient): HostVendor {
  return {
    vendor: 'runpod', label: HOST_VENDOR_INFO.runpod.label, keyHelp: HOST_VENDOR_INFO.runpod.keyHelp,
    capabilities: { stop: true, dataCenters: true, persistentDisk: 'volume' },
    offers: client.offers.bind(client), watchOffer: client.watchOffer.bind(client), create: client.create.bind(client),
    pods: client.pods.bind(client), get: client.get.bind(client), stop: client.stop.bind(client), terminate: client.terminate.bind(client),
    logs: client.logs.bind(client), rateLimitPolicy: client.rateLimitPolicy.bind(client), shapes: client.shapes.bind(client), offersNote: () => '',
  }
}
