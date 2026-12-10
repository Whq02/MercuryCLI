import { z } from 'zod/v4'
import { isOneOf } from '../../platform/primitives/isOneOf.js'

export const ART_OPS = ['draw', 'render', 'parts', 'describe', 'palette-check'] as const
const integer = () => z.number().int()
const channel = () => integer().min(0).max(255)
const rgba = () => z.strictObject({ r: channel(), g: channel(), b: channel(), a: channel().optional() })
const colour = () => z.union([z.strictObject({ index: integer().min(0) }), rgba()])
const palette = () => z.union([z.string().min(1), z.array(z.union([z.string().regex(/^#?[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/), rgba()])).min(1)])
const target = () => ({ layer: z.string().min(1), frame: integer().min(0), colour: colour(), x: integer(), y: integer() })
const corners = () => ({ x2: integer(), y2: integer() })
const stroke = () => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pixel'), ...target() }),
  z.strictObject({ kind: z.literal('line'), ...target(), ...corners() }),
  z.strictObject({ kind: z.literal('rect'), ...target(), ...corners(), fill: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('ellipse'), ...target(), ...corners(), fill: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('circle'), ...target(), radius: integer().min(0), fill: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('flood-fill'), ...target() }),
])
const part = () => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('create'), name: z.string().min(1).regex(/^[^/]+$/), parent: z.string().min(1).optional(), group: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('show'), part: z.string().min(1) }),
  z.strictObject({ kind: z.literal('hide'), part: z.string().min(1) }),
  z.strictObject({ kind: z.literal('reorder'), part: z.string().min(1), index: integer().min(0) }),
  z.strictObject({ kind: z.literal('duplicate'), part: z.string().min(1), fromFrame: integer().min(0), toFrames: z.array(integer().min(0)).min(1) }),
])
const viewing = () => ({ frame: integer().min(0).optional(), tag: z.string().min(1).optional(), scale: integer().min(1).optional() })
export function artFields() {
  return {
    ops: z.array(z.union([stroke(), part()])).min(1).optional().describe('draw: ordered strokes, each with kind, layer (full path), 0-based frame, colour ({index}, or {r,g,b,a?} matching a palette colour exactly on an indexed sprite) and x,y; line, rect and ellipse add inclusive x2,y2, circle a centre and radius, and rect, ellipse and circle take fill. parts: ordered create, show, hide, reorder (0-based index among siblings, bottom first) and duplicate (one frame\'s cel into target frames) operations on full layer or group paths'),
    frame: integer().min(0).optional().describe('render/draw/parts: the 0-based frame to render; absent, every frame side by side, or the frames of tag'),
    preview: z.boolean().optional().describe('draw/parts: return a PNG render after the batch (default true)'),
    palette: palette().optional().describe('palette-check: a .gpl/.hex file, or a list of RGB(A) hex strings or {r,g,b,a?}; absent, the sprite palette at each frame'),
  }
}
export const artSchema = () => z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('draw'), file: z.string().min(1), ops: z.array(stroke()).min(1), preview: z.boolean().optional(), ...viewing() }),
  z.strictObject({ op: z.literal('render'), file: z.string().min(1), ...viewing() }),
  z.strictObject({ op: z.literal('parts'), file: z.string().min(1), ops: z.array(part()).min(1), preview: z.boolean().optional(), ...viewing() }),
  z.strictObject({ op: z.literal('describe'), file: z.string().min(1) }),
  z.strictObject({ op: z.literal('palette-check'), file: z.string().min(1), palette: palette().optional() }),
]).refine(p => !('frame' in p) || p.frame === undefined || p.tag === undefined, 'choose frame or tag, not both')
export type ArtResult = { result: string; preview?: { path: string; base64: string; width: number; height: number; frames: number[] } }
export function isArtOp(op: string): boolean { return isOneOf(ART_OPS, op) }
export function isArtRead(op: string): boolean { return op === 'render' || op === 'describe' || op === 'palette-check' }
export function artInputError(input: unknown): string | undefined {
  const parsed = artSchema().safeParse(input)
  return parsed.success ? undefined : parsed.error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ')
}
export function artAsk(input: unknown): string {
  const p = artSchema().parse(input)
  if (p.op !== 'draw' && p.op !== 'parts') throw new Error('not a mutation')
  const summary = p.ops.map((op, i) => {
    const target = 'layer' in op ? `${op.layer} frame ${op.frame}`
      : op.kind === 'create' ? `${op.parent ? `${op.parent}/` : ''}${op.name} (${op.group ? 'group' : 'layer'})`
      : op.kind === 'duplicate' ? `${op.part} frame ${op.fromFrame} to ${op.toFrames.join(',')} (replaces target cels, extends timeline)`
      : op.kind === 'reorder' ? `${op.part} to index ${op.index}` : op.part
    return `${i + 1}. ${op.kind}${'fill' in op && op.fill ? ' fill' : ''} on ${target}`
  }).join('; ')
  return `Aseprite ${p.op}: ${p.file} - ${summary} - replaces the named sprite inside the working tree`
}
