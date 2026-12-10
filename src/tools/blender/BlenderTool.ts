import { readFileSync, statSync } from 'node:fs'
import * as path from 'node:path'
import { z } from 'zod/v4'
import { listedTool } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { getCwd } from '../../platform/files/cwd.js'
import { checkReadPermissionForTool, leaseDenialForProgram } from '../../permissions/rules/filesystem.js'
import { inlineScriptWriteTargets } from '../../permissions/rules/shellProtectedPaths.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import {
  blenderBridgeVerb,
  blenderBridgeVerbNames,
} from '../../integrations/blender-protocol/bridgeProtocol.js'
import { getBlenderToolDescription } from './prompt.js'
import { SHOWN_AT_MOST, SHOW_SHAPE_RULE, parseShowList, showTargets, type ShowEntry, type ShownPart } from './show.js'
import { summarizeBridgeArgs } from '../kit/bridgeText.js'
import { BLENDER_TOOL_META } from '../kit/meta/blender.js'
import { BLENDER_TOOL_NAME } from '../kit/names/blender.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    op: z.string().describe('Blender operation, from the ops list.'),
    args: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('The operation\'s arguments.'),
  }),
)

type SchemaType = ReturnType<typeof inputSchema>
export type Input = z.infer<SchemaType>
export type Output = {
  op: string
  result: string
  shown?: ShownPart[]
}

const SCRIPT_READ_BYTES = 262_144
export const LOCAL_OPS = new Set(['blender_status', 'blender_bridge_install', 'blender_bridge_uninstall'])
const LOCAL_MUTATES = new Set(['blender_bridge_install', 'blender_bridge_uninstall'])

function readTargets(input: Input): string[] {
  if (!blenderBridgeVerb(input.op)) return []
  const args = input.args
  const blend = typeof args?.blend === 'string' ? args.blend : undefined
  const named = typeof args?.path === 'string' && (input.op === 'blend_open' || blend === undefined) ? args.path : undefined
  const script = input.op === 'python_run' && typeof args?.script === 'string' ? args.script : undefined
  return [
    ...[blend, named, script]
      .filter((target): target is string => target !== undefined && target.length > 0)
      .map(target => path.resolve(getCwd(), target)),
    ...showTargets(showEntriesOf(input).slice(0, SHOWN_AT_MOST)),
  ]
}

export function showEntriesOf(input: Input): ShowEntry[] {
  if (input.op === 'render_still') {
    const target = input.args?.show === true ? input.args.outputPath : undefined
    return typeof target === 'string' && target.length > 0 ? [{ path: target }] : []
  }
  if (input.op !== 'python_run') return []
  const parsed = parseShowList(input.args?.show)
  return 'entries' in parsed ? parsed.entries : []
}

function showNamed(entries: readonly ShowEntry[], cap = 160): string {
  const names = entries.map(entry => entry.path).join(', ')
  return names.length > cap ? names.slice(0, cap - 1) + '…' : names
}

function firstSourceLine(args: Record<string, unknown> | undefined): string {
  const source = typeof args?.source === 'string' ? args.source : ''
  const line = source.split('\n', 1)[0] ?? ''
  return line.length > 120 ? line.slice(0, 117) + '…' : line
}

function sourceBytes(args: Record<string, unknown> | undefined): number {
  return typeof args?.source === 'string' ? Buffer.byteLength(args.source, 'utf8') : 0
}

export function scriptOf(args: Record<string, unknown> | undefined): string | undefined {
  return typeof args?.script === 'string' && args.script.length > 0 ? args.script : undefined
}

function scriptText(script: string): string {
  try {
    const file = path.resolve(getCwd(), script)
    return statSync(file).size > SCRIPT_READ_BYTES ? '' : readFileSync(file, 'utf8')
  } catch (error) {
    passedOver(error)
    return ''
  }
}

export function leaseReachOf(input: Input): { text: string; written: string[] } {
  const args = input.args as Record<string, unknown> | undefined
  if (input.op !== 'python_run') return { text: '', written: typeof args?.outputPath === 'string' && args.outputPath !== '' ? [args.outputPath] : [] }
  const script = scriptOf(args)
  if (script !== undefined) return { text: '', written: inlineScriptWriteTargets(scriptText(script)) }
  const source = typeof args?.source === 'string' ? args.source : ''
  return { text: source, written: inlineScriptWriteTargets(source) }
}

export function argvOf(args: Record<string, unknown> | undefined): string[] {
  return Array.isArray(args?.argv) ? args.argv.filter((word): word is string => typeof word === 'string') : []
}

export function pythonRunShapeProblem(args: Record<string, unknown> | undefined): string | undefined {
  const hasSource = typeof args?.source === 'string' && args.source.length > 0
  const hasScript = scriptOf(args) !== undefined
  if (hasSource === hasScript) {
    return `python_run takes exactly one of source (Python text) or script (a file inside the working tree; argv, a list of strings, are its arguments) — got ${hasSource ? 'both' : 'neither'}. Nothing was sent to Blender.`
  }
  if (args?.argv !== undefined) {
    if (!hasScript) return 'python_run: argv comes only with script. Nothing was sent to Blender.'
    if (!Array.isArray(args.argv) || args.argv.some(word => typeof word !== 'string')) {
      return 'python_run: argv must be a list of strings. Nothing was sent to Blender.'
    }
  }
  if ('problem' in parseShowList(args?.show)) return `python_run: ${SHOW_SHAPE_RULE}. Nothing was sent to Blender.`
  return undefined
}

function scriptCallShown(args: Record<string, unknown> | undefined, cap = 160): string {
  const argv = argvOf(args)
  const shown = `${scriptOf(args) ?? ''}${argv.length > 0 ? ` -- ${argv.join(' ')}` : ''}`
  return shown.length > cap ? shown.slice(0, cap - 1) + '…' : shown
}

export const BlenderTool = listedTool({
  name: BLENDER_TOOL_NAME,
  get searchHint() {
    return 'Blender with no window, or a running one: run Python or a script, render a still, read the scene'
  },
  searchKeywords: ['headless', 'background'],
  maxResultSizeChars: 100_000,
  async description() {
    return 'Run Blender in the background with no window when no bridge answers, or drive a running Blender when one does: run Python or a script, render a still, read the scene and its objects, open a .blend, read the render state and the report tail'
  },
  async prompt() {
    return getBlenderToolDescription()
  },
  userFacingName: BLENDER_TOOL_META.userFacingName,
  shouldDefer: true,
  capability: {
    intents: [
      'inspect a blender scene: objects, render settings, reports',
      'open or verify a blend file in blender (bridge or headless -b)',
      'render a still frame from blender (bridge job or headless -b)',
      'run python with bpy inside blender (bridge or headless -b)',
      'check located blender, embedded python, and mercury bridge status',
    ],
    units: ['3d-scene'],
    class: 'mutation',
    operations: [...blenderBridgeVerbNames(), ...LOCAL_OPS],
    evidence: ['artifact'],
    cancellation: 'cooperative',
    latency: 'interactive',
    gate: 'MERCURY_BLENDER',
    conditions: [
      'a .blend file under the project, or a located Blender (MERCURY_BLENDER_BIN, a blender on PATH, the app bundle, Program Files)',
      'either a running Blender with the mercury_blender_bridge add-on installed and enabled, or a located Blender binary for the headless -b road (one process per call)',
    ],
  },
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly: BLENDER_TOOL_META.isReadOnly,
  async checkPermissions(input: Input, context) {
    const permission = context?.getAppState?.().toolPermissionContext
    if (permission !== undefined) {
      for (const target of readTargets(input)) {
        const read = checkReadPermissionForTool({ name: BLENDER_TOOL_NAME, getPath: () => target }, input, permission)
        if (read.behavior === 'deny') return read
      }
    }
    if (LOCAL_MUTATES.has(input.op)) {
      return {
        behavior: 'ask' as const,
        message:
          input.op === 'blender_bridge_install'
            ? `Blender mutate: ${input.op} — materializes the mercury_blender_bridge add-on, its token, and any port config.json into the user addon home (enabling it in Blender stays your act)`
            : `Blender mutate: ${input.op} removes the entire mercury_blender_bridge add-on directory (token and config included) from the user addon home`,
      }
    }
    const spec = blenderBridgeVerb(input.op)
    if (!spec || spec.cls === 'read') {
      return { behavior: 'allow' as const, updatedInput: input }
    }
    if (spec.cls === 'exec') {
      const reach = leaseReachOf(input)
      const leased = leaseDenialForProgram(reach.text, reach.written)
      if (leased !== null) return leased
      if (input.op === 'python_run') {
        const script = scriptOf(input.args)
        return {
          behavior: 'ask' as const,
          message:
            (script !== undefined
              ? `Blender exec: python_run (script ${scriptCallShown(input.args)}) — runs the file INSIDE Blender with full bpy authority `
              : `Blender exec: python_run (${sourceBytes(input.args)} bytes) — runs Python INSIDE Blender with full bpy authority `) +
            `(it can modify or delete scene data and write files as you; no sandbox, no preemption — a runaway script blocks Blender). ` +
            `With no bridge answering, a background Blender with no window is started for this call and ends with it.` +
            (showEntriesOf(input).length > 0 ? ` Shows: ${showNamed(showEntriesOf(input))}.` : '') +
            (script !== undefined ? '' : ` first line: ${firstSourceLine(input.args) || '(empty)'}`),
        }
      }
      return {
        behavior: 'ask' as const,
        message: `Blender exec: ${input.op}${summarizeBridgeArgs(input.args) ? ` (${summarizeBridgeArgs(input.args)})` : ''} — starts a render job in Blender; the durable result is the image file at outputPath (render_finished reports the end). With no bridge answering, a background Blender with no window renders it before the call returns, and ends.`,
      }
    }
    return {
      behavior: 'ask' as const,
      message: `Blender mutate: ${input.op}${summarizeBridgeArgs(input.args) ? ` (${summarizeBridgeArgs(input.args)})` : ''} switches the open .blend (no undo step; refuses with BLEND_DIRTY if there are unsaved changes). With no bridge answering, a background Blender with no window opens the file to check it and ends; nothing stays open.`,
    }
  },
  async validateInput(input: Input) {
    if (!input.op || input.op.trim().length === 0) {
      return { result: false as const, message: 'op is required', errorCode: 1 }
    }
    if (input.op === 'python_run') {
      const problem = pythonRunShapeProblem(input.args)
      if (problem) return { result: false as const, message: problem, errorCode: 2 }
    }
    return { result: true as const }
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseId: string) {
    if (output.shown !== undefined && output.shown.length > 0) {
      return {
        tool_use_id: toolUseId,
        type: 'tool_result' as const,
        content: [
          { type: 'text' as const, text: output.result },
          ...output.shown.flatMap(part =>
            part.kind === 'note'
              ? [{ type: 'text' as const, text: part.text }]
              : [
                  { type: 'text' as const, text: part.caption },
                  { type: 'image' as const, source: { type: 'base64' as const, media_type: part.mediaType, data: part.base64 } },
                ],
          ),
        ],
      }
    }
    return {
      tool_use_id: toolUseId,
      type: 'tool_result' as const,
      content: output.result,
    }
  },
  extractSearchText({ result }) {
    return result ?? ''
  },
})
