import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { runAseprite } from '../../integrations/aseprite/asepriteApp.js'
import { writeFileAndFlushAtomically } from '../../platform/files/file.js'
import { ensureScratchpadDir } from '../../platform/files/scratchpad.js'
import { SPRITE_ART_LUA } from './artLuaScripts.js'
import { artSchema, type ArtResult } from './art.js'

export async function runArt(input: unknown, bin: string, fence: (label: string, value: string) => { resolved?: string; refusal?: string }, abortSignal?: AbortSignal): Promise<ArtResult> {
  const p = artSchema().parse(input)
  const file = fence(`${p.op}: file`, p.file)
  if (file.refusal) return { result: file.refusal }
  if (!/\.(aseprite|ase)$/i.test(file.resolved!)) throw new Error(`${p.op} needs a native .aseprite/.ase sprite`)
  let paletteFile: string | undefined
  let colours: Array<{ r: number; g: number; b: number; a?: number }> | undefined
  if (p.op === 'palette-check' && p.palette !== undefined) {
    if (typeof p.palette === 'string') {
      const checked = fence('palette-check: palette', p.palette)
      if (checked.refusal) return { result: checked.refusal }
      if (!/\.(gpl|hex)$/i.test(checked.resolved!)) throw new Error('palette file must be .gpl or .hex')
      paletteFile = checked.resolved
    } else colours = p.palette.map(c => {
      if (typeof c !== 'string') return c
      const hex = c.replace(/^#/, '')
      return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16), a: hex.length === 8 ? parseInt(hex.slice(6), 16) : 255 }
    })
  }
  const before = readFileSync(file.resolved!)
  const mode = statSync(file.resolved!).mode
  const dir = mkdtempSync(path.join(ensureScratchpadDir(), 'aseprite-'))
  let preview: ArtResult['preview']
  try {
    const script = path.join(dir, 'program.lua')
    const request = path.join(dir, 'request.json')
    const report = path.join(dir, 'report.json')
    const mutation = p.op === 'draw' || p.op === 'parts'
    const save = mutation ? path.join(dir, 'sprite.aseprite') : undefined
    const render = p.op === 'render' || (mutation && p.preview !== false) ? path.join(dir, 'render.png') : undefined
    writeFileSync(script, SPRITE_ART_LUA, { mode: 0o600 })
    writeFileSync(request, JSON.stringify({ ...p, save, render, report, paletteFile, colours }), { mode: 0o600 })
    const r = await runAseprite(bin, [file.resolved!, '--script-param', `request=${request}`, '--script', script], {
      timeoutMs: 60_000, env: { ASEPRITE_USER_FOLDER: dir }, ...(abortSignal ? { abortSignal } : {}),
    })
    if (r.code !== 0) throw new Error(`exit ${r.code}${r.error ? ` (${r.error})` : ''}\n${r.stderr}\n${r.stdout}`)
    const value = JSON.parse(readFileSync(report, 'utf8')) as { op?: string; applied?: number; render?: { width: number; height: number; frames: number[] } }
    if (value.op !== p.op || ((p.op === 'draw' || p.op === 'parts') && value.applied !== p.ops.length)) throw new Error('Aseprite returned an incomplete batch report; sprite unchanged')
    if (render) {
      const png = readFileSync(render)
      if (!value.render || png.length < 24 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || png.readUInt32BE(16) !== value.render.width || png.readUInt32BE(20) !== value.render.height) throw new Error('Aseprite returned no valid PNG render; sprite unchanged')
      const destination = path.join(ensureScratchpadDir(), `${path.basename(dir)}.png`)
      writeFileSync(destination, png, { flag: 'wx', mode: 0o600 })
      preview = { ...value.render, path: destination, base64: png.toString('base64') }
    }
    if (save) {
      const bytes = readFileSync(save)
      if (!bytes.length) throw new Error('Aseprite saved an empty sprite; original unchanged')
      if (fence(`${p.op}: file`, p.file).resolved !== file.resolved || !readFileSync(file.resolved!).equals(before)) throw new Error('sprite changed during the batch; original not overwritten')
      writeFileAndFlushAtomically(file.resolved!, bytes, { mode })
    }
    return { result: `${p.file}\n${JSON.stringify(value)}${preview ? `\n${preview.path}` : ''}`, ...(preview ? { preview } : {}) }
  } catch (error) {
    if (preview) rmSync(preview.path, { force: true })
    throw error
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
