import { existsSync, mkdirSync, mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { historyHead } from '../../src/sessions/transcripts/historyParts.ts'
import { readTranscriptRecordIds, scanTranscriptEntriesForward } from '../../src/sessions/transcripts/transcriptReader.ts'
import { readTranscript } from '../../src/daemon/phone-door/chat/records.ts'
import { removeScratch } from '../lib/removeScratch.ts'

let failed = 0
function check(label: string, ok: boolean, detail: string): void {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${detail}`}`)
}
const HINT = 'a transcript is read only from a file: transcriptFile in src/sessions/transcripts/transcriptBytes.ts, used by historyHead in src/sessions/transcripts/historyParts.ts and by the reader io beside it'

const outcome = async (read: () => unknown): Promise<string> => {
  try {
    return `read as ${JSON.stringify(await read(), (_key, value: unknown) => (value instanceof Set ? [...value] : value))}`
  } catch (error) {
    return `refused: ${(error as Error).message}`
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'transcript-is-a-file-'))
try {
  const made = join(scratch, 'session.jsonl')
  mkdirSync(made)
  const folders = [
    { folder: made, named: 'a folder made at a transcript\'s path' },
    ...(existsSync('/dev/fd') && statSync('/dev/fd').isDirectory() ? [{ folder: '/dev/fd', named: '/dev/fd (a folder of no size, as every folder is on Windows)' }] : []),
  ]
  const refused = (said: string): boolean => said.startsWith('refused: ')
  for (const { folder, named } of folders) {
    console.log(`${named}: ${folder}, ${statSync(folder).size} bytes by its file system`)
    const head = await outcome(() => historyHead(folder))
    check(`${named} is no history: its head is refused`, refused(head), `${HINT}; ${head}`)
    const door = await outcome(() => readTranscript(folder, 0, 1 << 20))
    check(`the phone's door does not take ${named} for a chat read whole and empty`, refused(door), `${HINT}; ${door}`)
    const forward = await outcome(() => scanTranscriptEntriesForward(folder, () => {}))
    const ids = await outcome(() => readTranscriptRecordIds(folder))
    check(`a session's reader does not take ${named} for an empty session: read forward and gathered for its record ids, it is refused`, refused(forward) && refused(ids), `${HINT}; forward ${forward}; ids ${ids}`)
  }
} finally {
  removeScratch(scratch)
}
console.log(failed === 0 ? 'ALL PASS' : `${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
