import { jsonStringify } from '../logs/slowOperations.js'

const ABOVE_TILDE = /[\u007f-\uffff]/g

export function machineJsonFromText(
  text: string,
  out: { isTTY?: boolean } = process.stdout,
  platform: string = process.platform,
): string {
  if (platform !== 'win32' || out.isTTY === true) return text
  return text.replace(ABOVE_TILDE, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

export function machineJsonText(
  value: unknown,
  space?: number,
): string {
  const out: { isTTY?: boolean } = process.stdout
  const platform: string = process.platform
  return machineJsonFromText(jsonStringify(value, null, space) ?? 'null', out, platform)
}
