import { openSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { toNamespacedPath } from 'node:path'
import type { tty } from '../native/bindings.js'

function ownerFiles() {
  const { loadNativePack } = require('../native/loader.js') as typeof import('../native/loader.js')
  const load = loadNativePack('tty')
  if (load.state !== 'ok') throw new Error(`Cannot create an owner-only file: ${load.note}`)
  return load.addon
}

function held(answer: tty.OwnerFileAnswer): object {
  if (answer.guard === undefined) throw Object.assign(new Error(`Cannot create an owner-only file: ${answer.reason}`), { code: answer.code })
  return answer.guard
}

export async function openPublishTemp(path: string, mode: number): Promise<FileHandle> {
  if (process.platform !== 'win32' || mode !== 0o600) return open(path, 'wx', mode)
  const files = ownerFiles()
  const name = toNamespacedPath(path)
  const guard = held(await files.ownerFileCreateAsync(name))
  try {
    return await open(name, 'r+')
  } finally {
    files.ownerFileClose(guard)
  }
}

export function openPublishTempSync(path: string, mode: number): number {
  if (process.platform !== 'win32' || mode !== 0o600) return openSync(path, 'wx', mode)
  const files = ownerFiles()
  const name = toNamespacedPath(path)
  const guard = held(files.ownerFileCreate(name))
  try {
    return openSync(name, 'r+')
  } finally {
    files.ownerFileClose(guard)
  }
}
