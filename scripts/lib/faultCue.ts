import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function cueListener(dir: string, handler: string): string {
  return [
    "const { existsSync, rmSync, watch } = require('node:fs')",
    `const folder = ${JSON.stringify(dir)}`,
    'const name = String(process.pid)',
    "const cue = require('node:path').join(folder, name)",
    'const arrived = () => {',
    '  if (!existsSync(cue)) return',
    '  rmSync(cue)',
    `  ;(${handler})()`,
    '}',
    'watch(folder, (_event, file) => { if (file === null || file === name) arrived() }).unref()',
    'arrived()',
    '',
  ].join('\n')
}

export function fireCue(dir: string, pid: number): void {
  writeFileSync(join(dir, String(pid)), '')
}
