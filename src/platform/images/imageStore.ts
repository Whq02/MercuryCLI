import { createHash } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { open, mkdir, readdir, readFile, rm, rmdir, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'

import { getSessionId } from '../../boot/process-state/processState.js'
import type { Message } from '../../engine/message-shapes/message.js'
import type { ContentBlockParam } from '../../engine/message-shapes/wire.js'
import type { PastedContent } from '../config/schema.js'
import { logForDebugging } from '../logs/debugLog.js'
import { getMercuryHome } from '../environment/envUtils.js'
import { passedOver } from '../errors/passedOver.js'


const MAX_TRACKED_PATHS = 200

const storedPaths = new Map<string, string>()

export function imageCacheDir(home: string): string {
  return join(home, 'image-cache')
}

function sessionCacheDir(): string {
  return join(imageCacheDir(getMercuryHome()), getSessionId())
}

function imagePathFor(content: PastedContent, dir = sessionCacheDir()): string {
  const ext = content.mediaType?.split('/')[1] || 'png'
  return join(dir, `${content.id}.${ext}`)
}

function storedPathKey(id: number, dir = sessionCacheDir()): string {
  return `${dir}\0${id}`
}

function remember(id: number, path: string, dir = sessionCacheDir()): void {
  const key = storedPathKey(id, dir)
  if (storedPaths.has(key)) storedPaths.delete(key)
  while (storedPaths.size >= MAX_TRACKED_PATHS) {
    const oldest = storedPaths.keys().next()
    if (oldest.done) break
    storedPaths.delete(oldest.value)
  }
  storedPaths.set(key, path)
}

export function cacheImagePath(content: PastedContent): string | null {
  if (content.type !== 'image') return null
  const dir = sessionCacheDir()
  const path = imagePathFor(content, dir)
  remember(content.id, path, dir)
  return path
}

export async function storeImage(content: PastedContent): Promise<string | null> {
  if (content.type !== 'image') return null
  const dir = sessionCacheDir()
  const path = imagePathFor(content, dir)
  try {
    await mkdir(dir, { recursive: true })
    const bytes = Buffer.from(content.content, 'base64')
    const handle = await open(path, 'w', 0o600)
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    remember(content.id, path, dir)
    logForDebugging(`imageStore: stored image ${content.id} at ${path}`)
    return path
  } catch (error) {
    logForDebugging(`imageStore: failed to store image ${content.id} at ${path}: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

export async function storeImages(pastedContents: Record<number, PastedContent>): Promise<Map<number, string>> {
  const stored = new Map<number, string>()
  for (const content of Object.values(pastedContents)) {
    if (content.type !== 'image') continue
    const path = await storeImage(content)
    if (path !== null) stored.set(content.id, path)
  }
  return stored
}

export function getStoredImagePath(imageId: number): string | null {
  return storedPaths.get(storedPathKey(imageId)) ?? null
}

export function storedImageState(imageId: number): { path: string; present: boolean } | null {
  const path = storedPaths.get(storedPathKey(imageId))
  if (path === undefined) return null
  return { path, present: existsSync(path) }
}

function missingStoredImageWords(imageId: number, path: string): string {
  return `[Image #${imageId}] file missing: ${path} — paste the image again`
}


const STORED_IMAGE_SOURCE_TYPE = 'mercury-stored-image'

interface StoredImageRefBlock {
  type: 'image'
  source: {
    type: typeof STORED_IMAGE_SOURCE_TYPE
    path: string
    media_type: string
    sha256: string
    imageId: number
  }
}

export function storedImageRefBlock(content: PastedContent): StoredImageRefBlock | null {
  if (content.type !== 'image' || !content.content) return null
  const dir = sessionCacheDir()
  const path = storedPaths.get(storedPathKey(content.id, dir)) ?? imagePathFor(content, dir)
  try {
    const bytes = Buffer.from(content.content, 'base64')
    const onDisk = statSync(path)
    if (!onDisk.isFile() || onDisk.size !== bytes.length) return null
    return {
      type: 'image',
      source: {
        type: STORED_IMAGE_SOURCE_TYPE,
        path,
        media_type: content.mediaType ?? 'image/png',
        sha256: createHash('sha256').update(bytes).digest('hex'),
        imageId: content.id,
      },
    }
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function isStoredImageRef(block: unknown): block is StoredImageRefBlock {
  if (!block || typeof block !== 'object') return false
  const candidate = block as { type?: unknown; source?: { type?: unknown; path?: unknown; sha256?: unknown; media_type?: unknown } }
  return (
    candidate.type === 'image' &&
    !!candidate.source &&
    typeof candidate.source === 'object' &&
    candidate.source.type === STORED_IMAGE_SOURCE_TYPE &&
    typeof candidate.source.path === 'string' &&
    typeof candidate.source.sha256 === 'string' &&
    typeof candidate.source.media_type === 'string'
  )
}

export async function readStoredImageRef(
  block: StoredImageRefBlock,
): Promise<{ kind: 'image'; block: { type: 'image'; source: { type: 'base64'; media_type: string; data: string } } } | { kind: 'missing'; words: string }> {
  const root = resolve(imageCacheDir(getMercuryHome())) + sep
  const path = resolve(block.source.path)
  if (!path.startsWith(root)) {
    return { kind: 'missing', words: `[Image #${block.source.imageId}] refused: ${block.source.path} is not in the image store` }
  }
  try {
    const bytes = await readFile(path)
    const digest = createHash('sha256').update(bytes).digest('hex')
    if (digest !== block.source.sha256) {
      return { kind: 'missing', words: `[Image #${block.source.imageId}] file changed since it was pasted: ${path} — paste the image again` }
    }
    return {
      kind: 'image',
      block: { type: 'image', source: { type: 'base64', media_type: block.source.media_type, data: bytes.toString('base64') } },
    }
  } catch {
    return { kind: 'missing', words: missingStoredImageWords(block.source.imageId, path) }
  }
}

const READ_BACK_MEMO_CAP = 16
const readBackMemo = new Map<string, { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }>()

async function readStoredImageRefBlock(block: StoredImageRefBlock): Promise<ContentBlockParam> {
  const key = `${block.source.path}\n${block.source.sha256}`
  const known = readBackMemo.get(key)
  if (known !== undefined) return known as ContentBlockParam
  const read = await readStoredImageRef(block)
  if (read.kind === 'missing') return { type: 'text', text: read.words } as ContentBlockParam
  while (readBackMemo.size >= READ_BACK_MEMO_CAP) {
    const oldest = readBackMemo.keys().next()
    if (oldest.done) break
    readBackMemo.delete(oldest.value)
  }
  readBackMemo.set(key, read.block)
  return read.block as ContentBlockParam
}

async function readStoredImageRefsInBlocks(blocks: readonly ContentBlockParam[]): Promise<ContentBlockParam[] | null> {
  if (!blocks.some(isStoredImageRef)) return null
  const out: ContentBlockParam[] = []
  for (const block of blocks) out.push(isStoredImageRef(block) ? await readStoredImageRefBlock(block) : block)
  return out
}

export async function readStoredImageRefsForRequest(messages: readonly Message[]): Promise<Message[]> {
  const out: Message[] = []
  for (const message of messages) {
    if (message.type === 'user' && Array.isArray(message.message.content)) {
      const content = await readStoredImageRefsInBlocks(message.message.content)
      out.push(content === null ? message : { ...message, message: { ...message.message, content } })
      continue
    }
    if (message.type === 'attachment' && message.attachment.type === 'queued_command' && Array.isArray(message.attachment.prompt)) {
      const prompt = await readStoredImageRefsInBlocks(message.attachment.prompt)
      out.push(prompt === null ? message : { ...message, attachment: { ...message.attachment, prompt } })
      continue
    }
    out.push(message)
  }
  return out
}


export async function cleanupOldImageCaches(cutoff: Date): Promise<void> {
  if (!Number.isFinite(cutoff.getTime())) return
  const base = imageCacheDir(getMercuryHome())
  const current = getSessionId()
  let entries: string[]
  try {
    entries = await readdir(base)
  } catch (error) {
    passedOver(error)
    return
  }
  for (const entry of entries) {
    if (entry === current) continue
    const target = join(base, entry)
    try {
      if ((await newestMtime(target)) >= cutoff.getTime()) continue
      await rm(target, { recursive: true, force: true })
      logForDebugging(`imageStore: removed old image cache ${target}`)
    } catch (error) {
      passedOver(error)
    }
  }
  try {
    const remaining = await readdir(base)
    if (remaining.length === 0) await rmdir(base)
  } catch (error) {
    passedOver(error)
  }
}

async function newestMtime(dir: string): Promise<number> {
  const info = await stat(dir)
  let newest = info.mtimeMs
  if (!info.isDirectory()) return newest
  for (const name of await readdir(dir)) {
    try {
      newest = Math.max(newest, (await stat(join(dir, name))).mtimeMs)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        passedOver(error)
        continue
      }
      throw error
    }
  }
  return newest
}
