import { basename } from 'node:path'

export function debugpyDebugSymbols(path: string): boolean {
  return path.endsWith('.pdb')
}

export function debugpyBinaryPlatform(path: string): NodeJS.Platform | undefined {
  const name = basename(path)
  if (/\.(dll|exe|pyd)$/.test(name)) return 'win32'
  if (name.endsWith('.dylib')) return 'darwin'
  if (name.endsWith('.so') && name.includes('linux')) return 'linux'
  return undefined
}

export function debugpyShips(platform: NodeJS.Platform): (path: string) => boolean {
  return path => {
    const runsOn = debugpyBinaryPlatform(path)
    return !debugpyDebugSymbols(path) && (runsOn === undefined || runsOn === platform)
  }
}
