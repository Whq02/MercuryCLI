import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { pollUntil } from '../../../platform/async/deadline.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'
import { passedOver, passedOverAs } from '../../../platform/errors/passedOver.js'
import { userHomeDir } from '../../../platform/host-os/files.js'
import { venvPythonPath } from '../../../platform/host-os/programs.js'
import { shQuote } from '../boxExecution.js'
import { hostSetupTimeout } from '../costs.js'
import { recipeFits, type HostRecipe } from '../recipes.js'
import { currentHostRecipes, hostRecipeOfRecord } from '../recipesFile.js'
import { HostTerminationUnconfirmed, type HostReadOnly } from '../retry.js'
import { hostEngineScript, hostRecipeFileWrites, hostRunner, type HostRunner } from '../ssh.js'
import { hostDirectory, readHostRecord, type HostRecord } from '../store.js'
import { defaultTune, readTunePreferences, tunedRecipe } from '../tune.js'
import { HostCreateError, HostVendorHttpError, HostVendorNetworkError, HostVendorShapeError, type VendorTiming } from './http.js'
import { HOST_VENDOR_INFO, type HostKeptVolume, type HostOffer, type HostPod, type HostSpend, type HostVendor, type HostVendorSetup } from './vendor.js'

const MODAL_CLI_VERSION = '1.7.0'
export const MODAL_CLI_PINS: readonly string[] = ['aiohappyeyeballs==2.7.1', 'aiohttp==3.14.5', 'aiosignal==1.4.0', 'anyio==4.16.0', 'attrs==26.1.0', 'cbor2==6.3.0', 'certifi==2026.11.20', 'click==8.5.1', 'frozenlist==1.8.0', 'grpclib==0.4.9', 'h2==4.4.1', 'hpack==4.2.0', 'hyperframe==6.1.0', 'idna==3.21', 'markdown-it-py==4.3.0', 'mdurl==0.1.2', 'modal==1.7.0', 'multidict==7.2.1', 'propcache==0.5.4', 'protobuf==7.36.2', 'pygments==2.21.0', 'rich==15.0.0', 'synchronicity==0.12.7', 'toml==0.10.2', 'types-certifi==2021.10.8.3', 'types-toml==0.10.8.20260518', 'typing_extensions==4.16.0', 'watchfiles==1.3.0', 'yarl==1.25.1']
const IDLE_MINUTES = HOST_VENDOR_INFO.modal.sleepsAfterMinutes!
const IDLE_SECONDS = IDLE_MINUTES * 60
const GPUS: Readonly<Record<string, { modal: string; perSecond: number; memoryGb: number }>> = {
  H200: { modal: 'H200', perSecond: 0.001386, memoryGb: 141 },
  H100: { modal: 'H100', perSecond: 0.001192, memoryGb: 80 },
}
const APP_NAME = /^mercury-[0-9a-f-]{12}$/
const PYTHONS = ['python3.15', 'python3.14', 'python3.13', 'python3.12', 'python3.11', 'python3', 'python']
const PORT = 30000
export const MODAL_KEY_NOTICE = 'Mercury runs Modal’s own command-line tool from its folder and hands it your token in its environment only; the endpoint gets a proxy token of its own, deleted at Terminate'
export const MODAL_VOLUME_PRICE = '$0.09 a GiB a month with 1 TiB a month free'
export const MODAL_STORAGE_NOTICE = 'Billed by the second while a container runs. It sleeps after ' + IDLE_MINUTES + ' min idle and costs $0 asleep. The weights stay on a Modal Volume named for the model, ' + MODAL_VOLUME_PRICE + ', until you delete it.'
const WORDS = {
  refused: 'Modal refused this token. Make a new one at https://modal.com/settings/tokens and paste both parts. Nothing was saved.',
  denied: 'Modal knows this token but gives it no access to this workspace. Make one with access at https://modal.com/settings/tokens and paste both parts. Nothing was saved.',
  silent: 'Modal did not answer in 30 s. Nothing was saved. Check the connection and paste the token again.',
  noPython: 'Modal’s tool needs Python 3.11 to 3.15, and none was found on this computer. Install one (https://www.python.org/downloads/), then choose Modal again. Nothing was installed.',
  notInstalled: 'Modal’s tool (modal ' + MODAL_CLI_VERSION + ') is not installed in Mercury’s folder · ↵ on MODAL in /llmhost installs it',
}
export function modalToken(paste: string): string {
  const joined = HOST_VENDOR_INFO.modal.joinKey!(paste, undefined)
  if ('key' in joined) return joined.key
  throw new Error(joined.words)
}

const toolDirectory = (): string => { const dir = join(userHomeDir(), '.local', 'share', 'mercury-host', 'modal'); mkdirSync(dir, { recursive: true, mode: 0o700 }); return dir }
const venvDirectory = (): string => join(toolDirectory(), 'venv')
const venvPython = (): string => venvPythonPath(venvDirectory())
const markerPath = (): string => join(venvDirectory(), '.mercury-modal')
const installed = (): boolean => existsSync(venvPython()) && existsSync(markerPath()) && readFileSync(markerPath(), 'utf8').trim() === MODAL_CLI_VERSION
const configPath = (): string => { const path = join(toolDirectory(), 'modal.toml'); if (!existsSync(path)) publishAtomicSync(path, '', { mode: 0o600 }); return path }
const proxyPath = (id: string): string => {
  if (!APP_NAME.test(id)) throw new Error('Modal rentals carry one of Mercury’s app names; ' + id + ' is not one.')
  const dir = join(hostDirectory(), 'modal-proxy')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return join(dir, id + '.key')
}
const readProxyBearer = (id: string): string | undefined => { try { return readFileSync(proxyPath(id), 'utf8').trim() || undefined } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error } }
const forgetProxyBearer = (id: string): void => { try { unlinkSync(proxyPath(id)) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error } }
const lastLine = (text: string): string => text.split('\n').map(line => line.trim()).filter(Boolean).at(-1) ?? ''
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
const modalVolume = (recipe: HostRecipe): string => ('mercury-' + recipe.model.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')).slice(0, 64)
const recordVolume = (record: HostRecord): string | undefined => { const recipe = hostRecipeOfRecord(record); return recipe && modalVolume(recipe) }
type ModalVolumeUse = { readonly users: ReadonlyMap<string, readonly string[]>; readonly unrecorded: readonly string[] }
export const modalVolumeUseWords = (use: ModalVolumeUse, name: string): { readonly row: string; readonly refusal?: string } => {
  const users = use.users.get(name) ?? []
  if (users.length) return { row: ' · used by server ' + users.join(', '), refusal: 'The Modal server ' + users.join(', ') + ' uses the Volume ' + name + '. Terminate it first; nothing was deleted.' }
  if (use.unrecorded.length) return { row: ' · may be used by server ' + use.unrecorded.join(', '), refusal: 'Modal lists the Mercury server ' + use.unrecorded.join(', ') + ', and this profile cannot tell which Volume it uses. Terminate it in Machines I’m paying for, or delete the Volume ' + name + ' from the profile that rented it; nothing was deleted.' }
  return { row: '' }
}
const registryImage = (image: string): string => { const slash = image.indexOf('/'); const host = image.slice(0, Math.max(slash, 0)); return slash >= 0 && (host.includes('.') || host.includes(':') || host === 'localhost') ? image : 'docker.io/' + image }
const isoOf = (value: string | null | undefined): string => { const ms = Date.parse((value ?? '').replace(' ', 'T')); return new Date(Number.isFinite(ms) ? ms : Date.now()).toISOString() }
const utcOf = (value: string): number => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : value + 'Z')
function serverOrigin(value: string): string {
  let url: URL
  try { url = new URL(value) } catch { throw new Error('Modal gave the Server an address Mercury cannot read; no token was sent.') }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' || !(url.protocol === 'https:' && !url.port && url.hostname.endsWith('.modal.run') || url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error('The Server’s address ' + url.origin + ' is not a Modal address; no token was sent.')
  return url.origin
}
function jsonOf(output: string): unknown {
  const text = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
  const start = text.search(/^[[{]/m)
  if (start < 0) throw new SyntaxError('no JSON')
  const end = text.lastIndexOf('\n' + (text[start] === '[' ? ']' : '}'))
  return JSON.parse(end > start ? text.slice(start, end + 2) : text.slice(start))
}

const appSchema = z.object({ app_id: z.string(), description: z.string(), state: z.string(), tasks: z.string().regex(/^\d+$/), created_at: z.string().nullable() })
const serverSchema = z.object({ app_id: z.string().min(1), server_url: z.string(), unauthenticated: z.boolean() })
const statsSchema = z.object({ container_error_count: z.number().int().nonnegative() })
const proxySchema = z.object({ 'Modal-Key': z.string().regex(/^wk-[A-Za-z0-9_-]+$/), 'Modal-Secret': z.string().regex(/^ws-[A-Za-z0-9_-]+$/) })
const reportSchema = z.object({ object_id: z.string(), interval_start: z.string(), cost: z.string().regex(/^\d+(?:\.\d+)?$/) })
const volumeSchema = z.object({ name: z.string(), created_at: z.string().nullable() })
const fileSchema = z.object({ filename: z.string(), type: z.string(), size: z.number().nonnegative() })

async function usablePython(runner: HostRunner, signal: AbortSignal): Promise<{ path: string; version: string } | undefined> {
  for (const command of PYTHONS) {
    let output: string
    try { output = await runner.run(command, ['-I', '-c', 'import sys; print(sys.version_info[0], sys.version_info[1], sys.executable)'], signal, 30_000) } catch (error) { passedOver(error); if (signal.aborted) throw error; continue }
    const found = /^3 (\d+) (.+)$/.exec(lastLine(output))
    if (found && Number(found[1]) >= 11 && Number(found[1]) <= 15) return { path: found[2]!, version: '3.' + found[1] }
  }
  return undefined
}
async function installModalCli(runner: HostRunner, python: { path: string; version: string }, progress: (words: string) => void, signal: AbortSignal): Promise<void> {
  const venv = venvDirectory()
  rmSync(venv, { recursive: true, force: true })
  try {
    progress('making a private Python ' + python.version + ' environment in ' + venv)
    await runner.run(python.path, ['-I', '-m', 'venv', venv], signal, 120_000)
    const constraints = join(toolDirectory(), 'constraints.txt')
    publishAtomicSync(constraints, MODAL_CLI_PINS.join('\n') + '\n', { mode: 0o600 })
    progress('installing modal ' + MODAL_CLI_VERSION + ' and its ' + (MODAL_CLI_PINS.length - 1) + ' pinned packages with pip')
    await runner.run(venvPython(), ['-I', '-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '-c', constraints, 'modal==' + MODAL_CLI_VERSION], signal, 15 * 60_000)
    progress('checking the installed tool')
    const version = await runner.run(venvPython(), ['-I', '-m', 'modal', '--version'], signal, 120_000)
    if (!version.includes(MODAL_CLI_VERSION)) throw new Error('the installed tool reports ' + lastLine(version))
    publishAtomicSync(markerPath(), MODAL_CLI_VERSION + '\n', { mode: 0o600 })
  } catch (error) {
    rmSync(venv, { recursive: true, force: true })
    if (signal.aborted) throw error
    throw new Error('Installing Modal’s tool with ' + python.path + ' (Python ' + python.version + ') failed: ' + lastLine(messageOf(error)) + ' · nothing was left behind. Check the connection and choose Modal again.')
  }
}
export async function modalSetup(signal: AbortSignal, runner: HostRunner = hostRunner): Promise<HostVendorSetup | undefined> {
  if (installed()) return undefined
  const python = await usablePython(runner, signal)
  if (!python) throw new Error(WORDS.noPython)
  return {
    words: 'Modal’s own tool, modal ' + MODAL_CLI_VERSION + ' with the ' + (MODAL_CLI_PINS.length - 1) + ' packages it needs, each pinned (about 60 MB), goes into ' + venvDirectory() + ', made with Python ' + python.version + ' at ' + python.path + ' and pip from PyPI. Mercury runs it for every Modal step; nothing else on this computer changes.',
    run: (runSignal, mark) => installModalCli(runner, python, mark, runSignal),
  }
}

export class ModalClient implements HostVendor {
  readonly vendor = 'modal' as const
  readonly label = HOST_VENDOR_INFO.modal.label
  readonly keyHelp = HOST_VENDOR_INFO.modal.keyHelp
  readonly capabilities = { managed: true, stop: false, dataCenters: false, persistentDisk: 'none' } as const
  private readonly id: string
  private readonly secret: string
  private readonly secrets: string[] = []
  private readonly servers = new Map<string, z.infer<typeof serverSchema>>()
  private readonly placements = new WeakMap<HostOffer, string>()
  private readonly errorsReadAt = new Map<string, number>()
  private lastShapes: HostOffer[] = []
  constructor(key: string, private readonly timing: VendorTiming = {}, private readonly runner: HostRunner = hostRunner) {
    const token = modalToken(key)
    const colon = token.indexOf(':')
    this.id = token.slice(0, colon)
    this.secret = token.slice(colon + 1)
  }
  rateLimitPolicy(): string { return 'Modal is driven through its own command-line tool; Mercury retries reads on the screen and never sends a deploy twice.' }
  shapes(): readonly HostOffer[] { return this.lastShapes }
  offersNote(): string { return 'Modal: GPU list prices of 4 Dec 2026, billed by the second, + CPU and memory as used · sleeps after ' + IDLE_MINUTES + ' min idle · $0 asleep. Not offered here: B300 (it needs CUDA 13.1 and these recipes build on 13.0), B200 and RTX PRO 6000 (no Modal page states their memory), recipes for several machines, and GB300, GB10, RTX 5090, 4090, 3090 and A6000, which Modal does not sell.' }
  private scrub(text: string): string { return [this.id, this.secret, ...this.secrets].filter(Boolean).reduce((value, secret) => value.split(secret).join('[redacted]'), text) }
  private env(): Record<string, string | undefined> {
    const env: Record<string, string | undefined> = Object.fromEntries(Object.keys(hostEnv()).filter(name => /^modal_/i.test(name)).map(name => [name, undefined]))
    return { ...env, MODAL_TOKEN_ID: this.id, MODAL_TOKEN_SECRET: this.secret, MODAL_CONFIG_PATH: configPath(), MODAL_TRACEBACK: '1', COLUMNS: '400' }
  }
  private failure(error: unknown, what: string, timeoutMs: number): Error {
    const text = this.scrub(messageOf(error)).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    const raised = [...text.matchAll(/^([A-Za-z_][\w.]*(?:Error|Exception)): (.*)$/gm)].at(-1)
    const name = raised?.[1]?.split('.').at(-1)
    const said = (raised?.[2] ?? lastLine(text)).replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 240)
    if (text.startsWith(venvPython() + ' timed out.') || name === 'ConnectionError') return new HostVendorNetworkError('Modal did not answer ' + what + ' in ' + Math.round(timeoutMs / 1000) + ' s · check the connection', 'no answer')
    if (name === 'AuthError') return new HostVendorHttpError('Modal refused the saved token (' + what + ') · replace it in /llmhost', 401)
    if (name === 'PermissionDeniedError') return new HostVendorHttpError('Modal accepted the token but it may not ' + what + ' (' + said + ') · check its workspace and environment at https://modal.com/settings/tokens', 403)
    if (name === 'NotFoundError' || name === 'FileNotFoundError') return new HostVendorHttpError('Modal could not ' + what + ': ' + said, 404)
    if (/App is already stopped\./.test(text)) return new HostVendorHttpError('Modal says the app is already stopped', 410)
    return new Error('Modal could not ' + what + ': ' + said)
  }
  async sandboxControl(script: string, args: string[], signal: AbortSignal, timeoutMs = 120_000): Promise<string> {
    if (!installed()) throw new Error(WORDS.notInstalled)
    try { return await this.runner.run(venvPython(), ['-I', '-c', script, ...args], signal, timeoutMs, this.env()) } catch (error) { throw this.failure(error, 'sandbox control', timeoutMs) }
  }
  private async call(command: string, args: readonly string[], what: string, signal?: AbortSignal, timeoutMs = this.timing.requestTimeoutMs ?? 60_000, outputChars?: number): Promise<string> {
    if (!installed()) throw new Error(WORDS.notInstalled)
    try { return await this.runner.run(venvPython(), ['-I', '-m', 'modal', ...command.split(' '), ...args], signal ?? new AbortController().signal, timeoutMs, this.env(), undefined, outputChars) } catch (error) {
      if (signal?.aborted) throw error
      throw this.failure(error, what, timeoutMs)
    }
  }
  private read<T>(output: string, schema: z.ZodType<T>, what: string): T {
    let answer: unknown
    try { answer = jsonOf(output) } catch { throw new HostVendorShapeError('Modal’s tool answered ' + what + ' with nothing Mercury reads as JSON; Mercury needs an update — nothing was changed by this read.') }
    const parsed = schema.safeParse(answer)
    if (!parsed.success) throw new HostVendorShapeError('Modal’s tool answered ' + what + ' in a shape Mercury does not read; Mercury needs an update — nothing was changed by this read.')
    return parsed.data
  }
  async checkKey(signal: AbortSignal): Promise<void> {
    try { await this.call('token info', [], 'check the token', signal, this.timing.requestTimeoutMs ?? 30_000) } catch (error) {
      if (signal.aborted) throw error
      if (error instanceof HostVendorNetworkError) throw new HostVendorNetworkError(WORDS.silent, error.reason)
      if (error instanceof HostVendorHttpError && error.status === 401) throw new HostVendorHttpError(WORDS.refused, 401)
      if (error instanceof HostVendorHttpError && error.status === 403) throw new HostVendorHttpError(WORDS.denied, 403)
      throw new Error(messageOf(error) + '. Nothing was saved.')
    }
  }
  private search(recipes: readonly HostRecipe[]): HostOffer[] {
    return recipes.flatMap(recipe => {
      const gpu = GPUS[recipe.gpu]
      if (!gpu || (recipe.nodes ?? 1) !== 1 || recipe.count > 8 || !recipeFits(recipe, 'NVIDIA ' + recipe.gpu, gpu.memoryGb, recipe.count)) return []
      const offer: HostOffer = { recipe, gpuId: 'NVIDIA ' + recipe.gpu, price: gpu.perSecond * 3600 * recipe.count }
      this.placements.set(offer, JSON.stringify(offer))
      return [offer]
    }).sort((a, b) => a.price - b.price || a.recipe.id.localeCompare(b.recipe.id))
  }
  async offers(_signal: AbortSignal): Promise<HostOffer[]> { this.lastShapes = this.search(currentHostRecipes()); return [...this.lastShapes] }
  async watchOffer(recipe: HostRecipe, maxPrice: number): Promise<HostOffer | undefined> { return this.search([recipe]).find(row => row.price <= maxPrice) }
  private pod(row: z.infer<typeof appSchema>): HostPod {
    const awake = Number(row.tasks) > 0
    const status = row.state === 'deployed' ? awake ? 'RUNNING' : 'EXITED' : row.state.startsWith('initializing') ? 'PROVISIONING' : row.state.startsWith('stopping') ? 'STOPPING' : row.state.toUpperCase()
    const createdAt = isoOf(row.created_at)
    return { id: row.description, name: row.description, status, cost: status === 'EXITED' ? 0 : readHostRecord(row.description)?.price ?? 0, createdAt, startedAt: createdAt, ssh: { direct: null } }
  }
  private async apps(signal?: AbortSignal): Promise<z.infer<typeof appSchema>[]> {
    return this.read(await this.call('app list', ['--json'], 'list its apps', signal, undefined, 4_000_000), z.array(appSchema), 'app list')
  }
  async pods(signal?: AbortSignal): Promise<HostPod[]> { return (await this.apps(signal)).filter(row => APP_NAME.test(row.description) && row.state !== 'stopped').map(row => this.pod(row)) }
  async get(id: string, signal?: AbortSignal): Promise<HostPod> {
    const row = (await this.apps(signal)).find(app => app.description === id && app.state !== 'stopped')
    if (!row) throw new HostVendorHttpError('Modal no longer lists ' + id + '.', 404)
    return this.pod(row)
  }
  private async server(id: string, signal?: AbortSignal): Promise<z.infer<typeof serverSchema>> {
    const known = this.servers.get(id)
    if (known) return known
    const server = this.read(await this.call('server info', [id + '/Server', '--json'], 'read the Server of ' + id, signal), serverSchema, 'server info')
    if (server.unauthenticated) throw new Error('The Server of ' + id + ' accepts requests without a token; Terminate it.')
    this.servers.set(id, server)
    return server
  }
  private record(id: string, status: string): HostPod {
    const record = readHostRecord(id)
    const startedAt = record?.startedAt ?? new Date().toISOString()
    return { id, name: id, status, cost: status === 'EXITED' ? 0 : record?.price ?? 0, createdAt: startedAt, startedAt, ssh: { direct: null } }
  }
  private bearer(id: string): string {
    const bearer = readProxyBearer(id)
    if (!bearer) throw new Error('The proxy token of ' + id + ' is not on this computer, so Mercury cannot reach its Server; Terminate it and start again.')
    this.secrets.push(bearer, ...bearer.split('.'))
    return bearer
  }
  private async knock(id: string, signal?: AbortSignal): Promise<number> {
    const origin = serverOrigin((await this.server(id, signal)).server_url)
    const bearer = this.bearer(id)
    let response: Response
    try { response = await fetch(origin + '/v1/models', { headers: { Authorization: 'Bearer ' + bearer }, redirect: 'error', signal: AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(this.timing.requestTimeoutMs ?? 15_000)]) }) } catch (error) {
      if (signal?.aborted) throw error
      throw new HostVendorNetworkError('The Server of ' + id + ' did not answer · ' + this.scrub(messageOf(error)).slice(0, 160), 'no answer', { cause: error })
    }
    await response.body?.cancel()
    if (response.status === 401 || response.status === 403) throw new HostVendorHttpError('The Server of ' + id + ' refused its proxy token (HTTP ' + response.status + '); Terminate it and start again.', response.status)
    return response.status
  }
  private async containersFailed(id: string, signal?: AbortSignal): Promise<boolean> {
    if (Date.now() - (this.errorsReadAt.get(id) ?? 0) < (this.timing.pollMs ?? 60_000)) return false
    this.errorsReadAt.set(id, Date.now())
    const since = new Date(Date.parse(readHostRecord(id)?.startedAt ?? '') || Date.now() - 3600_000).toISOString()
    return this.read(await this.call('server stats', [id + '/Server', '--since', since, '--json'], 'read the Server stats of ' + id, signal), statsSchema, 'server stats').container_error_count > 0
  }
  async managedEndpoint(id: string, signal?: AbortSignal): Promise<{ pod: HostPod; baseUrl?: string }> {
    const status = await this.knock(id, signal)
    if (status === 200) return { pod: this.record(id, 'RUNNING'), baseUrl: serverOrigin((await this.server(id, signal)).server_url) + '/v1' }
    if (await this.containersFailed(id, signal)) return { pod: this.record(id, 'ERROR') }
    return { pod: this.record(id, 'PROVISIONING') }
  }
  async endpointKey(record: HostRecord): Promise<string | undefined> { return readProxyBearer(record.id) }
  async spend(id: string, signal?: AbortSignal): Promise<HostSpend | undefined> {
    const started = Date.parse(readHostRecord(id)?.startedAt ?? '')
    if (!Number.isFinite(started)) return undefined
    const hour = Math.floor(started / 3600_000) * 3600_000
    const server = await this.server(id, signal)
    const rows = this.read(await this.call('billing report', ['--start', new Date(hour).toISOString().slice(0, 19), '-r', 'h', '--json'], 'read the billing report', signal, undefined, 4_000_000), z.array(reportSchema), 'billing report').filter(row => row.object_id === server.app_id)
    return { usd: rows.reduce((sum, row) => sum + Number(row.cost), 0), through: new Date(Math.max(hour, ...rows.map(row => utcOf(row.interval_start) + 3600_000))).toISOString() }
  }
  async create(offer: HostOffer, _publicKey: string, name: string): Promise<HostPod> {
    if (this.placements.get(offer) !== JSON.stringify(offer)) throw new Error('Choose an unchanged offer returned by this Modal client before renting.')
    if (!APP_NAME.test(name)) throw new Error('Modal rentals carry one of Mercury’s app names; nothing was deployed.')
    const original = offer.recipe
    const saved = readTunePreferences(original.label.split(' · ')[0]!)
    const recipe = tunedRecipe(original, saved?.quality === original.id ? saved : defaultTune(original))
    const gpu = GPUS[recipe.gpu]
    if (!gpu) throw new Error('Modal does not sell ' + recipe.gpu + ' here; nothing was deployed.')
    const dir = '/workspace/mercury-host/' + recipe.id
    const script = ['mkdir -p ' + shQuote(dir), ...hostRecipeFileWrites(recipe, dir), hostEngineScript(recipe, dir, { prebuilt: recipe.engine === 'llamacpp', pod: false, host: '0.0.0.0' })].join('\n')
    let token: z.infer<typeof proxySchema>
    try { token = this.read(await this.call('workspace proxy-tokens create', ['--name', name, '--json'], 'make a proxy token'), proxySchema, 'proxy-tokens create') } catch (error) { throw new HostCreateError(messageOf(error) + ' · nothing was deployed.', 'refused') }
    const bearer = token['Modal-Key'] + '.' + token['Modal-Secret']
    this.secrets.push(bearer, token['Modal-Key'], token['Modal-Secret'])
    publishAtomicSync(proxyPath(name), bearer + '\n', { mode: 0o600 })
    try {
      await this.call('server deploy', ['--image', registryImage(recipe.image), '--port', String(PORT), '--entrypoint', 'bash', '--cmd', '-c ' + shQuote(script), '--gpu', gpu.modal + ':' + recipe.count, '--volume', modalVolume(recipe) + ':' + dir, '--app-name', name, '--target-concurrency', 'none', '--scaledown-window', String(IDLE_SECONDS), '--startup-timeout', String(Math.ceil(hostSetupTimeout(recipe) / 1000)), '-y'], 'deploy ' + name, undefined, 60 * 60_000)
    } catch (error) {
      if (error instanceof HostVendorHttpError && [401, 403].includes(error.status)) {
        await this.call('workspace proxy-tokens delete', [token['Modal-Key'], '-y'], 'delete the proxy token').then(() => forgetProxyBearer(name)).catch(passedOverAs(undefined))
        throw new HostCreateError(error.message + ' · nothing was deployed.', 'refused', undefined, error.status)
      }
      throw new HostCreateError('Modal may have deployed ' + name + ' (' + messageOf(error) + '); no second deploy was sent. If it exists it shows under Machines I’m paying for, and Terminate ends it.', 'ambiguous')
    }
    return { ...await this.get(name), status: 'PROVISIONING', cost: offer.price }
  }
  async stop(_id: string): Promise<HostPod> { throw new Error('Modal has no Stop: the Server sleeps by itself after ' + IDLE_MINUTES + ' min idle and costs $0 asleep. Terminate ends it.') }
  async resume(id: string): Promise<HostPod> { return this.record(id, await this.knock(id) === 200 ? 'RUNNING' : 'PROVISIONING') }
  priceLines(price: number): string[] { return ['$' + price.toFixed(2) + '/hr: the GPU list price of 4 Dec 2026, billed by the second, + CPU and memory as used', 'After the last request it stays up ' + IDLE_MINUTES + ' min (about $' + (price * IDLE_SECONDS / 3600).toFixed(2) + '), then sleeps at $0; the next request wakes it'] }
  stateWords(pod: Pick<HostPod, 'status' | 'cost'>): { state: string; words: string } {
    if (pod.status === 'TERMINATED') return { state: 'terminated', words: 'Modal server terminated · no compute bills' }
    const [state, words] = pod.status === 'RUNNING' ? ['awake', 'awake · $' + pod.cost.toFixed(2) + '/hr until ' + IDLE_MINUTES + ' min after the last request'] : pod.status === 'EXITED' ? ['asleep · wakes on a request', 'asleep · $0 now · the next request wakes it'] : pod.status === 'PROVISIONING' ? ['waking', 'waking · billed from now'] : pod.status === 'ERROR' ? ['failed to start', 'its engine failed to start · Logs shows why · Terminate ends it'] : [pod.status.toLowerCase(), pod.status.toLowerCase() + ' · may still bill']
    return { state, words: 'Modal server · ' + words }
  }
  controlWords(pod: Pick<HostPod, 'id' | 'status' | 'cost'>): { close: string; wake: { row: string; title: string; words: string; confirm: string }; terminate: { row: string; words: string; ended: string } } {
    const record = readHostRecord(pod.id)
    const price = '$' + (record?.price ?? pod.cost).toFixed(2) + '/hr'
    const name = record && recordVolume(record)
    const volume = name ? 'the Modal Volume ' + name : 'its Modal Volume'
    return {
      close: pod.status === 'EXITED' ? 'Close · leave it asleep at $0' : pod.status === 'RUNNING' ? 'Close · it sleeps ' + IDLE_MINUTES + ' min after the last request' : 'Close',
      wake: { row: 'Wake it · billed from now', title: 'Wake ' + HOST_VENDOR_INFO.modal.resourceWord, words: 'Its first request starts the container at ' + price + ', billed by the second from now, + CPU and memory as used; it sleeps again ' + IDLE_MINUTES + ' min after the last request.', confirm: 'Confirm wake' },
      terminate: {
        row: 'Terminate · ' + (name ? 'Volume ' + name : 'its Volume') + ' stays · ' + MODAL_VOLUME_PRICE,
        words: 'Stops the server and deletes its proxy token. The weights stay on ' + volume + ', ' + MODAL_VOLUME_PRICE + ', until you delete it in Machines I’m paying for.',
        ended: 'Modal server terminated · no compute bills · the weights stay on ' + volume + ', ' + MODAL_VOLUME_PRICE + ' · Machines I’m paying for deletes it',
      },
    }
  }
  private async weightBytes(name: string, signal?: AbortSignal): Promise<number> {
    try { return this.read(await this.call('volume ls', [name, '/weights', '--json'], 'list the weights in ' + name, signal, undefined, 4_000_000), z.array(fileSchema), 'volume ls').reduce((sum, file) => sum + file.size, 0) } catch (error) { if (error instanceof HostVendorHttpError && error.status === 404) return 0; throw error }
  }
  async keptVolumes(signal?: AbortSignal): Promise<HostKeptVolume[]> {
    const rows = this.read(await this.call('volume list', ['--json'], 'list its volumes', signal, undefined, 4_000_000), z.array(volumeSchema), 'volume list').filter(row => row.name.startsWith('mercury-'))
    return Promise.all(rows.map(async row => ({ name: row.name, model: currentHostRecipes().find(recipe => modalVolume(recipe) === row.name)?.model, bytes: await this.weightBytes(row.name, signal), createdAt: isoOf(row.created_at) })))
  }
  async volumeUse(signal?: AbortSignal): Promise<ModalVolumeUse> {
    const users = new Map<string, string[]>()
    const unrecorded: string[] = []
    for (const pod of await this.pods(signal)) {
      const record = readHostRecord(pod.id)
      const volume = record && recordVolume(record)
      if (volume) users.set(volume, [...(users.get(volume) ?? []), pod.id])
      else unrecorded.push(pod.id)
    }
    return { users, unrecorded }
  }
  async deleteKeptVolume(name: string, signal?: AbortSignal): Promise<void> {
    if (!name.startsWith('mercury-')) throw new Error('Mercury deletes only the Volumes it named; ' + name + ' was left alone.')
    const refusal = modalVolumeUseWords(await this.volumeUse(signal), name).refusal
    if (refusal) throw new Error(refusal)
    await this.call('volume delete', [name, '-y'], 'delete the Volume ' + name, signal)
    if ((await this.keptVolumes(signal)).some(row => row.name === name)) throw new Error('Modal still lists the Volume ' + name + ' after deleting it, so it may still bill; check https://modal.com/storage and delete it again.')
  }
  private async proxyTokens(signal?: AbortSignal): Promise<string[]> {
    return this.read(await this.call('workspace proxy-tokens list', ['--json'], 'list its proxy tokens', signal, undefined, 4_000_000), z.array(z.object({ token_id: z.string() })), 'proxy-tokens list').map(row => row.token_id)
  }
  async terminate(id: string, readOnly?: HostReadOnly): Promise<void> {
    const tokenId = readProxyBearer(id)?.split('.')[0]
    try { await this.call('app stop', [id, '-y'], 'stop ' + id) } catch (error) { if (!(error instanceof HostVendorHttpError && [404, 410].includes(error.status))) throw error }
    if (tokenId) try { await this.call('workspace proxy-tokens delete', [tokenId, '-y'], 'delete the proxy token of ' + id) } catch (error) { if (!(error instanceof HostVendorHttpError && error.status === 404)) throw error }
    await pollUntil(
      async () => {
        let listed: boolean
        try { listed = (await (readOnly ? readOnly('app listing', signal => this.pods(signal)) : this.pods())).some(row => row.id === id) || Boolean(tokenId && (await (readOnly ? readOnly('proxy-token listing', signal => this.proxyTokens(signal)) : this.proxyTokens())).includes(tokenId)) } catch (error) { throw new HostTerminationUnconfirmed(this.label, error) }
        if (!listed) return true
      },
      this.timing.pollMs ?? 2000,
      this.timing.readyTimeoutMs ?? 120_000,
      () => { throw new Error('Modal still lists ' + id + ' or its proxy token, so the stop is not confirmed and it may still bill. Check https://modal.com/apps and Terminate again.') },
    )
    forgetProxyBearer(id)
    this.servers.delete(id)
  }
  async logs(id: string, signal?: AbortSignal): Promise<string> { return this.scrub(await this.call('server logs', [id + '/Server', '--tail', '20'], 'read the logs of ' + id, signal)).trim() || 'Modal returned no logs for ' + id + '.' }
}
