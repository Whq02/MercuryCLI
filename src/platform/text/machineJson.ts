import { jsonStringify } from '../logs/slowOperations.js'

const ABOVE_TILDE = /[\u007f-\uffff]/g

export function machineJsonFromText(text: string): string {
  if (process.platform !== 'win32' || process.stdout.isTTY === true) return text
  return text.replace(ABOVE_TILDE, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

export function machineJsonText(
  value: unknown,
  space?: number,
): string {
  return machineJsonFromText(jsonStringify(value, null, space) ?? 'null')
}
