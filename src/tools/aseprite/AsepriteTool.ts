import * as path from 'node:path'
import { z } from 'zod/v4'
import { listedTool } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { getCwd } from '../../platform/files/cwd.js'
import { checkReadPermissionForTool, leaseDenialForProgram } from '../../permissions/rules/filesystem.js'
import { ASEPRITE_TOOL_NAME, getAsepriteToolDescription } from './prompt.js'
import { ASEPRITE_TOOL_META } from '../kit/meta/aseprite.js'

import { ART_OPS, artAsk, artFields, artInputError, isArtOp, isArtRead, type ArtResult } from './art.js'

const OPS = ['status', 'info', 'export', 'create', 'run-script', ...ART_OPS] as const

const SHEET_TYPES = ['horizontal', 'vertical', 'rows', 'columns', 'packed'] as const

const inputSchema = lazySchema(() =>
  z.strictObject({
    op: z.enum(OPS).describe('Aseprite operation.'),
    ...artFields(),
    file: z
      .string()
      .optional()
      .describe('The sprite file (.aseprite/.ase) to act on; run-script: an optional sprite to open first'),
    output: z
      .string()
      .optional()
      .describe('export/create: the destination file; an export may place {layer}, {tag} or {frame} in the name'),
    scale: z.number().optional().describe('export: resize factor applied before saving. render/draw/parts: integer magnification of the returned PNG, nearest-neighbour; the sprite itself is never resized'),
    layer: z
      .union([z.string(), z.array(z.string())])
      .optional()
      .describe('export: include only these layers'),
    ignoreLayer: z
      .union([z.string(), z.array(z.string())])
      .optional()
      .describe('export: exclude these layers'),
    allLayers: z.boolean().optional().describe('export: include hidden layers too'),
    tag: z.string().optional().describe('export/render/draw/parts: only the frames of this animation tag'),
    frameRange: z
      .string()
      .optional()
      .describe('export: "from,to" frame window, 0-based'),
    splitLayers: z.boolean().optional().describe('export: one file per layer ({layer} template in output)'),
    splitTags: z.boolean().optional().describe('export: one file per tag ({tag} template in output)'),
    sheetType: z
      .enum(SHEET_TYPES)
      .optional()
      .describe('export: sprite-sheet layout; given, or with dataOutput, the export is a sheet rather than a plain save'),
    sheetColumns: z.number().optional().describe('export sheet: fixed column count (sheetType rows)'),
    sheetRows: z.number().optional().describe('export sheet: fixed row count (sheetType columns)'),
    dataOutput: z.string().optional().describe('export sheet: the JSON metadata file written beside the image'),
    dataFormat: z.enum(['json-hash', 'json-array']).optional().describe('export sheet: metadata shape (default json-hash)'),
    trim: z.boolean().optional().describe('export: trim the sprite (save-as) or each frame (sheet)'),
    ignoreEmpty: z.boolean().optional().describe('export: drop empty frames'),
    mergeDuplicates: z.boolean().optional().describe('export sheet: merge duplicate frames'),
    borderPadding: z.number().optional().describe('export sheet: padding at the texture border (px)'),
    shapePadding: z.number().optional().describe('export sheet: padding between frames (px)'),
    innerPadding: z.number().optional().describe('export sheet: padding inside each frame (px)'),
    width: z.number().optional().describe('create: canvas width in pixels'),
    height: z.number().optional().describe('create: canvas height in pixels'),
    colorMode: z.enum(['rgb', 'indexed', 'gray']).optional().describe('create: color mode (default rgb)'),
    source: z
      .string()
      .optional()
      .describe('run-script: the Lua source to run'),
    params: z
      .record(z.string(), z.string())
      .optional()
      .describe('run-script: key=value pairs handed to the script as app.params'),
    timeoutMs: z.number().optional().describe('run-script: deadline override in ms (default 60000, cap 120000)'),
  }),
)

type SchemaType = ReturnType<typeof inputSchema>
export type Input = z.infer<SchemaType>
export type Output = {
  op: string
  result: string
  preview?: ArtResult['preview']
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

export function asList(v: string | string[] | undefined): string[] {
  if (v === undefined) return []
  return Array.isArray(v) ? v : [v]
}

const LUA_WRITES = [
  /\bsave(?:Copy)?As\s*\(\s*(['"])([^'"\r\n]+)\1/g,
  /\bio\.open\s*\(\s*(['"])([^'"\r\n]+)\1\s*,\s*['"][^'"\r\n]*[wa+]/g,
  /\bos\.(?:remove|rename)\s*\(\s*(['"])([^'"\r\n]+)\1/g,
  /\bos\.rename\s*\(\s*(['"])[^'"\r\n]+\1\s*,\s*(['"])([^'"\r\n]+)\2/g,
]

export function leaseReachOf(input: Input): { text: string; written: string[] } {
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

export const AsepriteTool = listedTool({
  name: ASEPRITE_TOOL_NAME,
  get searchHint() {
    return 'Aseprite pixel art batch control: sprite census (layers tags frames slices), export png gif webp, sprite sheet texture atlas with json metadata, tileset, scale resize, new sprite creation, lua scripting, animation frames, ase aseprite files, draw pixel line rectangle ellipse circle flood fill, named parts groups, render back image preview, palette check colours'
  },
  capability: {
    intents: [
      'inspect an aseprite sprite: layers, tags, frames, size',
      'export a sprite or animation to png or gif',
      'build a sprite sheet with json metadata for a game engine',
      'create a new pixel art sprite file',
      'run a lua script against a sprite in aseprite',
      'check which aseprite mercury can drive and its version',
    ],
    units: ['pixel-art'],
    class: 'mutation',
    operations: [...OPS],
    evidence: ['artifact'],
    cancellation: 'kill',
    latency: 'interactive',
    gate: 'MERCURY_ASEPRITE',
    conditions: ['the aseprite binary located (pin > PATH > app bundle > Steam > win32 installer/itch)'],
  },
  maxResultSizeChars: 100_000,
  async description() {
    return 'Drive the local Aseprite in batch mode: sprite census (layers/tags/frames), PNG/GIF/sprite-sheet exports with the real CLI options, new sprites, batched drawing, render-back images, named parts, palette checks, Lua scripts — never launches the GUI'
  },
  async prompt() {
    return getAsepriteToolDescription()
  },
  userFacingName: ASEPRITE_TOOL_META.userFacingName,
  shouldDefer: true,
  straightQuoteInputs: ['file', 'output', 'dataOutput'],
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  isConcurrencySafe(input: Input) {
    return input.op === 'status' || input.op === 'info' || isArtRead(input.op)
  },
  isReadOnly: ASEPRITE_TOOL_META.isReadOnly,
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
  mapToolResultToToolResultBlockParam(output: Output, toolUseId: string) {
    if (output.preview) return {
      tool_use_id: toolUseId,
      type: 'tool_result' as const,
      content: [
        { type: 'text' as const, text: output.result },
        { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data: output.preview.base64 } },
      ],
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
