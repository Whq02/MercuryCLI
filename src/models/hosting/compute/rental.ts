import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { pollUntil } from '../../../platform/async/deadline.js'
import { errorMessage } from '../../../platform/errors/errors.js'
import { getMercuryHome } from '../../../platform/environment/envUtils.js'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { formatDuration } from '../../../platform/text/format.js'
import { readStoredModalToken, readStoredVastApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { modalComputeRate, runnerComputeSeconds } from '../costs.js'
import { hostReadUnanswered } from '../retry.js'
import { ensureHostKey, type HostRunner } from '../ssh.js'
import { hostDirectory } from '../store.js'
import { HostVendorHttpError, type VendorTiming } from '../vendors/http.js'
import { ModalClient, modalToken } from '../vendors/modal.js'
import { VastClient, VAST_KEY_NOTICE, VAST_RUNNER_DISK_GB, type VastComputeOffer } from '../vendors/vast.js'
import modalSandboxAction from './modalSandbox.py' with { type: 'text' }
import type { RunnerRecord } from './lease.js'
import { VAST_DEFAULT_MAX_NETWORK_USD, VAST_NETWORK_BLIND_MS, VAST_NETWORK_POLL_MS, watchVastNetworkCharges, type NetworkLimitError } from './vastNetworkWatch.js'
const MODAL_DEFAULT_IMAGE_RECIPE = 'debian-slim-3.12:git,openssh-server,ca-certificates,procps,libatomic1,curl'
const MODAL_DEFAULT_IMAGE_BUILD_ESTIMATE_SECONDS = 60
export type ModalRentSpec = {
  readonly vendor: 'modal'
  readonly image?: string
  readonly capUsd: number
  readonly maxMs: number
  readonly idleMs: number
  readonly cacheVolume?: string
}

export type VastRentSpec = {
  readonly vendor: 'vast'
  readonly askId?: number
  readonly maxMs: number
  readonly idleMs: number
  readonly diskGb?: number
  readonly maxHourlyUsd?: number
  readonly maxNetworkUsd?: number
  readonly image?: string
}

export type CloudRentSpec = ModalRentSpec | VastRentSpec

export interface ModalDefaultImageCardFacts {
  readonly buildsDefaultImage: boolean
  readonly defaultImageBuildEstimateSeconds: number
  readonly defaultImageCountsAgainstLimit: boolean
  readonly cachedImageId?: string
}

export interface VastRentalCardFacts {
  readonly vendor: 'vast'
  readonly target: string
  readonly offer: VastComputeOffer
  readonly ratePerHourUsd: number
  readonly rateIncludesDisk: true
  readonly diskGb: number
  readonly networkFree: boolean
  readonly freeNetworkOffer?: { readonly listed: false } | { readonly listed: true; readonly id: number; readonly ratePerHourUsd: number }
  readonly networkExtra: boolean
  readonly inetUpCostPerGb: number
  readonly inetDownCostPerGb: number
  readonly maxNetworkUsd: number
  readonly limitSeconds: number
  readonly estimatedComputeUsd: number
  readonly isEstimateNotCap: true
  readonly destroyOnEnd: true
  readonly keyNotice: string
  readonly unconfirmedNotices: readonly string[]
}

interface UnconfirmedVastRental {
  readonly runnerId: string
  readonly instanceId?: string
  readonly pricePerHour: number
  readonly target: string
  readonly startedAt: string
  readonly deadlineAt: string
  readonly reason: string
  readonly recordedAt: string
}

type ModalRentalProgress =
  | { readonly type: 'image-build-start'; readonly estimatedSeconds: number }
  | { readonly type: 'image-build-done'; readonly imageId: string; readonly elapsedMs: number }

type VastRentalProgress =
  | { readonly type: 'vast-waiting-ssh'; readonly runner: string; readonly instanceId: string; readonly ratePerHourUsd: number }
  | { readonly type: 'vast-not-answering'; readonly runner: string; readonly instanceId: string; readonly ratePerHourUsd: number; readonly words: string }
  | { readonly type: 'vast-checking-identity'; readonly runner: string; readonly instanceId: string; readonly ratePerHourUsd: number }
  | { readonly type: 'vast-installing-tools'; readonly runner: string; readonly instanceId: string; readonly ratePerHourUsd: number }

export type CloudRentalProgress = ModalRentalProgress | VastRentalProgress

export interface ModalRentOptions {
  readonly onProgress?: (event: ModalRentalProgress) => void
  readonly now?: () => number
}

export interface VastClientOptions {
  readonly vastBaseUrl?: string
  readonly timing?: VendorTiming
}

export interface VastRentOptions extends VastClientOptions {
  readonly onCreated?: (id: string, pricePerHour: number) => void
  readonly onProgress?: (event: VastRentalProgress) => void
  readonly now?: () => number
  readonly prepared?: { readonly client: VastClient; readonly offer: VastComputeOffer; readonly facts: VastRentalCardFacts }
  readonly readyPollMs?: number
  readonly readyTimeoutMs?: number
}

export type VastEndRecord = {
  readonly id: string
  readonly vendor: 'vast'
  readonly resourceId?: string
  readonly pricePerHour: number
  readonly startedAt: string
  readonly expiresAt: string
  readonly targetLabel?: string
}

const runnerIdSchema = z.string().regex(/^run-[0-9a-f-]{36}$/)
const imageIdSchema = z.string().regex(/^im-[a-zA-Z0-9]+$/)
const cachedImageSchema = z.object({
  recipe: z.string(),
  tokenIdHash: z.string().regex(/^[0-9a-f]{64}$/),
  imageId: imageIdSchema,
  builtAt: z.string(),
})

const unconfirmedVastSchema = z.object({
  runnerId: runnerIdSchema,
  instanceId: z.string().regex(/^[1-9][0-9]*$/).optional(),
  pricePerHour: z.number().nonnegative(),
  target: z.string().min(1),
  startedAt: z.string(),
  deadlineAt: z.string(),
  reason: z.string(),
  recordedAt: z.string(),
})

const NO_MODAL_TOKEN = 'No Modal token is connected, so nothing was rented. In a Mercury session: /cloud, MODAL.'
const NO_VAST_KEY = 'No Vast.ai API key is connected, so nothing was rented. In a Mercury session: /cloud, VAST.AI.'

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

function readCachedModalDefaultImage(rawToken = readStoredModalToken()): string | undefined {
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

function unconfirmedVastDir(): string {
  const dir = join(hostDirectory(), 'vast-unconfirmed')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

function unconfirmedVastPath(runnerId: string): string {
  const checked = runnerIdSchema.parse(runnerId)
  return join(unconfirmedVastDir(), checked + '.json')
}

function recordUnconfirmedVastRental(entry: UnconfirmedVastRental): void {
  const validated = unconfirmedVastSchema.parse(entry)
  publishAtomicSync(unconfirmedVastPath(validated.runnerId), JSON.stringify(validated) + '\n', { mode: 0o600 })
}

function clearUnconfirmedVastRental(runnerId: string): void {
  const parsed = runnerIdSchema.safeParse(runnerId)
  if (!parsed.success) return
  rmSync(join(hostDirectory(), 'vast-unconfirmed', parsed.data + '.json'), { force: true })
}

function listUnconfirmedVastRentals(): UnconfirmedVastRental[] {
  const byId = new Map<string, UnconfirmedVastRental>()
  const hostRoot = join(getMercuryHome(), 'host')
  const dir = join(hostRoot, 'vast-unconfirmed')
  if (existsSync(dir)) {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.json')) continue
      try {
        const parsed = unconfirmedVastSchema.safeParse(JSON.parse(readFileSync(join(dir, file), 'utf8')))
        if (parsed.success) byId.set(parsed.data.runnerId, parsed.data)
      } catch {
        continue
      }
    }
  }
  const runnersDir = join(hostRoot, 'runners')
  if (existsSync(runnersDir)) {
    for (const file of readdirSync(runnersDir)) {
      if (!file.endsWith('.json')) continue
      try {
        const raw = JSON.parse(readFileSync(join(runnersDir, file), 'utf8')) as Record<string, unknown>
        if (raw.vendor !== 'vast' || raw.status === 'released') continue
        const id = runnerIdSchema.safeParse(raw.id)
        if (!id.success || byId.has(id.data)) continue
        const pricePerHour = typeof raw.pricePerHour === 'number' && Number.isFinite(raw.pricePerHour) && raw.pricePerHour >= 0 ? raw.pricePerHour : 0
        const instanceId = typeof raw.resourceId === 'string' && /^[1-9][0-9]*$/.test(raw.resourceId) ? raw.resourceId : undefined
        const startedAt = typeof raw.startedAt === 'string' ? raw.startedAt : ''
        const deadlineAt = typeof raw.expiresAt === 'string' ? raw.expiresAt : ''
        const reason = typeof raw.reason === 'string' && raw.reason ? raw.reason : String(raw.status ?? 'unconfirmed')
        byId.set(id.data, {
          runnerId: id.data,
          ...(instanceId ? { instanceId } : {}),
          pricePerHour,
          target: typeof raw.targetLabel === 'string' && raw.targetLabel ? raw.targetLabel : 'vast',
          startedAt,
          deadlineAt,
          reason,
          recordedAt: startedAt,
        })
      } catch {
        continue
      }
    }
  }
  return [...byId.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.runnerId.localeCompare(b.runnerId))
}

function formatUnconfirmedVastNotice(entry: Pick<UnconfirmedVastRental, 'runnerId' | 'instanceId' | 'pricePerHour'>): string {
  const machine = entry.instanceId ? `Vast.ai instance ${entry.instanceId}` : `Vast.ai instance for runner ${entry.runnerId}`
  return `${machine} from a cloud run may still be billing $${entry.pricePerHour.toFixed(2)}/hr · end it: mercury cloud down ${entry.runnerId}`
}

export function unconfirmedVastRentalNotices(): string[] {
  return listUnconfirmedVastRentals().map(formatUnconfirmedVastNotice)
}

const modalClient = (runner: HostRunner) => {
  const token = readStoredModalToken()
  if (!token) throw new Error(NO_MODAL_TOKEN)
  return { token, api: new ModalClient(token, {}, runner) }
}

function vastLoopbackProofBase(explicit?: string): string | undefined {
  if (explicit !== undefined) return explicit
  const raw = flagEnv('MERCURY_VAST_API_BASE')?.trim()
  if (!raw) return undefined
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')) return raw
  } catch {}
  return undefined
}

function vastWatchTimings(baseUrl?: string): { pollMs: number; blindMs: number; readyPollMs?: number; timing?: VendorTiming } {
  const base = vastLoopbackProofBase(baseUrl)
  if (base === undefined) return { pollMs: VAST_NETWORK_POLL_MS, blindMs: VAST_NETWORK_BLIND_MS }
  let loopback = false
  try {
    const parsed = new URL(base)
    loopback = parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
  } catch {}
  if (!loopback) return { pollMs: VAST_NETWORK_POLL_MS, blindMs: VAST_NETWORK_BLIND_MS }
  const rawScale = flagEnv('MERCURY_VAST_WATCH_SCALE')?.trim()
  const scale = rawScale ? Number(rawScale) : NaN
  if (!Number.isFinite(scale) || scale <= 0 || scale > 1) return { pollMs: VAST_NETWORK_POLL_MS, blindMs: VAST_NETWORK_BLIND_MS }
  return {
    pollMs: Math.max(20, Math.round(VAST_NETWORK_POLL_MS * scale)),
    blindMs: Math.max(100, Math.round(VAST_NETWORK_BLIND_MS * scale)),
    readyPollMs: 50,
    timing: { pollMs: 50 },
  }
}

const vastClient = (options: VastClientOptions = {}) => {
  const key = readStoredVastApiKey()
  if (!key) throw new Error(NO_VAST_KEY)
  const base = vastLoopbackProofBase(options.vastBaseUrl)
  const timings = vastWatchTimings(options.vastBaseUrl)
  return new VastClient(key, base, options.timing ?? timings.timing)
}

export function startVastNetworkWatch(
  instanceId: string,
  targetLabel: string,
  maxNetworkUsd: number,
  startedAtMs: number,
  signal: AbortSignal,
  hooks: { readonly onWarning: (words: string) => void; readonly onExceeded: (error: NetworkLimitError) => void },
  options: VastClientOptions = {},
): Promise<void> {
  const client = vastClient(options)
  const timings = vastWatchTimings(options.vastBaseUrl)
  const sinceEpochSec = Math.floor(startedAtMs / 1000)
  return watchVastNetworkCharges({
    targetLabel,
    maxNetworkUsd,
    readCharges: readSignal => client.instanceNetworkCharges(instanceId, sinceEpochSec, readSignal),
    signal,
    pollMs: timings.pollMs,
    blindMs: timings.blindMs,
    onWarning: hooks.onWarning,
    onExceeded: hooks.onExceeded,
  })
}

const openReplySchema = z.object({
  id: z.string().regex(/^sb-[a-zA-Z0-9]+$/),
  host: z.string().regex(/^[A-Za-z0-9][a-zA-Z0-9.-]*$/),
  port: z.number().int().min(1).max(65535),
  pub: z.string().regex(/^ssh-ed25519 [A-Za-z0-9+/=]+(?: [^\r\n]+)?$/),
})

const ensureImageReplySchema = z.object({ id: imageIdSchema })

function freeNetworkOfferAmong(offers: readonly VastComputeOffer[]): NonNullable<VastRentalCardFacts['freeNetworkOffer']> {
  const free = offers.find(offer => offer.networkFree)
  return free === undefined ? { listed: false } : { listed: true, id: free.id, ratePerHourUsd: free.dphTotal }
}

export async function prepareVastRental(
  spec: VastRentSpec,
  signal: AbortSignal,
  options: VastClientOptions = {},
): Promise<{ readonly client: VastClient; readonly offer: VastComputeOffer; readonly facts: VastRentalCardFacts }> {
  const limitSeconds = runnerComputeSeconds(0, 0, spec.maxMs)
  const client = vastClient(options)
  const diskGb = spec.diskGb ?? VAST_RUNNER_DISK_GB
  const offers = await client.computeOffers({ diskGb, askId: spec.askId, maxHourlyUsd: spec.maxHourlyUsd }, signal)
  const offer = offers[0]
  if (!offer) {
    if (spec.askId !== undefined) {
      throw new Error(`Vast.ai offer ${spec.askId} is gone, or is not one Mercury will rent (verified, on demand, reachable by SSH, its network free or at most $0.05 a GB). Nothing was rented. Leave the id off and Mercury picks one: --target vast`)
    }
    throw new Error('Vast.ai lists no machine Mercury will rent right now: verified, on demand, reachable by SSH, its network free or at most $0.05 a GB. Nothing was rented. Try again in a few minutes.')
  }
  const target = spec.askId !== undefined ? `vast:${spec.askId}` : 'vast'
  const facts: VastRentalCardFacts = {
    vendor: 'vast',
    target,
    offer,
    ratePerHourUsd: offer.dphTotal,
    rateIncludesDisk: true,
    diskGb: offer.diskGb,
    networkFree: offer.networkFree,
    ...(offer.networkFree || spec.askId !== undefined ? {} : { freeNetworkOffer: freeNetworkOfferAmong(offers) }),
    networkExtra: !offer.networkFree,
    inetUpCostPerGb: offer.inetUpCostPerGb,
    inetDownCostPerGb: offer.inetDownCostPerGb,
    maxNetworkUsd: spec.maxNetworkUsd ?? VAST_DEFAULT_MAX_NETWORK_USD,
    limitSeconds,
    estimatedComputeUsd: offer.dphTotal * limitSeconds / 3600,
    isEstimateNotCap: true,
    destroyOnEnd: true,
    keyNotice: VAST_KEY_NOTICE,
    unconfirmedNotices: unconfirmedVastRentalNotices(),
  }
  return { client, offer, facts }
}

async function rentModal(
  spec: ModalRentSpec,
  id: string,
  runner: HostRunner,
  signal: AbortSignal,
  beforeCreate: (price: number, seconds: number, lifetime: number) => void,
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
      throw new Error('Building Mercury’s default image on Modal used the whole compute limit; no sandbox was started. The built image is kept on Modal, so the next run does not build it. Raise --cap-usd or --max-seconds and run again.')
    }
    signal.throwIfAborted()
    beforeCreate(modalComputeRate, totalSeconds, openSeconds)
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

export async function rentVast(
  spec: VastRentSpec,
  id: string,
  runner: HostRunner,
  signal: AbortSignal,
  beforeCreate: (price: number, seconds: number) => void,
  options: VastRentOptions = {},
) {
  signal.throwIfAborted()
  const seconds = runnerComputeSeconds(0, 0, spec.maxMs)
  const now = options.now ?? Date.now
  const startedMs = now()
  const deadlineMs = startedMs + seconds * 1000
  const deadlineEpochSec = Math.ceil(deadlineMs / 1000)
  const prepared = options.prepared ?? await prepareVastRental(spec, signal, options)
  const { client, offer, facts } = prepared
  const key = await ensureHostKey(runner, signal)
  signal.throwIfAborted()
  const rentalSecret = randomBytes(32).toString('hex')
  const created = await client.createComputeInstance(offer, key.publicKey, id, deadlineEpochSec, {
    image: spec.image,
    rentalProof: rentalSecret,
    beforeCreate: () => { signal.throwIfAborted(); beforeCreate(offer.dphTotal, seconds) },
  })
  options.onCreated?.(created.id, created.cost)
  const startedIso = new Date(startedMs).toISOString()
  const deadlineIso = new Date(deadlineMs).toISOString()
  const existedDuration = () => {
    const elapsedMs = Math.max(0, now() - startedMs)
    return elapsedMs < 1000 ? 'under 1s' : formatDuration(elapsedMs)
  }
  const rateText = `$${offer.dphTotal.toFixed(2)}/hr`
  const knownHostsDir = join(hostDirectory(), 'runner-keys')
  const pinnedHostsFile = join(knownHostsDir, id + '.known_hosts')
  const destroyWithWords = async (confirmedWords: string, unconfirmedLead: string): Promise<never> => {
    rmSync(pinnedHostsFile, { force: true })
    try {
      await endVastRental({ id, vendor: 'vast', resourceId: created.id, pricePerHour: offer.dphTotal, startedAt: startedIso, expiresAt: deadlineIso, targetLabel: facts.target }, options)
    } catch (cleanup) {
      throw new Error(`${unconfirmedLead}\n${errorMessage(cleanup)}`)
    }
    throw new Error(confirmedWords)
  }
  if (Number.isFinite(created.cost) && created.cost > offer.dphTotal + 0.001) {
    const lead = `${facts.target} · Vast.ai rented it at $${created.cost.toFixed(2)}/hr, above the ${rateText} you agreed to`
    return destroyWithWords(
      `${lead} · Mercury destroyed it before sending anything, and Vast.ai no longer lists it · it bills the ${existedDuration()} it existed · nothing was run`,
      lead,
    )
  }
  const waiting = { type: 'vast-waiting-ssh', runner: id, instanceId: created.id, ratePerHourUsd: offer.dphTotal } as const
  options.onProgress?.(waiting)
  const readyTimeoutMs = Math.min(options.readyTimeoutMs ?? 600_000, Math.max(1000, deadlineMs - now()))
  let ready: Awaited<ReturnType<VastClient['get']>>
  let unanswered: string | undefined
  try {
    ready = await pollUntil(
      async () => {
        let pod: Awaited<ReturnType<VastClient['get']>>
        try {
          pod = await client.get(created.id, signal)
        } catch (error) {
          if (signal.aborted || !hostReadUnanswered(error)) throw error
          const words = errorMessage(error)
          if (unanswered === undefined) options.onProgress?.({ ...waiting, type: 'vast-not-answering', words })
          unanswered = words
          return undefined
        }
        if (unanswered !== undefined) {
          unanswered = undefined
          options.onProgress?.(waiting)
        }
        if (pod.status === 'RUNNING' && pod.ssh?.direct) return pod
        if (pod.status === 'ERROR' || pod.status === 'EXITED') {
          throw Object.assign(new Error(`Vast.ai instance ${created.id} stopped (${pod.status.toLowerCase()}) before Mercury could reach it, so nothing was run.`), { vastStopState: pod.status.toLowerCase() })
        }
        return undefined
      },
      options.readyPollMs ?? vastWatchTimings(options.vastBaseUrl).readyPollMs ?? 2000,
      readyTimeoutMs,
      () => {
        const waitWords = readyTimeoutMs % 60_000 === 0 ? `${readyTimeoutMs / 60_000} min` : formatDuration(readyTimeoutMs)
        throw Object.assign(new Error(unanswered === undefined
          ? `Vast.ai instance ${created.id} did not answer by SSH in ${waitWords}, so nothing was run.`
          : `Vast.ai stopped answering before instance ${created.id} was ready, and the ${waitWords} Mercury waits for a machine passed (${unanswered}), so nothing was run.`), { vastTimeout: true })
      },
      { signal },
    )
  } catch (error) {
    const existed = existedDuration()
    if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      const lead = `${facts.target} · stopped by Ctrl+C before the machine answered`
      return destroyWithWords(
        `${lead} · Mercury destroyed it, and Vast.ai no longer lists it · it bills the ${existed} it existed at ${rateText}`,
        lead,
      )
    }
    const lead = errorMessage(error)
    return destroyWithWords(
      `${lead} Mercury destroyed it and Vast.ai no longer lists it; it bills the ${existed} it existed at ${rateText}.`,
      lead,
    )
  }
  const direct = ready.ssh!.direct!
  mkdirSync(knownHostsDir, { recursive: true, mode: 0o700 })
  writeFileSync(pinnedHostsFile, '', { flag: 'wx', mode: 0o600 })
  const challenge = randomBytes(32).toString('hex')
  const expectedDigest = createHash('sha256').update(`${rentalSecret}:${challenge}`).digest()
  const quotedKnownHosts = /[\s"']/.test(pinnedHostsFile) ? '"' + pinnedHostsFile.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"' : pinnedHostsFile
  const challengeScript = `set -eu; s="\${MERCURY_RENTAL_PROOF:-}"; [ -n "$s" ] || [ ! -r /run/mercury-rental-proof ] || s=$(cat /run/mercury-rental-proof); [ -n "$s" ] || exit 2; [ -f /run/mercury-onstart-ready ] || exit 3; printf 'mercury-rental-proof %s\\n' "$(printf '%s:%s' "$s" ${challenge} | sha256sum | cut -d' ' -f1)"`
  const challengeBudgetMs = Math.min(300_000, Math.max(1000, deadlineMs - now()))
  const waitWords = challengeBudgetMs % 60_000 === 0 ? `${challengeBudgetMs / 60_000} min` : formatDuration(challengeBudgetMs)
  let notifiedChecking = false
  let notifiedInstalling = false
  try {
    await pollUntil(
      async () => {
        try {
          if (!notifiedChecking) {
            notifiedChecking = true
            options.onProgress?.({ type: 'vast-checking-identity', runner: id, instanceId: created.id, ratePerHourUsd: offer.dphTotal })
          }
          const out = await runner.run(
            'ssh',
            ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'UserKnownHostsFile=' + quotedKnownHosts, '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'GSSAPIDelegateCredentials=no', '-o', 'ClearAllForwardings=yes', '-o', 'Tunnel=no', '-o', 'ControlPath=none', '-o', 'PermitLocalCommand=no', '-o', 'IdentitiesOnly=yes', '-i', key.path, '-p', String(direct.port), '-l', direct.username, direct.host, challengeScript],
            signal,
            Math.min(30_000, challengeBudgetMs),
          )
          const answered = /^mercury-rental-proof ([0-9a-f]{64})\r?$/m.exec(out)?.[1]
          if (answered !== undefined && timingSafeEqual(Buffer.from(answered, 'hex'), expectedDigest)) return true
          throw Object.assign(new Error('identity-mismatch'), { vastIdentityMismatch: true })
        } catch (error) {
          if (signal.aborted || (error instanceof Error && (error.name === 'AbortError' || 'vastIdentityMismatch' in error))) throw error
          const msg = errorMessage(error)
          if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(msg)) {
            throw Object.assign(new Error('host-key-changed'), { vastIdentityMismatch: true })
          }
          if (/\bexited 3\b/.test(msg) && !notifiedInstalling) {
            notifiedInstalling = true
            options.onProgress?.({ type: 'vast-installing-tools', runner: id, instanceId: created.id, ratePerHourUsd: offer.dphTotal })
          }
          return undefined
        }
      },
      options.readyPollMs ?? 2000,
      challengeBudgetMs,
      () => { throw new Error(`Vast.ai instance ${created.id} started but was not ready for a runner in ${waitWords}, so nothing was run.`) },
      { signal },
    )
  } catch (error) {
    const existed = existedDuration()
    if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      const lead = `${facts.target} · stopped by Ctrl+C before the machine answered`
      return destroyWithWords(
        `${lead} · Mercury destroyed it, and Vast.ai no longer lists it · it bills the ${existed} it existed at ${rateText}`,
        lead,
      )
    }
    if (error instanceof Error && 'vastIdentityMismatch' in error) {
      const lead = `${facts.target} · the machine that answered could not prove it is the one Vast.ai rented to you, so nothing was sent to it`
      return destroyWithWords(
        `${lead} · Mercury destroyed the rental, and Vast.ai no longer lists it · it bills the ${existed} it existed at ${rateText}`,
        lead,
      )
    }
    const lead = errorMessage(error)
    return destroyWithWords(
      `${lead} Mercury destroyed it and Vast.ai no longer lists it; it bills the ${existed} it existed at ${rateText}.`,
      lead,
    )
  }
  return {
    vendor: 'vast' as const,
    resourceId: ready.id,
    target: { host: direct.host, user: direct.username, key: key.path, port: direct.port, pinnedHostsFile },
    pricePerHour: offer.dphTotal,
    seconds,
    totalSeconds: seconds,
    expiresAt: deadlineIso,
    diskGb: offer.diskGb,
    inetUpCostPerGb: offer.inetUpCostPerGb,
    inetDownCostPerGb: offer.inetDownCostPerGb,
    networkFree: offer.networkFree,
    maxNetworkUsd: facts.maxNetworkUsd,
    watchdogDeadlineEpoch: deadlineEpochSec,
    cardFacts: facts,
  }
}

async function endVastRental(record: VastEndRecord, options: VastClientOptions = {}): Promise<string | undefined> {
  const target = record.targetLabel ?? 'vast'
  let instanceId = record.resourceId
  try {
    const api = vastClient(options)
    if (!instanceId) {
      const pods = await api.pods(AbortSignal.timeout(30_000))
      const found = pods.find(pod => pod.name === record.id)
      if (!found) {
        clearUnconfirmedVastRental(record.id)
        rmSync(join(hostDirectory(), 'runner-keys', record.id + '.known_hosts'), { force: true })
        return
      }
      instanceId = found.id
    }
    await api.terminate(instanceId)
    clearUnconfirmedVastRental(record.id)
    rmSync(join(hostDirectory(), 'runner-keys', record.id + '.known_hosts'), { force: true })
    return instanceId
  } catch (error) {
    const cause = errorMessage(error).replace(/[\r\n]+/g, ' ').trim()
    recordUnconfirmedVastRental({
      runnerId: record.id,
      ...(instanceId && /^[1-9][0-9]*$/.test(instanceId) ? { instanceId } : {}),
      pricePerHour: record.pricePerHour,
      target,
      startedAt: record.startedAt,
      deadlineAt: record.expiresAt,
      reason: cause,
      recordedAt: new Date().toISOString(),
    })
    throw new Error(
      `${target} · destroy sent; Vast.ai did not confirm (${cause})\n` +
      `${target} · it may still bill $${record.pricePerHour.toFixed(2)}/hr\n` +
      `Try again: mercury cloud down ${record.id} · it is also under /llmhost, Machines I’m paying for`,
    )
  }
}

export async function rent(
  spec: ModalRentSpec,
  id: string,
  runner: HostRunner,
  signal: AbortSignal,
  beforeCreate: (price: number, seconds: number) => void,
  options?: ModalRentOptions,
): Promise<Awaited<ReturnType<typeof rentModal>>>
export async function rent(
  spec: VastRentSpec,
  id: string,
  runner: HostRunner,
  signal: AbortSignal,
  beforeCreate: (price: number, seconds: number) => void,
  options?: VastRentOptions,
): Promise<Awaited<ReturnType<typeof rentVast>>>
export async function rent(
  spec: CloudRentSpec,
  id: string,
  runner: HostRunner,
  signal: AbortSignal,
  beforeCreate: (price: number, seconds: number) => void,
  options?: ModalRentOptions | VastRentOptions,
) {
  if (spec.vendor === 'vast') return rentVast(spec, id, runner, signal, beforeCreate, options as VastRentOptions | undefined)
  return rentModal(spec, id, runner, signal, beforeCreate, options as ModalRentOptions | undefined)
}

export async function endRental(record: RunnerRecord | VastEndRecord, runner: HostRunner, options: VastClientOptions = {}): Promise<string | undefined> {
  if (record.vendor === 'vast') return endVastRental(record, options)
  if (record.vendor !== 'modal') throw new Error('Unknown rental provider: ' + record.vendor)
  try {
    await modalClient(runner).api.sandboxControl(modalSandboxAction, ['end', record.resourceId ?? record.id], AbortSignal.timeout(120_000))
    return record.resourceId ?? record.id
  } catch (error) {
    if (error instanceof HostVendorHttpError && error.status === 404) return
    throw error
  }
}
