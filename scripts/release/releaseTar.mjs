import { spawnSync } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'

function ranTar(archive, operation, result) {
  if (result.status !== 0) throw new Error(`tar -${operation}zf ${archive}: ${result.error?.message || result.stderr?.trim() || result.signal || result.status}`)
  return result.stdout
}

function readTar(archive, operation, cwd, timeout) {
  const fd = openSync(archive, 'r')
  try {
    return ranTar(archive, operation, spawnSync('tar', [`-${operation}zf`, '-'], { cwd, timeout, encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'] }))
  } finally {
    closeSync(fd)
  }
}

export function packReleaseTar(archive, stage) {
  const named = resolve(archive)
  ranTar(archive, 'c', spawnSync('tar', ['-czf', basename(named), '-C', resolve(stage), 'mercury'], { cwd: dirname(named), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
}

export function listReleaseTar(archive) {
  return readTar(archive, 't').split(/\r?\n/).filter(Boolean)
}

export function extractReleaseTar(archive, destination, timeout = 0) {
  readTar(archive, 'x', destination, timeout)
}
