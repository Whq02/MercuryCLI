import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isENOENT } from '../../../platform/errors/errors.js'
import { publishInDaemonHome } from '../../control/daemonHome.js'

export function phoneFile<T>(folder: string, name: string, read: (value: unknown) => T, empty: T) {
  const dir = join(folder, 'away')
  const path = join(dir, name)
  let current: T
  try {
    current = read(JSON.parse(readFileSync(path, 'utf8')))
  } catch (error) {
    if (!isENOENT(error)) throw new Error(`The phone door could not read ${name}.`)
    current = empty
  }
  return {
    get: () => current,
    set(next: T) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (publishInDaemonHome('the phone door', path, JSON.stringify(next)) !== 'published') throw new Error('The phone door is no longer running.')
      current = next
    },
  }
}
