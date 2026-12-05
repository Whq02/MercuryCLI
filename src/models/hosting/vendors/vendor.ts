import type { RunpodClient } from '../runpod.js'
import type { HostReadOnly } from '../retry.js'
import type { HostRecord } from '../store.js'

export type { HostOffer, HostPod } from '../runpod.js'
type HostVendorInfo = { readonly label: string; readonly keyHelp: string; readonly keyWord: string; readonly resourceWord: string }
export const HOST_VENDOR_INFO: Readonly<Record<'runpod' | 'vast' | 'lambda' | 'huggingface' | 'hyperstack' | 'verda' | 'digitalocean' | 'modal', HostVendorInfo>> = {
  runpod: { label: 'Runpod', keyHelp: 'Create a Runpod API key at https://console.runpod.io/user/credentials (Credentials → API Keys).', keyWord: 'API key', resourceWord: 'Runpod pod' },
  vast: { label: 'Vast.ai', keyHelp: 'Create a Vast.ai API key at https://cloud.vast.ai/manage-keys/.', keyWord: 'API key', resourceWord: 'Vast.ai instance' },
  lambda: { label: 'Lambda', keyHelp: 'Create a Lambda Cloud API key at https://cloud.lambda.ai/api-keys.', keyWord: 'API key', resourceWord: 'Lambda instance' },
  huggingface: { label: 'Hugging Face', keyHelp: 'Use the Hugging Face account saved by /logins huggingface, with Inference Endpoints management permission.', keyWord: 'API key', resourceWord: 'HF endpoint' },
  hyperstack: { label: 'Hyperstack', keyHelp: 'Create a key at https://console.hyperstack.cloud/api-keys.', keyWord: 'API key', resourceWord: 'Hyperstack instance' },
  verda: { label: 'Verda', keyHelp: 'API Credentials at https://console.verda.com · paste Client ID:Client Secret.', keyWord: 'API key', resourceWord: 'Verda instance' },
  digitalocean: { label: 'DigitalOcean', keyHelp: 'Create a token at https://cloud.digitalocean.com/account/api/tokens with Droplet, size, image, region and SSH-key access.', keyWord: 'API key', resourceWord: 'DigitalOcean instance' },
  modal: { label: 'Modal', keyHelp: 'Create a token at https://modal.com/settings/tokens. Paste its ID (ak-…) and secret (as-…) together; Modal shows the secret once. Attaching installs Modal’s own tool (modal 1.7.0) into Mercury’s folder with your Python 3.11 to 3.15.', keyWord: 'token', resourceWord: 'Modal server' },
}
export interface HostSpend { readonly usd: number; readonly through: string }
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
