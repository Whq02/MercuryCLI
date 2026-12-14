import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, rmdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { passedOver } from '../errors/passedOver.js'
import { imageCacheDir } from './imageStore.js'

export const STAGED_IMAGE_SOURCE = 'mercury-staged-image'
export const STAGED_IMAGE_SHA256 = /^[0-9a-f]{64}$/

export type StagedImageBlock = {
  readonly type: 'image'
  readonly source: { readonly type: typeof STAGED_IMAGE_SOURCE; readonly media_type: string; readonly sha256: string }
}

export type TakenImageBlock = { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }

function folderOf(home: string, line: string): string {
  return join(imageCacheDir(home), createHash('sha256').update(line).digest('hex'))
}

export function isStagedImage(block: unknown): block is StagedImageBlock {
  if (typeof block !== 'object' || block === null || (block as { type?: unknown }).type !== 'image') return false
  const source = (block as { source?: unknown }).source as { type?: unknown; media_type?: unknown; sha256?: unknown } | null | undefined
  return typeof source === 'object' && source !== null && source.type === STAGED_IMAGE_SOURCE && typeof source.media_type === 'string' && typeof source.sha256 === 'string' && STAGED_IMAGE_SHA256.test(source.sha256)
}

export async function stageImage(home: string, line: string, image: { readonly type: string; readonly bytes: Uint8Array }): Promise<{ readonly block: StagedImageBlock; readonly made: boolean }> {
  const sha256 = createHash('sha256').update(image.bytes).digest('hex')
  const block: StagedImageBlock = { type: 'image', source: { type: STAGED_IMAGE_SOURCE, media_type: image.type, sha256 } }
  const folder = folderOf(home, line)
  const path = join(folder, sha256)
  const kept = await stat(path).then(found => found.isFile() && found.size === image.bytes.byteLength, () => false)
  if (kept) return { block, made: false }
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const part = `${path}.${randomUUID()}.part`
  try {
    const handle = await open(part, 'wx', 0o600)
    try {
      await handle.writeFile(image.bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(part, path)
  } catch (error) {
    await rm(part, { force: true }).catch(passedOver)
    throw error
  }
  return { block, made: true }
}

export async function takeStagedImage(home: string, line: string, block: StagedImageBlock): Promise<TakenImageBlock | null> {
  try {
    const bytes = await readFile(join(folderOf(home, line), block.source.sha256))
    if (createHash('sha256').update(bytes).digest('hex') !== block.source.sha256) return null
    return { type: 'image', source: { type: 'base64', media_type: block.source.media_type, data: bytes.toString('base64') } }
  } catch (error) {
    passedOver(error)
    return null
  }
}

export async function dropStagedImages(home: string, line: string, blocks: readonly StagedImageBlock[]): Promise<void> {
  if (blocks.length === 0) return
  try {
    const folder = folderOf(home, line)
    for (const block of blocks) await rm(join(folder, block.source.sha256), { force: true })
    await rmdir(folder)
  } catch (error) {
    passedOver(error)
  }
}
