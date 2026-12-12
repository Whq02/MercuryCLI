import { randomBytes } from 'node:crypto'

function cleanPath(text: string): string {
  let cleaned = text.trim()
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1)
  }
  if (process.platform !== 'win32') {
    const placeholder = `\u0001MERCURY_BS_${randomBytes(8).toString('hex')}\u0001`
    cleaned = cleaned
      .split('\\\\')
      .join(placeholder)
      .replace(/\\(.)/g, '$1')
      .split(placeholder)
      .join('\\')
  }
  return cleaned
}

export function isImageFilePath(text: string): boolean {
  return asImageFilePath(text) !== null
}

export function asImageFilePath(text: string): string | null {
  const path = cleanPath(text)
  return /\.(?:png|jpe?g|gif|webp)$/i.test(path) ? path : null
}
