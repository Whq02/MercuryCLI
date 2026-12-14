import { IMAGE_LIMITS_BY_FAMILY, type ImageLimits } from '../../models/roads/mediaLimits.js'
import { formatFileSize } from '../text/format.js'
import { imageDimensionsFromHeader } from './imageProcessorJs.js'

const PHONE_IMAGE_TYPES = ['image/jpeg', 'image/png'] as const

type PhoneImageType = (typeof PHONE_IMAGE_TYPES)[number]

function sideKeptWhole(limits: ImageLimits): number {
  const patches = limits.maxPatchesPerImage
  return Math.min(
    limits.maxSidePx ?? Infinity,
    limits.manyImages?.maxSidePx ?? Infinity,
    patches === null ? Infinity : Math.floor(Math.sqrt(patches.count)) * patches.patchPx,
  )
}

function bytesKeptWhole(limits: ImageLimits): number {
  return Math.floor(((limits.maxBase64Bytes ?? limits.maxRequestBytes) / 4) * 3)
}

const families = Object.values(IMAGE_LIMITS_BY_FAMILY)

export const PHONE_IMAGES = {
  count: 8,
  bytes: Math.min(1024 * 1024, ...families.map(bytesKeptWhole)),
  side: Math.min(...families.map(sideKeptWhole)),
  types: PHONE_IMAGE_TYPES,
} as const

type PhoneImage = { readonly type: PhoneImageType; readonly bytes: Buffer; readonly width: number; readonly height: number }

type Refused = { readonly admitted: false; readonly why: 'too_many' | 'too_large' | 'unsupported' | 'unreadable'; readonly image: number; readonly words: string }

type Form = 'picture' | 'more' | 'broken'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_HEAD_BYTES = 13
const PNG_PICTURE_CHUNKS: ReadonlySet<string> = new Set(['PLTE', 'IDAT', 'tRNS', 'sRGB', 'gAMA', 'cHRM', 'iCCP', 'cICP', 'sBIT'])
const JPEG_FILL = 0xff
const JPEG_END = 0xd9
const JPEG_SCAN = 0xda
const JPEG_FRAMES: ReadonlySet<number> = new Set([0xc0, 0xc1, 0xc2])
const JPEG_TABLES: ReadonlySet<number> = new Set([0xc4, 0xdb, 0xdd])
const JPEG_NAMED_BLOCKS: readonly { readonly marker: number; readonly name: string; readonly bytes?: number }[] = [
  { marker: 0xe0, name: 'JFIF\0', bytes: 14 },
  { marker: 0xe2, name: 'ICC_PROFILE\0' },
  { marker: 0xee, name: 'Adobe', bytes: 12 },
]

function typeOf(bytes: Buffer): PhoneImageType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return 'image/png'
  return null
}

function afterScan(bytes: Buffer, from: number): number {
  let at = bytes.indexOf(JPEG_FILL, from)
  while (at !== -1 && at + 1 < bytes.length) {
    const next = bytes[at + 1]!
    if (next !== 0x00 && next !== JPEG_FILL && (next < 0xd0 || next > 0xd7)) return at
    at = bytes.indexOf(JPEG_FILL, next === JPEG_FILL ? at + 1 : at + 2)
  }
  return bytes.length
}

function namedBlock(bytes: Buffer, marker: number, body: number, end: number): boolean {
  return JPEG_NAMED_BLOCKS.some(block => block.marker === marker && (block.bytes === undefined || block.bytes === end - body) && bytes.toString('latin1', body, body + block.name.length) === block.name)
}

function jpegForm(bytes: Buffer): Form {
  let more = false
  let framed = false
  let scanned = false
  let at = 2
  while (at + 2 <= bytes.length && bytes[at] === JPEG_FILL) {
    const marker = bytes[at + 1]!
    if (marker === JPEG_END) return !scanned ? 'broken' : more || at + 2 < bytes.length ? 'more' : 'picture'
    if (marker === JPEG_FILL) {
      more = true
      at++
      continue
    }
    if (at + 4 > bytes.length) return 'broken'
    const body = at + 4
    const end = at + 2 + bytes.readUInt16BE(at + 2)
    if (end < body || end > bytes.length) return 'broken'
    let next = end
    if (JPEG_FRAMES.has(marker)) {
      const components = bytes[body + 5] ?? 0
      if (framed || components === 0 || end - body !== 6 + 3 * components) return 'broken'
      framed = true
    } else if (marker === JPEG_SCAN) {
      next = afterScan(bytes, end)
      if (!framed || next === end) return 'broken'
      scanned = true
    } else if (!JPEG_TABLES.has(marker) && !namedBlock(bytes, marker, body, end)) more = true
    at = next
  }
  return 'broken'
}

function pngForm(bytes: Buffer): Form {
  let at = PNG_SIGNATURE.length
  if (bytes.length < at + 12 || bytes.readUInt32BE(at) !== PNG_HEAD_BYTES || bytes.toString('latin1', at + 4, at + 8) !== 'IHDR') return 'broken'
  let more = false
  let drawn = false
  at += 12 + PNG_HEAD_BYTES
  while (at + 12 <= bytes.length) {
    const size = bytes.readUInt32BE(at)
    const type = bytes.toString('latin1', at + 4, at + 8)
    const end = at + 12 + size
    if (end > bytes.length) return 'broken'
    if (type === 'IEND') return !drawn ? 'broken' : more || size > 0 || end < bytes.length ? 'more' : 'picture'
    if (!PNG_PICTURE_CHUNKS.has(type)) more = true
    else if (type === 'IDAT' && size > 0) drawn = true
    at = end
  }
  return 'broken'
}

export function admitPhoneImages(blocks: readonly { readonly media_type: string; readonly data: string }[]): { readonly admitted: true; readonly images: readonly PhoneImage[] } | Refused {
  const { count, bytes: most, side } = PHONE_IMAGES
  if (blocks.length > count) return { admitted: false, why: 'too_many', image: count, words: `A message takes at most ${count} pictures, and this one has ${blocks.length}.` }
  const images: PhoneImage[] = []
  for (const [image, { media_type: sentAs, data }] of blocks.entries()) {
    const refused = (why: Refused['why'], words: string): Refused => ({ admitted: false, why, image, words: `Picture ${image + 1} ${words}` })
    const tooManyBytes = `is over ${formatFileSize(most)}, the most this computer takes for one picture.`
    if (data.length > Math.ceil(most / 3) * 4) return refused('too_large', tooManyBytes)
    const bytes = Buffer.from(data, 'base64')
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
    if (data.length % 4 !== 0 || bytes.length !== (data.length / 4) * 3 - padding) return refused('unreadable', 'did not arrive whole.')
    if (bytes.length > most) return refused('too_large', tooManyBytes)
    const type = typeOf(bytes)
    if (type === null) return refused('unsupported', 'is neither a JPEG nor a PNG.')
    if (type !== sentAs) return refused('unsupported', `is a ${type === 'image/jpeg' ? 'JPEG' : 'PNG'} sent under another name.`)
    const size = imageDimensionsFromHeader(bytes)
    const form = type === 'image/jpeg' ? jpegForm(bytes) : pngForm(bytes)
    if (size === null || size.width < 1 || size.height < 1 || form === 'broken') return refused('unreadable', 'cannot be read as a picture.')
    if (size.width > side || size.height > side) return refused('too_large', `is ${size.width}x${size.height} pixels, and this computer takes at most ${side} a side.`)
    if (form === 'more') return refused('unsupported', 'carries more than the picture itself, such as camera details. The phone removes those before it sends a picture.')
    images.push({ type, bytes, width: size.width, height: size.height })
  }
  return { admitted: true, images }
}
