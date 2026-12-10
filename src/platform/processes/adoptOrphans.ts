import { readdirSync, readFileSync } from 'node:fs'
import { startTimeout } from '../async/timers.js'
import { loadNativePack } from '../native/loader.js'

const SETTLE_MS = 1000

function childZombies(): Set<string> {
  const zombies = new Set<string>()
  let tasks: string[]
  try {
    tasks = readdirSync('/proc/self/task')
  } catch {
    return zombies
  }
  for (const task of tasks) {
    let children: string
    try {
      children = readFileSync(`/proc/self/task/${task}/children`, 'utf8')
    } catch {
      continue
    }
    for (const pid of children.trim().split(/\s+/).filter(Boolean)) {
      try {
        const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.split(' ')
        if (fields?.[0] === 'Z') zombies.add(`${pid}:${fields[19]}`)
      } catch {
        continue
      }
    }
  }
  return zombies
}

export function adoptOrphans(): string | null {
  if (process.platform !== 'linux') return null
  const load = loadNativePack('tty')
  if (load.state !== 'ok') return `Mercury's native pack could not be loaded: ${load.note}`
  const { adoptOrphans: adopt, reapChild } = load.addon
  if (adopt === undefined || reapChild === undefined) return `Mercury's native pack at ${load.file} cannot adopt orphaned processes`
  const refused = adopt()
  if (refused !== null) return refused
  let seen = new Set<string>()
  let armed = false
  const sweep = (): void => {
    armed = false
    const zombies = childZombies()
    for (const zombie of zombies) {
      if (seen.has(zombie) && reapChild(Number(zombie.split(':')[0]))) zombies.delete(zombie)
    }
    seen = zombies
    if (seen.size > 0) arm()
  }
  const arm = (): void => {
    if (armed) return
    armed = true
    startTimeout(sweep, SETTLE_MS).unref()
  }
  process.on('SIGCHLD', arm)
  return null
}
