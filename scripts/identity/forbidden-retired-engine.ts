import { join } from 'node:path'

export const RETIRED_ENGINE_SPELLINGS = ['tensorfold', 'MERCURY_LOCAL_NEXT_TURN_PREFILL', '_mercury-tf._tcp', 'TF_DRAIN_S'] as const
export const RETIRED_ENGINE_COMMAND = 'tensorfold'
export const RETIRED_ENGINE_FLAG = '--tensorfold-adapter'
export const RETIRED_ENGINE_PROBE_KIND = 'tensorfold'
export const RETIRED_ENGINE_MODEL = 'local/qwen3.8-27b'
export const RETIRED_ENGINE_ENV = { MERCURY_LOCAL_NEXT_TURN_PREFILL: '0', MERCURY_TENSORFOLD_SERVICE_TYPE: '_mercury-tf._tcp' } as const

export const RETIRED_ENGINE_POD_RECIPE = {
  id: 'tensorfold-qwen38-27b-rtx-5090',
  label: 'Qwen3.8 27B on TensorFold · MLX 4-bit',
  model: 'TensorFold/Qwen3.8-27B-MLX-4bit',
  gpu: 'RTX 5090',
  count: 1,
  vramGb: 32,
  diskGb: 80,
  weightsGb: 16.081520999,
  image: 'nvidia/cuda:13.0.3-base-ubuntu24.04@sha256:7c7413a56200486f71f181cad9310f6fd31b6bb21816ade15fc9c1e1e927a5c1',
  cuda: '13.0',
  flags: ['--name', 'qwen3.8-27b', '--context', '131072'],
  source: 'https://github.com/ashhart/TensorFold/blob/main/docs/recipes/qwen-3.8.md',
  verification: 'TensorFold 1.2.2 for CUDA · RTX 5090 · 128k window',
  verified: { by: 'documented', on: '2026-11-04', note: 'TensorFold 1.2.2 for CUDA · RTX 5090 · 128k window', source: 'https://github.com/ashhart/TensorFold/blob/main/docs/recipes/qwen-3.8.md' },
  efforts: { levels: ['low', 'medium', 'high', 'xhigh', 'max'], verified: { by: 'documented', on: '2026-11-04', note: 'reasoning_effort none through max', source: 'https://github.com/ashhart/TensorFold/blob/main/docs/api.md' } },
  context: 131072,
  contextPerSlot: 131072,
  engine: 'tensorfold',
  imageSource: 'https://hub.docker.com/layers/nvidia/cuda/13.0.3-base-ubuntu24.04/images/sha256-7c7413a56200486f71f181cad9310f6fd31b6bb21816ade15fc9c1e1e927a5c1',
} as const

export function earlierPodRecord(id: string, startedAt: string, price: number): Record<string, unknown> {
  return { vendor: 'runpod', id, name: 'mercury-' + id, recipe: RETIRED_ENGINE_POD_RECIPE.id, recipeRow: RETIRED_ENGINE_POD_RECIPE, price, startedAt, status: 'RUNNING', jobKind: 'setup', jobState: 'ready', step: 'ready', provider: 'pod-' + id, target: { host: '203.0.113.7', user: 'root', port: 22017 } }
}

export function earlierHomeFiles(pod: string): Record<string, string> {
  const host = { name: 'pod-' + pod, baseUrl: 'http://127.0.0.1:9', origin: 'pod', keyRef: 'pod-' + pod, serving: 'qwen3.8-27b', version: '1.2.2', chip: 'RTX 5090', window: 131072 }
  const served = { repo: RETIRED_ENGINE_POD_RECIPE.model, name: 'qwen3.8-27b', port: 8080, window: 131072, pid: 4242, startedAt: '2026-12-01T09:00:00.000Z' }
  const box = { name: 'pod-' + pod, kind: 'ssh', target: { host: '203.0.113.7', user: 'root', port: 22017 }, os: 'linux', arch: 'x86_64', home: '/root', memoryGb: 32, unifiedMemory: false, gpus: [{ name: 'NVIDIA GeForce RTX 5090', memory: 32 }], engines: [{ kind: 'tensorfold', path: '/workspace/mercury-host/' + RETIRED_ENGINE_POD_RECIPE.id + '/tensorfold-1.2.2-linux-x86_64/bin/tensorfold-native', version: '1.2.2', port: 8080 }], bankPaths: [], discoveredAt: '2026-12-01T09:00:00.000Z' }
  return {
    'local-setup/tensorfold-hosts.json': JSON.stringify({ version: 1, hosts: [host], ports: [8080], windows: { 'tensorfold/qwen3.8-27b-mlx-4bit': 131072 } }) + '\n',
    'local-setup/tensorfold/api-key': 'tf-local-fixture-key\n',
    'tensorfold/served.json': JSON.stringify(served) + '\n',
    'tensorfold/helper.json': 'null\n',
    ['host/tensorfold/' + pod + '.key']: 'tf-pod-fixture-key\n',
    ['host/boxes/pod-' + pod + '.json']: JSON.stringify(box) + '\n',
  }
}

export function earlierBankEntry(folder: string): { key: string; entry: Record<string, unknown> } {
  return { key: RETIRED_ENGINE_POD_RECIPE.model + '\n', entry: { path: join(folder, RETIRED_ENGINE_POD_RECIPE.model.replace('/', '--')), bytes: 16081520999, verifiedAt: '2026-12-01T09:00:00.000Z', check: 'download', recipeRow: RETIRED_ENGINE_POD_RECIPE } }
}
