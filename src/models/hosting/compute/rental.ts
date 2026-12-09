import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'
import { readStoredModalToken } from '../../sign-in/account-ledger/providerSecrets.js'
import { modalComputeRate, runnerComputeSeconds } from '../costs.js'
import { ensureHostKey, type HostRunner } from '../ssh.js'
import { hostDirectory } from '../store.js'
import { HostVendorHttpError } from '../vendors/http.js'
import { ModalClient, modalToken } from '../vendors/modal.js'
import modalSandboxAction from './modalSandbox.py' with { type: 'text' }
import type { RunnerRecord } from './lease.js'

export const MODAL_DEFAULT_IMAGE_RECIPE = 'debian-slim-3.12:git,openssh-server,ca-certificates,procps'
export const MODAL_DEFAULT_IMAGE_BUILD_ESTIMATE_SECONDS = 60

export type ModalRentSpec = {
  readonly vendor: 'modal'
  readonly image?: string
  readonly capUsd: number
  readonly maxMs: number
  readonly idleMs: number
  readonly cacheVolume?: string
}

export interface ModalDefaultImageCardFacts {
  readonly buildsDefaultImage: boolean
  readonly defaultImageBuildEstimateSeconds: number
  readonly defaultImageCountsAgainstLimit: boolean
  readonly cachedImageId?: string
}

export type ModalRentalProgress =
  | { readonly type: 'image-build-start'; readonly estimatedSeconds: number }
  | { readonly type: 'image-build-done'; readonly imageId: string; readonly elapsedMs: number }

export interface ModalRentOptions {
  readonly onProgress?: (event: ModalRentalProgress) => void
  readonly now?: () => number
}

const imageIdSchema = z.string().regex(/^im-[a-zA-Z0-9]+$/)
const cachedImageSchema = z.object({
  recipe: z.string(),
  tokenIdHash: z.string().regex(/^[0-9a-f]{64}$/),
  imageId: imageIdSchema,
  builtAt: z.string(),
})

const NO_MODAL_TOKEN = 'No Modal token is connected, so nothing was rented. In a Mercury session: /llmhost, MORE, Vendor keys, Connect Modal.'

function modalTokenIdHash(rawToken: string): string | undefined {
  try {
    const token = modalToken(rawToken)
    const id = token.slice(0, token.indexOf(':'))
    return id ? createHash('sha256').update(id).digest('hex') : undefined
  } catch {
    return undefined
  }
}

function defaultImageCachePath(): string {
  return join(hostDirectory(), 'modal-default-image.json')
}

export function readCachedModalDefaultImage(rawToken = readStoredModalToken()): string | undefined {
  if (!rawToken) return undefined
  const expectedHash = modalTokenIdHash(rawToken)
  if (!expectedHash) return undefined
  try {
    const parsed = cachedImageSchema.safeParse(JSON.parse(readFileSync(defaultImageCachePath(), 'utf8')))
    if (!parsed.success) return undefined
    if (parsed.data.recipe !== MODAL_DEFAULT_IMAGE_RECIPE || parsed.data.tokenIdHash !== expectedHash) return undefined
    return parsed.data.imageId
  } catch {
    return undefined
  }
}

function writeCachedModalDefaultImage(rawToken: string, imageId: string): void {
  const tokenIdHash = modalTokenIdHash(rawToken)
  if (!tokenIdHash) return
  const entry = {
    recipe: MODAL_DEFAULT_IMAGE_RECIPE,
    tokenIdHash,
    imageId: imageIdSchema.parse(imageId),
    builtAt: new Date().toISOString(),
  }
  publishAtomicSync(defaultImageCachePath(), JSON.stringify(entry) + '\n', { mode: 0o600 })
}

function forgetCachedModalDefaultImage(staleImageId?: string): void {
  const path = defaultImageCachePath()
  if (staleImageId !== undefined) {
    try {
      const parsed = cachedImageSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')))
      if (parsed.success && parsed.data.imageId !== staleImageId) return
    } catch {
      rmSync(path, { force: true })
      return
    }
  }
  rmSync(path, { force: true })
}

export function modalDefaultImageFacts(image?: string, rawToken = readStoredModalToken()): ModalDefaultImageCardFacts {
  if (image) {
    return { buildsDefaultImage: false, defaultImageBuildEstimateSeconds: 0, defaultImageCountsAgainstLimit: true }
  }
  const cachedImageId = readCachedModalDefaultImage(rawToken)
  if (cachedImageId) {
    return { buildsDefaultImage: false, defaultImageBuildEstimateSeconds: 0, defaultImageCountsAgainstLimit: true, cachedImageId }
  }
  return {
    buildsDefaultImage: true,
    defaultImageBuildEstimateSeconds: MODAL_DEFAULT_IMAGE_BUILD_ESTIMATE_SECONDS,
    defaultImageCountsAgainstLimit: true,
  }
}

const modalClient = (runner: HostRunner) => {
  const token = readStoredModalToken()
  if (!token) throw new Error(NO_MODAL_TOKEN)
  return { token, api: new ModalClient(token, {}, runner) }
}

const openReplySchema = z.object({
  id: z.string().regex(/^sb-[a-zA-Z0-9]+$/),
  host: z.string().regex(/^[A-Za-z0-9][a-zA-Z0-9.-]*$/),
  port: z.number().int().min(1).max(65535),
  pub: z.string().regex(/^ssh-ed25519 [A-Za-z0-9+/=]+(?: [^\r\n]+)?$/),
})

const ensureImageReplySchema = z.object({ id: imageIdSchema })

export async function rent(
  spec: ModalRentSpec,
  id: string,
  runner: HostRunner,
  signal: AbortSignal,
  beforeCreate: (price: number, seconds: number) => void,
  options: ModalRentOptions = {},
) {
  const totalSeconds = runnerComputeSeconds(spec.capUsd, modalComputeRate, spec.maxMs)
  const now = options.now ?? Date.now
  const startedMs = now()
  const remainingMs = () => Math.max(0, totalSeconds * 1000 - Math.max(0, now() - startedMs))
  const remainingSeconds = () => Math.floor(remainingMs() / 1000)
  const { token, api } = modalClient(runner)

  const ensureDefaultImage = async (): Promise<{ imageId: string; elapsedMs: number }> => {
    const leftMs = remainingMs()
    if (leftMs < 1000) {
      throw new Error('The compute limit has no room left to build Mercury’s default image on Modal; no sandbox was started. Raise --cap-usd or --max-seconds and run again.')
    }
    options.onProgress?.({ type: 'image-build-start', estimatedSeconds: MODAL_DEFAULT_IMAGE_BUILD_ESTIMATE_SECONDS })
    const buildStart = now()
    const buildSignal = AbortSignal.any([signal, AbortSignal.timeout(leftMs)])
    const builtText = await api.sandboxControl(modalSandboxAction, ['ensure-image'], buildSignal, Math.max(1000, Math.ceil(leftMs)))
    const { id: builtId } = ensureImageReplySchema.parse(JSON.parse(builtText.trim()))
    const elapsedMs = Math.max(0, now() - buildStart)
    writeCachedModalDefaultImage(token, builtId)
    options.onProgress?.({ type: 'image-build-done', imageId: builtId, elapsedMs })
    return { imageId: builtId, elapsedMs }
  }

  const isDefault = !spec.image
  let imageId = spec.image
  let fromCache = false
  let imageBuilt = false
  let imageBuildMs = 0

  if (isDefault) {
    const cached = readCachedModalDefaultImage(token)
    if (cached) {
      imageId = cached
      fromCache = true
    } else {
      const built = await ensureDefaultImage()
      imageId = built.imageId
      imageBuilt = true
      imageBuildMs = built.elapsedMs
    }
  }

  const key = await ensureHostKey(runner, signal)

  const openWithImage = async (resolvedImageId: string): Promise<{ text: string; openSeconds: number }> => {
    const openSeconds = remainingSeconds()
    if (openSeconds < 1) {
      throw new Error('Building Mercury’s default image on Modal used the whole compute limit; no sandbox was started. Raise --cap-usd or --max-seconds and run again (the built image is kept on Modal for next time).')
    }
    beforeCreate(modalComputeRate, totalSeconds)
    const idleSeconds = Math.min(openSeconds, Math.ceil(spec.idleMs / 1000))
    const text = await api.sandboxControl(
      modalSandboxAction,
      ['open', id, resolvedImageId, key.publicKey, String(openSeconds), String(idleSeconds), spec.cacheVolume ?? ''],
      signal,
    )
    return { text, openSeconds }
  }

  let opened: { text: string; openSeconds: number }
  try {
    opened = await openWithImage(imageId!)
  } catch (error) {
    if (!(fromCache && error instanceof HostVendorHttpError && error.status === 404)) throw error
    forgetCachedModalDefaultImage(imageId)
    const rebuilt = await ensureDefaultImage()
    imageId = rebuilt.imageId
    imageBuilt = true
    imageBuildMs += rebuilt.elapsedMs
    opened = await openWithImage(imageId)
  }

  const row = openReplySchema.parse(JSON.parse(opened.text.trim()))
  const dir = join(hostDirectory(), 'runner-keys'); mkdirSync(dir, { recursive: true, mode: 0o700 })
  const pinnedHostsFile = join(dir, id)
  writeFileSync(pinnedHostsFile, `${row.port === 22 ? row.host : '[' + row.host + ']:' + row.port} ${row.pub}\n`, { flag: 'wx', mode: 0o600 })
  return {
    vendor: 'modal' as const,
    resourceId: row.id,
    target: { host: row.host, user: 'root', key: key.path, port: row.port, pinnedHostsFile },
    pricePerHour: modalComputeRate,
    seconds: opened.openSeconds,
    totalSeconds,
    expiresAt: new Date(startedMs + totalSeconds * 1000).toISOString(),
    imageId: imageId!,
    imageBuilt,
    imageBuildMs,
  }
}

export async function endRental(record: RunnerRecord, runner: HostRunner): Promise<void> {
  if (record.vendor !== 'modal') throw new Error('Unknown rental provider: ' + record.vendor)
  try {
    await modalClient(runner).api.sandboxControl(modalSandboxAction, ['end', record.resourceId ?? record.id], AbortSignal.timeout(120_000))
  } catch (error) {
    if (error instanceof HostVendorHttpError && error.status === 404) return
    throw error
  }
}
