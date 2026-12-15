#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const SPLASH = join(here, '..', '..', 'assets', 'splash', 'splash-core.mjs')

const { TERRA, BELLY, IVORY, CLAW, FAINT, OASIS_GROUND, TRUE_BLACK_GROUND } = await import('../../src/screen/theme/mercuryPalette.ts')
const { deriveAccentSoft, deriveFocalRamp } = await import('../../src/screen/theme/mercuryTokens.ts')
const { TRUECOLOR_QUERY } = await import('../../src/screen/renderer/colorize.ts')
const { rgbToXterm256, rgbToAnsi16 } = await import('../../src/screen/renderer/cell-grid.ts')
const critterData = await import('../../src/screen/cockpit/critterData.ts')
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
const mixc = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t))

const stops = deriveFocalRamp(TERRA, BELLY, IVORY)
const RAMP = stops.map(rgb)

const W = 53
const hexOf = t => '#' + t.map(v => v.toString(16).padStart(2, '0')).join('')
const to256 = ([r, g, b]) => rgbToXterm256(r, g, b)
const to16 = ([r, g, b]) => {
  const n = rgbToAnsi16(r, g, b)
  return n < 8 ? 30 + n : 82 + n
}
const sampleStops = (stopsRgb, u) => {
  const s = Math.min(1, Math.max(0, u)) * (stopsRgb.length - 1)
  const i = Math.min(stopsRgb.length - 2, Math.floor(s))
  return mixc(stopsRgb[i], stopsRgb[i + 1], s - i)
}
const NAMED_RGB = {
  cream: [240, 232, 214],
  ivory: rgb(IVORY),
  red: rgb(TERRA),
  faint: rgb(FAINT),
  dim: [168, 152, 128],
  dimred: rgb(CLAW),
  midred: mixc(rgb(CLAW), rgb(TERRA), 0.5),
  dune: [47, 75, 82],
  teal: [63, 191, 160],
  amber: [219, 161, 61],
  crimson: [232, 85, 106],
  dark: rgb(OASIS_GROUND.NIGHT),
  black: rgb(TRUE_BLACK_GROUND.NIGHT),
}
const T256 = Object.fromEntries(Object.entries(NAMED_RGB).map(([k, v]) => [k, to256(v)]))
const T16 = Object.fromEntries(Object.entries(NAMED_RGB).map(([k, v]) => [k, to16(v)]))
const familyOf = (mainHex, deepHex, authoredSoftHex) => {
  const main = rgb(mainHex)
  const deep = rgb(deepHex)
  const soft = rgb(authoredSoftHex ?? deriveAccentSoft(mainHex, IVORY))
  const ramp = deriveFocalRamp(mainHex, hexOf(soft), IVORY).map(rgb)
  const mid = mixc(deep, main, 0.5)
  const t256 = to256(main)
  const t256deep = to256(deep)
  const t256mid = to256(mid)
  const t16 = to16(main)
  const t16deep = to16(deep)
  const t16mid = to16(mid)
  const wordR256 = Array.from({ length: W }, (_, x) => to256(sampleStops(ramp, x / (W - 1))))
  const wordD256 = Array.from({ length: W }, (_, x) => to256(mixc(deep, sampleStops(ramp, x / (W - 1)), 0.5)))
  return { main, deep, soft, ramp, t256, t256deep, t256mid, t16, t16deep, t16mid, wordR256, wordD256 }
}
const FAMILIES = {
  crab: familyOf(TERRA, CLAW, BELLY),
  octopus: familyOf(critterData.OCTOPUS_HUE, critterData.OCTOPUS_HUE_DEEP),
  jellyfish: familyOf(critterData.JELLYFISH_HUE, critterData.JELLYFISH_HUE_DEEP),
  clam: familyOf(critterData.CLAM_HUE, critterData.CLAM_HUE_DEEP),
}
const DEFAULT_KEY = critterData.DEFAULT_CRITTER_KEY
const famBlock = [
  'const ACCENT_FAMILIES = {',
  ...Object.entries(FAMILIES).map(
    ([k, f]) =>
      `  ${k}: { main: ${JSON.stringify(f.main)}, deep: ${JSON.stringify(f.deep)}, soft: ${JSON.stringify(f.soft)}, ramp: ${JSON.stringify(f.ramp)}, t256: ${f.t256}, t256deep: ${f.t256deep}, t256mid: ${f.t256mid}, t16: ${f.t16}, t16deep: ${f.t16deep}, t16mid: ${f.t16mid}, wordR256: ${JSON.stringify(f.wordR256)}, wordD256: ${JSON.stringify(f.wordD256)} },`,
  ),
  '}',
  `const DEFAULT_CRITTER = ${JSON.stringify(DEFAULT_KEY)}`,
].join('\n')

const block = [
  `const RAMP = ${JSON.stringify(RAMP)}`,
  `const TRUECOLOR_QUERY = ${JSON.stringify(TRUECOLOR_QUERY)}`,
].join('\n')

const src = readFileSync(SPLASH, 'utf8')
const t256Re = /^const T256 = [^\n]*(?:\nconst T16 = [^\n]*)?$/m
const re = /^const RAMP = [^\n]*\nconst TRUECOLOR_QUERY = [^\n]*$/m
const famRe = /^const ACCENT_FAMILIES = \{\n[\s\S]*?^\}\nconst DEFAULT_CRITTER = [^\n]*$/m
if (!t256Re.test(src)) {
  console.error('bake-ramp: no T256 declaration in the splash — add it first')
  process.exit(1)
}
if (!re.test(src)) {
  console.error('bake-ramp: no RAMP · TRUECOLOR_QUERY declarations in the splash — add them first')
  process.exit(1)
}
if (!famRe.test(src)) {
  console.error('bake-ramp: no ACCENT_FAMILIES … DEFAULT_CRITTER declarations in the splash — add them first')
  process.exit(1)
}
const next = src.replace(t256Re, () => `const T256 = ${JSON.stringify(T256)}\nconst T16 = ${JSON.stringify(T16)}`).replace(re, () => block).replace(famRe, () => famBlock)
writeFileSync(SPLASH, next)

console.log(`bake-ramp: wrote ${RAMP.length} stops and ${Object.keys(FAMILIES).length} colour families to ${SPLASH}`)
