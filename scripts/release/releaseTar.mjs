import { spawnSync } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'

function runTar(archive, operation, cwd, timeout) {
  const creating = operation === 'c'
  const fd = openSync(archive, creating ? 'w' : 'r')
  try {
    const result = spawnSync('tar', [`-${operation}zf`, '-', ...(creating ? ['mercury'] : [])], {
      cwd,
      timeout,
      encoding: 'utf8',
      stdio: creating ? ['ignore', fd, 'pipe'] : [fd, 'pipe', 'pipe'],
    })
    if (result.status !== 0) throw new Error(`tar -${operation}zf ${archive}: ${result.error?.message || result.stderr?.trim() || result.signal || result.status}`)
    return result.stdout
  } finally {
    closeSync(fd)
  }
}

export function packReleaseTar(archive, stage) {
  runTar(archive, 'c', stage)
}

export function listReleaseTar(archive) {
  return runTar(archive, 't').split(/\r?\n/).filter(Boolean)
}

export function extractReleaseTar(archive, destination, timeout = 0) {
  runTar(archive, 'x', destination, timeout)
}
