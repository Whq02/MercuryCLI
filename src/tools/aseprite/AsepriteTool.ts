import { z } from 'zod/v4'
import { listedCheck, listedTool } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { ASEPRITE_TOOL_NAME, getAsepriteToolDescription } from './prompt.js'
import { ASEPRITE_TOOL_META } from '../kit/meta/aseprite.js'

import { ART_OPS, artFields, isArtRead, type ArtResult } from './art.js'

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
  checkPermissions: listedCheck(ASEPRITE_TOOL_NAME, 'checkPermissions'),
  validateInput: listedCheck(ASEPRITE_TOOL_NAME, 'validateInput'),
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
