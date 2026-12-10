import { readFileSync, realpathSync, statSync } from 'node:fs'
import * as path from 'node:path'
import type { ToolCall } from '../kit/tool.js'
import { getCwd } from '../../platform/files/cwd.js'
import { getErrnoCode } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { imageDimensionsFromHeader } from '../../platform/images/imageProcessorJs.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { probeLoopbackPortReachable } from '../../platform/network/loopbackReachable.js'
import { assertLeasesAllowProgram, checkReadPermissionForTool } from '../../permissions/rules/filesystem.js'
import { getBlenderBridgeClient, blenderBridgeHint } from '../../integrations/blender/bridgeClient.js'
import { formatHeadlessWindowRefusal, isHeadlessRenderJobRequest, runBlenderHeadlessOp } from '../../integrations/blender/headlessRunner.js'
import { blenderBridgeVerb, blenderBridgeVerbNames } from '../../integrations/blender-protocol/bridgeProtocol.js'
import { locateBlender } from '../../integrations/blender-protocol/blenderProject.js'
import { blenderBridgeEnabled, blenderBridgePort } from '../../integrations/blender-protocol/bridgeGates.js'
import { imageReadCaptions, readImageWithTokenBudget } from '../read/call/image.js'
import { hasImageSignature } from '../read/call/target.js'
import { getDefaultFileReadingLimits } from '../read/call/fileReadLimits.js'
import { SHOWN_AT_MOST, showTargets, type ShowEntry, type ShownPart } from './show.js'
import { formatBridgeResult } from '../kit/bridgeText.js'
import { BLENDER_TOOL_NAME } from '../kit/names/blender.js'
import { type Input, type Output, LOCAL_OPS, showEntriesOf, scriptOf, leaseReachOf, argvOf, pythonRunShapeProblem } from './BlenderTool.js'

const PATH_ARGS: Record<string, string> = { blend_open: 'path', render_still: 'outputPath' }

type FileStamp = { mtimeMs: number; ctimeMs: number; size: number } | null

function stampOf(file: string, strict = false): FileStamp {
  try {
    const st = statSync(file)
    return st.isFile() ? { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size } : null
  } catch (error) {
    if (getErrnoCode(error) === 'ENOENT') return null
    if (strict) throw error
    passedOver(error)
    return null
  }
}

function stampShown(entries: readonly ShowEntry[]): FileStamp[] {
  return showTargets(entries.slice(0, SHOWN_AT_MOST)).map(file => stampOf(file))
}

async function readShown(entries: readonly ShowEntry[], before: readonly FileStamp[], readDenied: (file: string) => string | undefined): Promise<ShownPart[]> {
  const parts: ShownPart[] = []
  const files = showTargets(entries.slice(0, SHOWN_AT_MOST))
  for (const [index, file] of files.entries()) {
    const denial = readDenied(file)
    if (denial !== undefined) {
      parts.push({ kind: 'note', text: denial })
      continue
    }
    const entry = entries[index]!
    try {
      const after = stampOf(file, true)
      if (after === null) {
        parts.push({ kind: 'note', text: `show: ${entry.path} was not written` })
        continue
      }
      if (!hasImageSignature(file)) {
        parts.push({ kind: 'note', text: `show: ${entry.path} is not a picture (png, jpeg, gif or webp)` })
        continue
      }
      const was = before[index] ?? null
      const stale = was !== null && was.mtimeMs === after.mtimeMs && was.ctimeMs === after.ctimeMs && was.size === after.size
      let crop = entry.crop
      if (crop === undefined && entry.scale !== undefined && entry.scale !== 1) {
        const whole = imageDimensionsFromHeader(readFileSync(file))
        if (whole !== null) crop = [0, 0, whole.width, whole.height]
      }
      const scale = crop === undefined ? 1 : (entry.scale ?? 1)
      const read = await readImageWithTokenBudget(file, getDefaultFileReadingLimits().maxTokens, undefined, crop, scale)
      const captions = imageReadCaptions(file, read.file.dimensions, read.cropped, scale)
      if (captions.length === 0) captions.push(`[Image source: ${file}]`)
      if (stale) captions.push('(not written by this call)')
      parts.push({ kind: 'picture', caption: captions.join('\n'), base64: read.file.base64, mediaType: read.file.type })
    } catch (err) {
      parts.push({ kind: 'note', text: `show: ${entry.path}: ${err instanceof Error ? err.message : String(err)}` })
    }
  }
  if (entries.length > SHOWN_AT_MOST) {
    parts.push({ kind: 'note', text: `show: ${SHOWN_AT_MOST} pictures at most ride one answer; not shown: ${entries.slice(SHOWN_AT_MOST).map(entry => entry.path).join(', ')}` })
  }
  return parts
}

function realpathNearest(target: string): string {
  let existing = target
  const tail: string[] = []
  for (;;) {
    try {
      return tail.length === 0
        ? realpathSync(existing)
        : path.join(realpathSync(existing), ...tail)
    } catch (error) {
      if (getErrnoCode(error) !== 'ENOENT') logForDebugging(`blender: ${existing} could not be resolved (${getErrnoCode(error) ?? String(error)}), so the path is judged from its nearest folder that resolves`)
      const parent = path.dirname(existing)
      if (parent === existing) return target
      tail.unshift(path.basename(existing))
      existing = parent
    }
  }
}

function resolveInsideTree(
  op: string,
  key: string,
  rawPath: string,
): { resolved?: string; refusal?: string } {
  const cwd = realpathNearest(path.resolve(getCwd()))
  const resolved = realpathNearest(path.resolve(path.resolve(getCwd()), rawPath))
  if (resolved !== cwd && !resolved.startsWith(cwd + path.sep)) {
    return {
      refusal:
        `${op}: ${key} must stay inside the working tree (${cwd}) — got ${resolved}. ` +
        `Nothing was sent to Blender; move the target inside the tree (python_run can act elsewhere, behind its own ask).`,
    }
  }
  return { resolved }
}

function fencePathArgs(
  op: string,
  args: Record<string, unknown> | undefined,
): { args?: Record<string, unknown>; refusal?: string } {
  if (!args) return { args }
  const next: Record<string, unknown> = { ...args }
  const primaryKey = PATH_ARGS[op]
  if (primaryKey && typeof next[primaryKey] === 'string') {
    const check = resolveInsideTree(op, primaryKey, next[primaryKey] as string)
    if (check.refusal) return { refusal: check.refusal }
    next[primaryKey] = check.resolved
  }
  if (op === 'python_run' && typeof next.script === 'string' && next.script.length > 0) {
    const check = resolveInsideTree(op, 'script', next.script)
    if (check.refusal) return { refusal: check.refusal }
    next.script = check.resolved
  }
  if (typeof next.blend === 'string') {
    const check = resolveInsideTree(op, 'blend', next.blend)
    if (check.refusal) return { refusal: check.refusal }
    next.blend = check.resolved
  } else if (op !== 'blend_open' && typeof next.path === 'string') {
    const check = resolveInsideTree(op, 'path', next.path)
    if (check.refusal) return { refusal: check.refusal }
    next.path = check.resolved
  }
  return { args: next }
}

type RoadTrace = { road?: 'headless' | 'bridge'; taken?: boolean }

async function shownAfter(
  input: Input,
  entries: readonly ShowEntry[],
  before: ReturnType<typeof stampShown>,
  trace: RoadTrace,
  readDenied: (file: string) => string | undefined,
): Promise<ShownPart[]> {
  if (entries.length === 0 || trace.road === undefined) return []
  if (input.op === 'render_still' && trace.road === 'bridge') {
    return trace.taken ? [{ kind: 'note', text: `show: the picture is not written yet; it will land at ${showTargets(entries)[0]}` }] : []
  }
  return readShown(entries, before, readDenied)
}

function scriptAsBridgeSource(script: string, argv: string[]): string {
  return [
    'def _mercury_run_script():',
    '    import sys, types',
    `    script = ${JSON.stringify(script)}`,
    '    saved = sys.argv',
    '    saved_main = sys.modules.get("__main__")',
    '    main = types.ModuleType("__main__")',
    '    main.__file__ = script',
    '    names = main.__dict__',
    '    try:',
    `        sys.argv = [saved[0] if saved else "blender", "--python", script, "--"] + ${JSON.stringify(argv)}`,
    '        sys.modules["__main__"] = main',
    '        with open(script, "rb") as handle:',
    '            code = compile(handle.read(), script, "exec")',
    '        exec(code, names)',
    '    finally:',
    '        sys.argv = saved',
    '        if saved_main is None:',
    '            sys.modules.pop("__main__", None)',
    '        else:',
    '            sys.modules["__main__"] = saved_main',
    '    return names',
    'try:',
    '    _mercury_script_names = _mercury_run_script()',
    '    if "result" in _mercury_script_names:',
    '        result = _mercury_script_names["result"]',
    '    del _mercury_script_names',
    'finally:',
    '    del _mercury_run_script',
  ].join('\n')
}

async function runLocalOp(op: string): Promise<string> {
  const installer = await import('../../integrations/blender/bridgeInstaller.js')
  switch (op) {
    case 'blender_status':
      return installer.describeBlenderBridgeStatus()
    case 'blender_bridge_install':
      return installer.applyBlenderBridgeInstall()
    case 'blender_bridge_uninstall':
      return installer.applyBlenderBridgeUninstall()
    default:
      return `unknown local op ${op}`
  }
}

function withoutShow(args: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (args === undefined || !('show' in args)) return args
  const { show: _shown, ...rest } = args
  return rest
}

async function runOp(input: Input, abortSignal?: AbortSignal, trace?: RoadTrace): Promise<string> {
  if (LOCAL_OPS.has(input.op)) return runLocalOp(input.op)
  const spec = blenderBridgeVerb(input.op)
  if (!spec) {
    return `unknown op "${input.op}" — the wire verbs: ${blenderBridgeVerbNames().join(', ')}; local: blender_status, blender_bridge_install, blender_bridge_uninstall (the tool description carries the full catalog)`
  }
  if (input.op === 'python_run') {
    const problem = pythonRunShapeProblem(input.args)
    if (problem) return problem
  }
  const fenced = fencePathArgs(input.op, withoutShow(input.args))
  if (fenced.refusal) return fenced.refusal
  if (!blenderBridgeEnabled()) {
    return `the Blender bridge is not available here (flag off, no addon home resolves, or no session token on disk: op:"blender_bridge_install" writes it) — op:"blender_status" explains`
  }
  const port = blenderBridgePort()
  const client = getBlenderBridgeClient()
  const bridgeReachable =
    client !== null &&
    (client.status() === 'ready' || (await probeLoopbackPortReachable(port)))
  if (!bridgeReachable) {
    const census = locateBlender()
    if (census.blender) {
      if (isHeadlessRenderJobRequest(input.op, fenced.args)) {
        return formatHeadlessWindowRefusal(port)
      }
      const blend =
        typeof fenced.args?.blend === 'string'
          ? fenced.args.blend
          : input.op !== 'blend_open' && typeof fenced.args?.path === 'string'
            ? fenced.args.path
            : undefined
      if (trace) trace.road = 'headless'
      return runBlenderHeadlessOp({
        bin: census.blender.path,
        op: input.op,
        args: fenced.args,
        blend,
        abortSignal,
      })
    }
    if (!client) {
      return `the Blender bridge is not available here (flag off, no addon home resolves, or no session token on disk: op:"blender_bridge_install" writes it) — op:"blender_status" explains`
    }
  }
  const bridgeScript = input.op === 'python_run' ? scriptOf(fenced.args) : undefined
  const wireArgs =
    bridgeScript !== undefined ? { source: scriptAsBridgeSource(bridgeScript, argvOf(fenced.args)) } : fenced.args
  if (trace) trace.road = 'bridge'
  const r = await client.request(input.op, wireArgs, 30_000, abortSignal)
  if (trace) trace.taken = r.ok
  let text: string
  if (r.ok) {
    text = formatBridgeResult(r.result)
  } else {
    text = `${input.op} failed: [${r.error.code}] ${r.error.message}${r.error.hint ? `\nhint: ${r.error.hint}` : ''}`
  }
  const events = client.drainEvents()
  if (events.length > 0) {
    const shown = events.slice(-8)
    text +=
      `\n\nevents (${events.length}):\n` +
      shown.map(e => `· ${e.event}: ${formatBridgeResult(e.data).slice(0, 200)}`).join('\n')
  }
  return `road: bridge (127.0.0.1:${port})\n${text}`
}

export const blenderCall: ToolCall<Input, Output> = async (input, context) => {
  let result: string
  const entries = showEntriesOf(input)
  const before = entries.length > 0 ? stampShown(entries) : []
  const trace: RoadTrace = {}
  if (blenderBridgeVerb(input.op)?.cls === 'exec') {
    const reach = leaseReachOf(input)
    assertLeasesAllowProgram(reach.text, reach.written)
  }
  try {
    result = await runOp(input, context?.abortController?.signal, trace)
  } catch (err) {
    result = `${input.op} failed: ${(err as Error).message}\nhint: ${blenderBridgeHint(blenderBridgePort())}`
  }
  const shown = await shownAfter(input, entries, before, trace, target => {
    const permission = context?.getAppState?.().toolPermissionContext
    if (permission === undefined) return undefined
    const read = checkReadPermissionForTool({ name: BLENDER_TOOL_NAME, getPath: () => target }, input, permission)
    return read.behavior === 'deny' ? read.message : undefined
  })
  const output: Output = { op: input.op, result, ...(shown.length > 0 ? { shown } : {}) }
  return { data: output }
}
