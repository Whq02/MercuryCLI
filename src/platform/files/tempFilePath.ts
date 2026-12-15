import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function generateTempFilePath(
  prefix: string = 'mercury-prompt',
  extension: string = '.md',
): string {
  return join(tmpdir(), `${prefix}-${randomUUID()}${extension}`)
}
