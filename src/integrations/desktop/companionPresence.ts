import { passedOver } from '../../platform/errors/passedOver.js'

let bar: { pid: number; editing: boolean } | null = null
let editedUntil = Number.NEGATIVE_INFINITY

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    passedOver(error)
    return false
  }
}

export function noteScreenCompanion(pid: number | null, editing: boolean): { pid: number | null; editing: boolean } {
  const wasEditing = bar?.editing === true
  bar = pid === null ? null : { pid, editing }
  if (wasEditing && bar?.editing !== true) editedUntil = performance.now()
  return { pid: bar?.pid ?? null, editing: bar?.editing === true }
}

export function companionKeysUntil(): number {
  if (bar?.editing === true && alive(bar.pid)) return Number.POSITIVE_INFINITY
  return editedUntil
}
