import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { relativeSlashed } from '../lib/platformPath.ts'
const root = join(import.meta.dir, '../..')
const forbidden = [
  'The socket address has no target.',
  'a completed, stopped or failed one is resumed from its transcript with your message as its next turn',
  'message and you will be notified when it completes',
  'a SendMessage revives it',
  'or by SendMessage to its id',
  'To continue this agent, use ${SEND_MESSAGE_TOOL_NAME}',
  'back up, address ${SEND_MESSAGE_TOOL_NAME}',
  'a message to that id (SendMessage) resumes it',
  'one-line outcome through ${SEND_MESSAGE_TOOL_NAME}',
]
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name)) : /\.(tsx?|txt)$/.test(entry.name) ? [join(dir, entry.name)] : [])
const sources = walk(join(root, 'src')).filter(path => relativeSlashed(root, path) !== 'src/commands/update-notes/changelogArchive.ts').map(path => [relativeSlashed(root, path), readFileSync(path, 'utf8')] as const)
let failures = 0
for (const words of forbidden) {
  const hits = sources.filter(([, text]) => text.includes(words)).map(([path]) => path)
  if (hits.length > 0) failures++
  console.log(`[${hits.length === 0 ? 'PASS' : 'FAIL'}] retired resume-road words absent: ${JSON.stringify(words)}${hits.length ? ` — ${hits.join(', ')} (reword these words out of each listed file under src/)` : ''}`)
}
const RETIRED_TOOL = ['Send', 'Message'].join('')
const named = new RegExp(`(?<![A-Za-z0-9_$])${RETIRED_TOOL}(?![A-Za-z0-9_$])`)
const EXCUSED: Record<string, string> = {
  'src/screen/prompts-panel/rows.ts': 'reads the calls a session recorded on an older build, so the Prompts panel still lists what that lead told its agents; nothing typed reaches it',
}
const holders = sources.filter(([, text]) => named.test(text)).map(([path]) => path)
const strangers = holders.filter(path => !(path in EXCUSED))
if (strangers.length > 0) failures++
console.log(`[${strangers.length === 0 ? 'PASS' : 'FAIL'}] the retired tool's name stands in no file under src/ but its excused readers${strangers.length ? ` — ${strangers.join(', ')} (take the name out of each listed file: the tool is gone, and a note to a seat is a CrewBoard post)` : ''}`)
const cured = Object.keys(EXCUSED).filter(path => !holders.includes(path))
if (cured.length > 0) failures++
console.log(`[${cured.length === 0 ? 'PASS' : 'FAIL'}] every excused reader still holds the name (${Object.entries(EXCUSED).map(([path, why]) => `${path}: ${why}`).join(' · ')})${cured.length ? ` — ${cured.join(', ')} no longer holds it: take its entry out of EXCUSED in scripts/identity/prove-sendmessage-resume-words-gone.ts` : ''}`)
console.log(`sendmessage-resume-words-gone: ${forbidden.length + 2} checks, ${failures} failed`)
process.exit(failures ? 1 : 0)
