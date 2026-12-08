import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { readStoredModalToken } from '../../sign-in/account-ledger/providerSecrets.js'
import { modalComputeRate, runnerComputeSeconds } from '../costs.js'
import { ensureHostKey, type HostRunner } from '../ssh.js'
import { hostDirectory } from '../store.js'
import { ModalClient } from '../vendors/modal.js'
import modalSandboxAction from './modalSandbox.py' with { type: 'text' }
import type { RunnerRecord } from './lease.js'

const client = (runner: HostRunner) => {
  const token = readStoredModalToken()
  if (!token) throw new Error('Connect a Modal token in /llmhost before renting a sandbox.')
  return new ModalClient(token, {}, runner)
}

export async function rent(spec: Extract<import('./admission.js').RunnerSpec, { vendor: 'modal' }>, id: string, runner: HostRunner, signal: AbortSignal, beforeCreate: (price: number, seconds: number) => void) {
  const seconds = runnerComputeSeconds(spec.capUsd, modalComputeRate, spec.maxMs)
  const api = client(runner), key = await ensureHostKey(runner, signal)
  beforeCreate(modalComputeRate, seconds)
  const text = await api.sandboxControl(modalSandboxAction, ['open', id, spec.image, key.publicKey, String(seconds), String(Math.min(seconds, Math.ceil(spec.idleMs / 1000))), spec.cacheVolume ?? ''], signal)
  const reply = z.object({ id: z.string().regex(/^sb-[a-zA-Z0-9]+$/), host: z.string().regex(/^[A-Za-z0-9][a-zA-Z0-9.-]*$/), port: z.number().int().min(1).max(65535), pub: z.string().regex(/^ssh-ed25519 [A-Za-z0-9+/=]+(?: [^\r\n]+)?$/) })
  const row = reply.parse(JSON.parse(text.trim()))
  const dir = join(hostDirectory(), 'runner-keys'); mkdirSync(dir, { recursive: true, mode: 0o700 })
  const pinnedHostsFile = join(dir, id)
  writeFileSync(pinnedHostsFile, `${row.port === 22 ? row.host : '[' + row.host + ']:' + row.port} ${row.pub}\n`, { flag: 'wx', mode: 0o600 })
  return { vendor: 'modal' as const, resourceId: row.id, target: { host: row.host, user: 'root', key: key.path, port: row.port, pinnedHostsFile }, pricePerHour: modalComputeRate, seconds }
}
export async function endRental(record: RunnerRecord, runner: HostRunner): Promise<void> {
  if (record.vendor !== 'modal') throw new Error('Unknown rental provider: ' + record.vendor)
  await client(runner).sandboxControl(modalSandboxAction, ['end', record.resourceId ?? record.id], AbortSignal.timeout(120_000))
}
