import { readFileSync } from 'node:fs'
import { runEngineCheck, type EngineCheckArgs } from './compileGate.js'
import { parseEngineTreeSpec } from './frozenTree.js'
import { engineLogTail } from './logs.js'
import { readEngineManifest } from './manifest.js'
import { requestVulcanInstance } from '../vulcanClient.js'
import { liveEngines } from './spawn.js'
import { describeProjectLeases, projectLeaseHolder, releaseProjectLeases, takeProjectLeases, type LeaseHolder } from '../../../crew/leases/door.js'
import {
  ENGINE_DEFAULT_PRIORITY,
  ENGINE_PRIORITIES,
  EngineJobService,
  listEngineRunIds,
  type EngineJobRequest,
  type EnginePriority,
  type EngineRunRecord,
} from './service.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { isOneOf } from '../../../platform/primitives/isOneOf.js'

export const ENGINE_OPS: ReadonlySet<string> = new Set(['engine_run', 'engine_check', 'engine_jobs', 'engine_cancel', 'engine_result', 'engine_capture', 'engine_frames', 'engine_profile', 'engine_scene_tree', 'engine_node_get', 'engine_node_call', 'engine_signal_wait', 'lease_take', 'lease_release', 'lease_list'])
const ENGINE_DEFAULT_TAIL_CHARS = 2000
const ENGINE_RESULT_TAIL_CHARS = 4000
const ENGINE_WAIT_GRACE_MS = 60_000

type Args = Record<string, unknown>

function boolArg(v: unknown, fallback: boolean): boolean {
  if (typeof v === 'boolean') return v
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase()
    if (['1', 'true', 'yes', 'on'].includes(s)) return true
    if (['0', 'false', 'no', 'off'].includes(s)) return false
  }
  return fallback
}

function intArg(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : null
}

function listArg(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((s): s is string => typeof s === 'string').map(s => s.trim()).filter(s => s.length > 0)
  if (typeof v === 'string') return v.split(',').map(s => s.trim()).filter(s => s.length > 0)
  return []
}

function priorityArg(v: unknown): EnginePriority | { error: string } {
  if (v === undefined || v === null || v === '') return ENGINE_DEFAULT_PRIORITY
  const word = typeof v === 'string' ? v.trim() : undefined
  if (isOneOf(ENGINE_PRIORITIES, word)) return word
  return { error: `priority "${String(v)}" is not one of ${ENGINE_PRIORITIES.join(' > ')} (default ${ENGINE_DEFAULT_PRIORITY})` }
}

function json(v: unknown): string {
  return JSON.stringify(v, null, 2)
}

export function engineOpPermissionMessage(op: string, args: Args | undefined): string | null {
  const a = args ?? {}
  switch (op) {
    case 'engine_run': {
      const suites = listArg(a.suites)
      const native = boolArg(a.native, false)
      return `Godot exec: engine_run${suites.length > 0 ? ` (${suites.join(', ')})` : ' (every manifest suite)'} — runs ${native ? 'a display Godot job' : 'headless Godot workers'} on a frozen copy of the project under .mercury/engine/ (the editor is not touched${native ? '; a window opens on the display' : ''})`
    }
    case 'engine_check':
      return 'Godot exec: engine_check — parses the changed scripts and shaders with headless Godot, one file at a time (seconds; the editor is not touched)'
    case 'engine_capture':
    case 'engine_profile':
      return `Godot exec: ${op} — runs a separate Godot instance on a frozen copy of the project, with its own user directory and result files; the operator's editor and game are not touched${a.display === true || a.route === 'display' ? '; this job asks for the real display' : '; no visible window is requested'}`
    case 'engine_frames':
      return 'Godot mutate: engine_frames — reads PNG frames and writes new statistics images under .mercury/engine/; no engine or editor is opened and no source frame is overwritten'
    case 'engine_node_call':
      return 'Godot exec: engine_node_call — runs a method on the explicitly selected running instance'
    case 'lease_take':
    case 'lease_release':
      return `Godot mutate: ${op} — changes this session and agent's project file leases (no editor undo step)`
    case 'engine_cancel':
      return `Godot mutate: engine_cancel${typeof a.id === 'string' ? ` (${a.id})` : ''} — ends that engine job's process tree; the editor is not touched`
    default:
      return null
  }
}

function withTails(record: EngineRunRecord, chars: number): EngineRunRecord & { logTails: Record<string, string> } {
  const logTails: Record<string, string> = {}
  if (chars > 0) {
    for (const row of record.results) {
      if ('skipped' in row || row.ok) continue
      try {
        logTails[row.name] = engineLogTail(readFileSync(row.log, 'utf8'), chars)
      } catch (error) {
        passedOver(error)
        continue
      }
    }
  }
  return { ...record, logTails }
}

async function engineRun(a: Args, projectRoot: string, holder: LeaseHolder): Promise<string> {
  const spec = parseEngineTreeSpec(a.tree)
  if ('error' in spec) return `engine_run refused: ${spec.error}`
  const priority = priorityArg(a.priority)
  if (typeof priority !== 'string') return `engine_run refused: ${priority.error}`
  const request: EngineJobRequest & { holder: LeaseHolder } = {
    holder,
    suites: listArg(a.suites),
    tree: spec,
    native: boolArg(a.native, false),
    capture: boolArg(a.capture, false),
    priority,
    budgetMs: intArg(a.budgetMs),
    displayShared: boolArg(a.displayShared, false),
    keepTree: boolArg(a.keepTree, false),
    label: typeof a.label === 'string' && a.label.trim().length > 0 ? a.label.trim().slice(0, 80) : null,
  }
  const service = EngineJobService.for(projectRoot)
  const job = await service.submit(request)
  if ('refused' in job) return `engine_run refused: ${job.refused}`
  if (job.state === 'failed') return `engine_run failed before it ran: ${job.error ?? 'unknown'}\n${json({ id: job.id, tree: job.request.tree.label })}`
  if (!boolArg(a.wait, true)) {
    return json({
      id: job.id,
      state: job.state,
      queuedAt: job.queuedAt,
      tree: job.request.tree.label,
      priority: job.request.priority,
      hint: 'op:"engine_result" {id} reads the run when it is done; op:"engine_jobs" shows the queue and the workers; op:"engine_cancel" {id} ends it',
    })
  }
  const manifest = readEngineManifest(projectRoot)
  const selected = manifest.suites.filter(s => request.suites.length === 0 || request.suites.includes(s.name))
  const own = request.budgetMs ?? selected.reduce((sum, s) => sum + s.timeoutMs, 0) + manifest.defaults.importTimeoutMs
  const snapshot = service.jobs()
  const queuedAhead = snapshot.queued.length + snapshot.running.length
  const waitMs = intArg(a.waitMs) ?? own * Math.max(1, queuedAhead) + ENGINE_WAIT_GRACE_MS
  const settled = await service.wait(job.id, waitMs)
  if (settled && settled.record && settled.state !== 'queued' && settled.state !== 'running') {
    return json(withTails(settled.record, intArg(a.tailChars) ?? ENGINE_DEFAULT_TAIL_CHARS))
  }
  return json({
    id: job.id,
    state: settled?.state ?? job.state,
    note: `still ${settled?.state ?? job.state} after ${waitMs} ms — op:"engine_result" {id} reads it when done; op:"engine_cancel" {id} ends it`,
  })
}

async function engineMedia(kind: 'capture' | 'profile', a: Args, projectRoot: string, holder: LeaseHolder): Promise<string> {
  try {
    const spec = parseEngineTreeSpec(a.tree)
    if ('error' in spec) throw new Error(spec.error)
    const priority = priorityArg(a.priority ?? (kind === 'profile' ? 'profile' : ENGINE_DEFAULT_PRIORITY))
    if (typeof priority !== 'string') throw new Error(priority.error)
    const { parseEngineMediaRequest } = await import('./media.js')
    const media = parseEngineMediaRequest(kind, a, projectRoot)
    const request: EngineJobRequest = {
      holder,
      suites: [],
      tree: spec,
      native: media.route === 'display',
      capture: kind === 'capture',
      priority,
      budgetMs: intArg(a.budgetMs),
      displayShared: boolArg(a.displayShared, false),
      keepTree: boolArg(a.keepTree, false),
      label: typeof a.label === 'string' ? a.label.trim().slice(0, 80) : null,
      media,
    }
    const service = EngineJobService.for(projectRoot)
    const job = await service.submit(request)
    if ('refused' in job) throw new Error(job.refused)
    if (!boolArg(a.wait, true)) return json({ id: job.id, state: job.state, tree: job.request.tree.label })
    const snapshot = service.jobs()
    const ahead = Math.max(1, snapshot.queued.length + snapshot.running.length)
    const waitMs = intArg(a.waitMs) ?? ((request.budgetMs ?? 240_000) + service.manifest().defaults.importTimeoutMs) * ahead + ENGINE_WAIT_GRACE_MS
    const settled = await service.wait(job.id, waitMs)
    if (settled?.record && settled.state !== 'queued' && settled.state !== 'running') {
      return json(withTails(settled.record, intArg(a.tailChars) ?? ENGINE_DEFAULT_TAIL_CHARS))
    }
    return json({ id: job.id, state: settled?.state ?? job.state, note: 'The job still owns its worker; engine_result reads it and engine_cancel ends it.' })
  } catch (e) {
    return json({ error: `engine_${kind} refused: ${(e as Error).message}` })
  }
}

async function engineCheck(a: Args, projectRoot: string): Promise<string> {
  const service = EngineJobService.for(projectRoot)
  const exe = await service.executable()
  if ('error' in exe) return `engine_check refused: no Godot executable — ${exe.error}`
  const files = listArg(a.files)
  const checkArgs: EngineCheckArgs = {
    files: files.length > 0 ? files : undefined,
    all: boolArg(a.all, false),
    tree: a.tree,
    shaders: a.shaders === undefined ? undefined : boolArg(a.shaders, true),
    parallel: intArg(a.parallel) ?? undefined,
    run: typeof a.run === 'string' ? a.run : undefined,
  }
  return json(await runEngineCheck(projectRoot, checkArgs, { executable: exe.resolved }))
}

async function engineQuery(op: string, a: Args, projectRoot: string): Promise<unknown> {
  const timeoutMs = op === 'engine_signal_wait' ? Math.min(120000, intArg(a.timeout_ms) ?? 5000) + 2000 : undefined
  const selector = typeof a.instance === 'string' ? a.instance.trim() : ''
  const service = selector.length > 0 ? EngineJobService.peek(projectRoot) : undefined
  const road = service?.queryRoad(selector) ?? null
  let args = a
  if (road && service) {
    const job = { id: road.job.id, state: road.job.state, label: road.job.request.label, stage: road.job.currentSuite }
    if (road.kind === 'debugger') {
      if (op !== 'engine_scene_tree') return { ok: false, error: { code: 'NOT_OVER_DEBUGGER', message: `only the scene tree is read over the engine debugger; ${op} needs a bridged worker (an engine_run job's instance)`, hint: 'op:"engine_run" workers carry the bridge that serves node reads, calls and signal waits' }, job }
      return service.sceneTreeOverDebugger(selector, a)
    }
    if (road.kind === 'waiting') return { ok: false, error: { code: 'ENGINE_BOOTING', message: road.message, hint: road.hint }, job }
    if (road.kind === 'none') return { ok: false, error: { code: 'NO_QUERY_ROAD', message: road.message, hint: road.hint }, job }
    args = { ...a, instance: road.instance }
  }
  const answer = await requestVulcanInstance(projectRoot, op, args, timeoutMs)
  const instance = typeof args.instance === 'string' ? args.instance : ''
  if (!answer.ok && answer.error.code === 'INSTANCE_NOT_FOUND' && instance.length > 0) {
    const booting = liveEngines().find(engine => engine.bridge?.id === instance)
    if (booting) return { ok: false, error: { code: 'BRIDGE_BOOTING', message: `worker ${instance} (engine job ${booting.label}) is booting; its bridge has not published its descriptor yet`, hint: 'ask again in a moment; op:"engine_jobs" lists the instance once its bridge is up' }, ...(road ? { job: { id: road.job.id, state: road.job.state } } : {}) }
  }
  return answer
}

export async function runEngineOp(op: string, args: Args | undefined, projectRoot: string, holder: LeaseHolder = projectLeaseHolder()): Promise<string> {
  const a = args ?? {}
  switch (op) {
    case 'lease_take': {
      const paths = listArg(a.paths)
      if (paths.length === 0) return 'lease_take needs {paths:[...]}: project files, or a directory with a trailing slash; no globs'
      return json(await takeProjectLeases(projectRoot, paths, holder))
    }
    case 'lease_release':
      return json(await releaseProjectLeases(projectRoot, holder, a.paths === undefined ? undefined : listArg(a.paths)))
    case 'lease_list':
      return json({ ok: true, ...await describeProjectLeases(projectRoot, { agentId: typeof a.agentId === 'string' ? a.agentId : undefined, sessionId: typeof a.sessionId === 'string' ? a.sessionId : undefined }) })
    case 'engine_scene_tree':
    case 'engine_node_get':
    case 'engine_node_call':
    case 'engine_signal_wait':
      return json(await engineQuery(op, a, projectRoot))
    case 'engine_run':
      return engineRun(a, projectRoot, holder)
    case 'engine_check':
      return engineCheck(a, projectRoot)
    case 'engine_capture':
      return engineMedia('capture', a, projectRoot, holder)
    case 'engine_profile':
      return engineMedia('profile', a, projectRoot, holder)
    case 'engine_frames': {
      try {
        const { runEngineFrames } = await import('./frames.js')
        return json(await runEngineFrames(a, projectRoot))
      } catch (e) {
        return json({ error: `engine_frames refused: ${(e as Error).message}` })
      }
    }
    case 'engine_jobs': {
      const service = EngineJobService.for(projectRoot)
      return json({ ...service.jobs(), runsOnDisk: listEngineRunIds(projectRoot).slice(0, 20) })
    }
    case 'engine_cancel': {
      const id = typeof a.id === 'string' ? a.id.trim() : ''
      if (id.length === 0) return 'engine_cancel needs {id} — op:"engine_jobs" lists the queued and running jobs'
      return json(await EngineJobService.for(projectRoot).cancel(id))
    }
    case 'engine_result': {
      const id = typeof a.id === 'string' ? a.id.trim() : ''
      if (id.length === 0) {
        const ids = listEngineRunIds(projectRoot).slice(0, 10)
        return `engine_result needs {id} — runs on disk: ${ids.length > 0 ? ids.join(', ') : 'none yet (op:"engine_run" makes one)'}`
      }
      const record = EngineJobService.for(projectRoot).result(id)
      if (!record) {
        const ids = listEngineRunIds(projectRoot).slice(0, 10)
        return `no run ${id} under .mercury/engine/runs — recent: ${ids.length > 0 ? ids.join(', ') : 'none'}`
      }
      return json(withTails(record, intArg(a.tail) ?? ENGINE_RESULT_TAIL_CHARS))
    }
    default:
      return `unknown engine op ${op}`
  }
}
