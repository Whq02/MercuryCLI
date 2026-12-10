import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type { ToolCall, ToolPermissionContext, ToolChecks } from '../kit/tool.js'
import { getCwd } from '../../platform/files/cwd.js'
import { assertLeasesAllowProgram, readDenialFilter, checkReadPermissionForTool, leaseDenialForProgram } from '../../permissions/rules/filesystem.js'
import {
  ASEPRITE_INSTALL_REMEDY,
  discoverSpriteFiles,
  probeAsepriteVersion,
  resolveAseprite,
  runAseprite,
  type AsepriteResolution,
} from '../../integrations/aseprite/asepriteApp.js'
import { SPRITE_CREATE_LUA, SPRITE_PROBE_LUA } from './luaScripts.js'
import { isArtOp, isArtRead, artAsk, artInputError } from './art.js'
import { runArt } from './runArt.js'
import { getErrnoCode } from '../../platform/errors/errors.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import type { Input, Output } from './AsepriteTool.js'
import { ASEPRITE_TOOL_NAME } from './prompt.js'

const TIMEOUTS = { status: 15_000, info: 15_000, create: 30_000, export: 60_000 } as const
const RUN_SCRIPT_DEFAULT_MS = 60_000
const RUN_SCRIPT_CAP_MS = 120_000

function realpathNearest(target: string): string {
  let existing = target
  const tail: string[] = []
  for (;;) {
    try {
      return tail.length === 0
        ? realpathSync(existing)
        : path.join(realpathSync(existing), ...tail)
    } catch (error) {
      if (getErrnoCode(error) !== 'ENOENT') logForDebugging(`aseprite: ${existing} could not be resolved (${getErrnoCode(error) ?? String(error)}), so the path is judged from its nearest folder that resolves`)
      const parent = path.dirname(existing)
      if (parent === existing) return target
      tail.unshift(path.basename(existing))
      existing = parent
    }
  }
}

function fencePath(label: string, p: string): { resolved?: string; refusal?: string } {
  const cwd = realpathNearest(path.resolve(getCwd()))
  const resolved = realpathNearest(path.resolve(path.resolve(getCwd()), p))
  if (resolved !== cwd && !resolved.startsWith(cwd + path.sep)) {
    return {
      refusal:
        `${label} must stay inside the working tree (${cwd}) — got ${resolved}. ` +
        `Nothing ran; move the target inside the tree (run-script can act elsewhere, behind its own ask).`,
    }
  }
  return { resolved }
}

function composeExportArgs(input: Input, fenced: { file: string; output: string; dataOutput?: string }): string[] {
  const args: string[] = []
  if (input.allLayers) args.push('--all-layers')
  for (const l of asList(input.layer)) args.push('--layer', l)
  for (const l of asList(input.ignoreLayer)) args.push('--ignore-layer', l)
  if (input.tag !== undefined) args.push('--tag', input.tag)
  if (input.frameRange !== undefined) args.push('--frame-range', input.frameRange)
  if (input.splitLayers) args.push('--split-layers')
  if (input.splitTags) args.push('--split-tags')
  if (input.trim) args.push('--trim')
  if (input.ignoreEmpty) args.push('--ignore-empty')
  if (input.mergeDuplicates) args.push('--merge-duplicates')
  args.push(fenced.file)
  if (input.scale !== undefined) args.push('--scale', String(input.scale))
  const sheetRoad = input.sheetType !== undefined || input.dataOutput !== undefined
  if (sheetRoad) {
    if (input.sheetType !== undefined) args.push('--sheet-type', input.sheetType)
    if (input.sheetColumns !== undefined) args.push('--sheet-columns', String(input.sheetColumns))
    if (input.sheetRows !== undefined) args.push('--sheet-rows', String(input.sheetRows))
    if (input.borderPadding !== undefined) args.push('--border-padding', String(input.borderPadding))
    if (input.shapePadding !== undefined) args.push('--shape-padding', String(input.shapePadding))
    if (input.innerPadding !== undefined) args.push('--inner-padding', String(input.innerPadding))
    if (fenced.dataOutput !== undefined) {
      args.push('--data', fenced.dataOutput)
      args.push('--format', input.dataFormat ?? 'json-hash')
    }
    args.push('--sheet', fenced.output)
  } else {
    args.push('--save-as', fenced.output)
  }
  return args
}

function outputsCensus(outputPath: string): string {
  try {
    const st = statSync(outputPath)
    return `${outputPath} (${st.size} bytes)`
  } catch (error) {
    passedOver(error)
  }
  const dir = path.dirname(outputPath)
  const base = path.basename(outputPath)
  const ext = path.extname(base)
  const stem = base.slice(0, base.length - ext.length)
  const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, ch => (ch === '{' || ch === '}' ? ch : `\\${ch}`))
  const withTemplates = escaped.replace(/\{[a-z0-9 _-]+\}/gi, '.*')
  const pattern = new RegExp(`^${withTemplates}\\d*${ext.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
  try {
    const hits = readdirSync(dir)
      .filter(name => pattern.test(name))
      .sort()
    if (hits.length === 0) return `${outputPath}: NOTHING LANDED (no file matches the name or its template expansion)`
    const shown = hits.slice(0, 20).map(name => {
      try {
        return `${name} (${statSync(path.join(dir, name)).size} bytes)`
      } catch {
        return name
      }
    })
    return `${hits.length} file(s) in ${dir}: ${shown.join(', ')}${hits.length > 20 ? ', …' : ''}`
  } catch {
    return `${outputPath}: NOTHING LANDED (directory unreadable)`
  }
}

function tailOf(s: string, lines = 6): string {
  const all = s.trim().split('\n')
  return all.slice(-lines).join('\n')
}

async function provenance(r: AsepriteResolution): Promise<string> {
  const probe = await probeAsepriteVersion(r.location.path)
  const version = probe.version ? `Aseprite ${probe.version}` : `version unknown (${probe.reason ?? 'unprobed'})`
  return `${version} · ${r.location.path} (${r.location.source} rung)`
}

async function runLua(
  bin: string,
  lua: string,
  opts: { file?: string; params?: Record<string, string>; timeoutMs: number; abortSignal?: AbortSignal },
): Promise<{ code: number; stdout: string; stderr: string; error?: string }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'mercury-aseprite-'))
  const scriptPath = path.join(dir, 'program.lua')
  writeFileSync(scriptPath, lua)
  try {
    const args: string[] = []
    if (opts.file !== undefined) args.push(opts.file)
    for (const [k, v] of Object.entries(opts.params ?? {})) {
      args.push('--script-param', `${k}=${v}`)
    }
    args.push('--script', scriptPath)
    return await runAseprite(bin, args, { timeoutMs: opts.timeoutMs, ...(opts.abortSignal ? { abortSignal: opts.abortSignal } : {}) })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function lastJsonLine(stdout: string): string | null {
  const lines = stdout.trim().split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim()
    if (line.startsWith('{') && line.endsWith('}')) return line
  }
  return null
}

function runFailure(op: string, r: { code: number; stdout: string; stderr: string; error?: string }): string {
  const parts = [`${op} failed: exit ${r.code}${r.error ? ` (${r.error})` : ''}`]
  const err = tailOf(r.stderr)
  const out = tailOf(r.stdout)
  if (err) parts.push(`stderr: ${err}`)
  if (out) parts.push(`stdout: ${out}`)
  return parts.join('\n')
}

async function runOp(input: Input, permission?: ToolPermissionContext, abortSignal?: AbortSignal): Promise<string> {
  const resolution = resolveAseprite()
  if (input.op === 'status') {
    const tree = path.resolve(getCwd())
    const sprites = discoverSpriteFiles(tree, permission === undefined ? undefined : readDenialFilter(permission, tree))
    const spriteLine =
      sprites.total === 0
        ? 'no sprite files in the working tree (bounded walk)'
        : `${sprites.total} sprite file(s) in the working tree${sprites.truncated > 0 ? ` (${sprites.truncated} beyond the listing cap)` : ''}: ${sprites.files.slice(0, 8).join(', ')}${sprites.files.length > 8 ? ', …' : ''}`
    if (resolution.state !== 'ok') {
      return [`aseprite: UNAVAILABLE`, resolution.note, `remedies: ${resolution.remedies.join(' · ')}`, spriteLine].join('\n')
    }
    return [`aseprite: ${await provenance(resolution)}`, spriteLine].join('\n')
  }
  if (resolution.state !== 'ok') {
    return `${input.op}: aseprite is unavailable — ${resolution.note}\n${ASEPRITE_INSTALL_REMEDY}`
  }
  const bin = resolution.location.path

  if (input.op === 'info') {
    if (!input.file) return 'info needs file: the sprite to census'
    const fenced = fencePath('info: file', input.file)
    if (fenced.refusal) return fenced.refusal
    const r = await runLua(bin, SPRITE_PROBE_LUA, { file: fenced.resolved, timeoutMs: TIMEOUTS.info, abortSignal })
    if (r.code !== 0) return runFailure('info', r)
    const json = lastJsonLine(r.stdout)
    if (json === null) {
      return `info: the probe printed no census — stdout tail:\n${tailOf(r.stdout) || '(empty)'}${r.stderr.trim() ? `\nstderr: ${tailOf(r.stderr)}` : ''}`
    }
    let pretty = json
    try {
      pretty = JSON.stringify(JSON.parse(json), null, 2)
    } catch (error) {
      passedOver(error)
    }
    return `${pretty}\n— ${input.file} · ${await provenance(resolution)}`
  }

  if (input.op === 'export') {
    if (!input.file || !input.output) return 'export needs file (the sprite) and output (the destination)'
    const file = fencePath('export: file', input.file)
    if (file.refusal) return file.refusal
    const output = fencePath('export: output', input.output)
    if (output.refusal) return output.refusal
    let dataOutput: string | undefined
    if (input.dataOutput !== undefined) {
      const fenced = fencePath('export: dataOutput', input.dataOutput)
      if (fenced.refusal) return fenced.refusal
      dataOutput = fenced.resolved
    }
    if (input.dataFormat !== undefined && input.dataOutput === undefined) {
      return 'export: dataFormat rides dataOutput — name the JSON destination too'
    }
    const args = composeExportArgs(input, {
      file: file.resolved!,
      output: output.resolved!,
      ...(dataOutput !== undefined ? { dataOutput } : {}),
    })
    const r = await runAseprite(bin, args, { timeoutMs: TIMEOUTS.export, ...(abortSignal ? { abortSignal } : {}) })
    if (r.code !== 0) return runFailure('export', r)
    const lines = [`exported ${input.file} → ${outputsCensus(output.resolved!)}`]
    if (dataOutput !== undefined) lines.push(`metadata → ${outputsCensus(dataOutput)}`)
    if (r.stdout.trim()) lines.push(tailOf(r.stdout))
    lines.push(`— ${await provenance(resolution)}`)
    return lines.join('\n')
  }

  if (input.op === 'create') {
    if (!input.output || input.width === undefined || input.height === undefined) {
      return 'create needs output, width and height'
    }
    if (!Number.isInteger(input.width) || !Number.isInteger(input.height) || input.width < 1 || input.height < 1 || input.width > 65_535 || input.height > 65_535) {
      return 'create: width/height must be integers in 1..65535'
    }
    const output = fencePath('create: output', input.output)
    if (output.refusal) return output.refusal
    const r = await runLua(bin, SPRITE_CREATE_LUA, {
      params: {
        output: output.resolved!,
        width: String(input.width),
        height: String(input.height),
        mode: input.colorMode ?? 'rgb',
      },
      timeoutMs: TIMEOUTS.create,
      abortSignal,
    })
    if (r.code !== 0) return runFailure('create', r)
    const json = lastJsonLine(r.stdout)
    if (json !== null && json.includes('"error"')) return `create refused: ${json}`
    return [
      `created ${input.output} (${input.width}x${input.height} ${input.colorMode ?? 'rgb'}) → ${outputsCensus(output.resolved!)}`,
      `— ${await provenance(resolution)}`,
    ].join('\n')
  }

  if (!input.source || input.source.trim().length === 0) {
    return 'run-script needs source: the Lua to execute'
  }
  const file = input.file !== undefined ? path.resolve(getCwd(), input.file) : undefined
  const timeoutMs = Math.min(input.timeoutMs ?? RUN_SCRIPT_DEFAULT_MS, RUN_SCRIPT_CAP_MS)
  const r = await runLua(bin, input.source, {
    ...(file !== undefined ? { file } : {}),
    params: input.params,
    timeoutMs,
    abortSignal,
  })
  if (r.code !== 0) return runFailure('run-script', r)
  const lines = [r.stdout.trim() || '(no output)']
  if (r.stderr.trim()) lines.push(`stderr: ${tailOf(r.stderr)}`)
  lines.push(`— ${await provenance(resolution)}`)
  return lines.join('\n')
}

export const asepriteCall: ToolCall<Input, Output> = async (input, context) => {
  let result: string
  if (input.op !== 'status' && input.op !== 'info' && !isArtRead(input.op)) {
    const reach = leaseReachOf(input)
    assertLeasesAllowProgram(reach.text, reach.written)
  }
  try {
    if (isArtOp(input.op)) {
      const resolution = resolveAseprite()
      if (resolution.state === 'ok') return { data: { op: input.op, ...await runArt(input, resolution.location.path, fencePath, context?.abortController?.signal) } }
      result = `${input.op}: aseprite is unavailable — ${resolution.note}\n${ASEPRITE_INSTALL_REMEDY}`
    } else result = await runOp(input, context?.getAppState?.().toolPermissionContext, context?.abortController?.signal)
  } catch (err) {
    result = `${input.op} failed: ${(err as Error).message}${isArtOp(input.op) ? '' : `\n${ASEPRITE_INSTALL_REMEDY}`}`
  }
  const output: Output = { op: input.op, result }
  return { data: output }
}

function readTargets(input: Input): string[] {
  const named = [
    input.op === 'status' || input.op === 'create' ? undefined : input.file,
    input.op === 'palette-check' && typeof input.palette === 'string' ? input.palette : undefined,
  ]
  return named
    .filter((target): target is string => typeof target === 'string' && target.length > 0)
    .map(target => path.resolve(getCwd(), target))
}

function asList(v: string | string[] | undefined): string[] {
  if (v === undefined) return []
  return Array.isArray(v) ? v : [v]
}

const LUA_WRITES = [
  /\bsave(?:Copy)?As\s*\(\s*(['"])([^'"\r\n]+)\1/g,
  /\bio\.open\s*\(\s*(['"])([^'"\r\n]+)\1\s*,\s*['"][^'"\r\n]*[wa+]/g,
  /\bos\.(?:remove|rename)\s*\(\s*(['"])([^'"\r\n]+)\1/g,
  /\bos\.rename\s*\(\s*(['"])[^'"\r\n]+\1\s*,\s*(['"])([^'"\r\n]+)\2/g,
]

function leaseReachOf(input: Input): { text: string; written: string[] } {
  const scripted = input.op === 'run-script'
  const text = scripted ? input.source ?? '' : ''
  const named = [isArtOp(input.op) || scripted ? input.file : undefined, input.op === 'export' || input.op === 'create' ? input.output : undefined, input.op === 'export' ? input.dataOutput : undefined]
  return { text, written: [...named.filter((target): target is string => typeof target === 'string' && target !== ''), ...LUA_WRITES.flatMap(call => [...text.matchAll(call)].map(found => found.at(-1)!))] }
}

function firstSourceLine(source: string | undefined): string {
  const line = (source ?? '').split('\n', 1)[0] ?? ''
  return line.length > 120 ? line.slice(0, 117) + '…' : line
}

function sourceBytes(source: string | undefined): number {
  return typeof source === 'string' ? Buffer.byteLength(source, 'utf8') : 0
}

function exportOptionsSummary(input: Input): string {
  const parts: string[] = []
  if (input.sheetType !== undefined || input.dataOutput !== undefined) parts.push(`sheet ${input.sheetType ?? 'default layout'}`)
  if (input.scale !== undefined) parts.push(`scale ${input.scale}`)
  if (input.tag !== undefined) parts.push(`tag ${input.tag}`)
  if (input.frameRange !== undefined) parts.push(`frames ${input.frameRange}`)
  if (input.splitLayers) parts.push('split-layers')
  if (input.splitTags) parts.push('split-tags')
  const layers = asList(input.layer)
  if (layers.length > 0) parts.push(`layers ${layers.join('+')}`)
  return parts.join(', ')
}

export const asepriteChecks = {
  async checkPermissions(input: Input, context) {
    if (isArtOp(input.op)) {
      const error = artInputError(input)
      if (error) return { behavior: 'deny' as const, message: error, decisionReason: { type: 'other' as const, reason: error } }
    }
    const permission = context?.getAppState?.().toolPermissionContext
    if (permission !== undefined) {
      for (const target of readTargets(input)) {
        const read = checkReadPermissionForTool({ name: ASEPRITE_TOOL_NAME, getPath: () => target }, input, permission)
        if (read.behavior === 'deny') return read
      }
    }
    if (isArtRead(input.op) || input.op === 'status' || input.op === 'info') return { behavior: 'allow' as const, updatedInput: input }
    const reach = leaseReachOf(input)
    const leased = leaseDenialForProgram(reach.text, reach.written)
    if (leased !== null) return leased
    if (isArtOp(input.op)) return { behavior: 'ask' as const, message: artAsk(input) }
    if (input.op === 'export') {
      const opts = exportOptionsSummary(input)
      return {
        behavior: 'ask' as const,
        message: `Aseprite export: ${input.file ?? '(file missing)'} → ${input.output ?? '(output missing)'}${input.dataOutput ? ` + ${input.dataOutput}` : ''}${opts ? ` (${opts})` : ''} — writes the named file(s) inside the working tree; the result verifies the bytes landed`,
      }
    }
    if (input.op === 'create') {
      return {
        behavior: 'ask' as const,
        message: `Aseprite create: ${input.output ?? '(output missing)'} (${input.width ?? '?'}x${input.height ?? '?'} ${input.colorMode ?? 'rgb'}) — writes a new sprite file at the named destination`,
      }
    }
    return {
      behavior: 'ask' as const,
      message:
        `Aseprite exec: run-script (${sourceBytes(input.source)} bytes${input.file ? ` against ${input.file}` : ''}) — runs Lua in Aseprite's batch mode with the app's full script authority ` +
        `(it can modify sprites and write files as you; no sandbox beyond the bounded deadline). ` +
        `first line: ${firstSourceLine(input.source) || '(empty)'}`,
    }
  },
  async validateInput(input: Input) {
    if (isArtOp(input.op)) {
      const error = artInputError(input)
      if (error) return { result: false as const, message: error, errorCode: 1 }
    }
    if (!input.op || String(input.op).trim().length === 0) {
      return { result: false as const, message: 'op is required', errorCode: 1 }
    }
    return { result: true as const }
  },
} satisfies ToolChecks<Input>
