import { jsonStringify } from '../logs/slowOperations.js'

const ABOVE_TILDE = /[\u007f-\uffff]/g

export function machineJsonText(
  value: unknown,
  space?: number,
  out: { isTTY?: boolean } = process.stdout,
  platform: string = process.platform,
): string {
  const text = jsonStringify(value, null, space)
  if (platform !== 'win32' || out.isTTY === true) return text
  return text.replace(ABOVE_TILDE, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
}
