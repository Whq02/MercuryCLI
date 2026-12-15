import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function generateTempFilePath(): string {
  return join(tmpdir(), `mercury-prompt-${randomUUID()}.md`)
}
