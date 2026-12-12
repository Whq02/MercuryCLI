#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const WHERE = 'a mentioned file is admitted by generateFileAttachment and a changed one is found by getChangedFiles, both in src/engine/attachments/fileAttachments.ts'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 500)} — ${WHERE}`}`)
}
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'file-admission-')))
const project = join(scratch, 'project')
mkdirSync(join(project, 'secret'), { recursive: true })
writeFileSync(join(project, 'notes.txt'), 'alpha line\nbeta line\n')
writeFileSync(join(project, 'secret', 'keys.txt'), 'SECRET-WORD\n')
writeFileSync(join(project, 'huge.txt'), Array.from({ length: 5000 }, (_, line) => `huge ${line} ${'x'.repeat(80)}`).join('\n'))
writeFileSync(join(project, 'rounded.txt'), 'a'.repeat(1_048_525))
writeFileSync(join(project, 'long.txt'), Array.from({ length: 2500 }, (_, line) => `long line ${line} ${'y'.repeat(80)}`).join('\n'))
const count = (text: string, needle: string): number => text.split(needle).length - 1

try {
  await withFixtureRunner(
    [1, 2, 3, 4].map(turn => ({ kind: 'text' as const, text: `Turn ${turn} done.`, whenSaid: `Turn ${turn}` })),
    async (runner, api) => {
      const sent: string[] = []
      const turn = async (n: number, words: string): Promise<void> => {
        await runner.prompt(`Turn ${n}: ${words}`)
        await runner.waitFor(`turn ${n} ends`, row => row.type === 'outcome' && row.turn === n, 60_000)
        sent.push(api.messageRequests().filter(request => !request.path.includes('count_tokens')).map(request => request.raw ?? JSON.stringify(request.body)).at(-1) ?? '')
      }
      await turn(1, 'read @notes.txt and @secret/keys.txt')
      check('a mentioned file reaches the model', count(sent[0]!, 'alpha line') === 1, `${count(sent[0]!, 'alpha line')} copies`)
      check('a mentioned file a deny rule covers is not attached', !sent[0]!.includes('SECRET-WORD'))
      await turn(2, 'again @notes.txt')
      check('mentioning a file again while it is unchanged attaches no second copy', count(sent[1]!, 'alpha line') === 1, `${count(sent[1]!, 'alpha line')} copies`)
      writeFileSync(join(project, 'notes.txt'), 'alpha line\nbeta changed\n')
      await turn(3, 'carry on')
      check('a file that changed on disk after it was read comes back as its changed lines', count(sent[2]!, 'beta changed') === 1, sent[2]!.slice(-600))
      await turn(4, 'look at @huge.txt and @rounded.txt and @long.txt')
      check('a mentioned file over the size limit is dropped with words that say why and point to Read', /huge\.txt was mentioned, but it could not be read and was dropped from this turn: The file is [\d.]+KB, over the 256KB limit for a mentioned file/.test(sent[3]!) && !sent[3]!.includes('huge 1 '), sent[3]!.slice(-800))
      check('a file that rounds to one megabyte is named in megabytes', sent[3]!.includes('rounded.txt was mentioned, but it could not be read and was dropped from this turn: The file is 1MB,'), sent[3]!.match(/rounded\.txt was mentioned.{0,120}/)?.[0])
      check('a mentioned file longer than one read is attached from its start, cut where the window fits, and says so', sent[3]!.includes('long line 0 ') && !sent[3]!.includes('long line 2499 ') && /long\.txt was too large — only its first \d+ lines are shown above/.test(sent[3]!), sent[3]!.slice(sent[3]!.lastIndexOf('long line') - 50, sent[3]!.lastIndexOf('long line') + 400))
    },
    { cwd: project, argv: ['--block-tools', 'Read(secret/**)'] },
  )
} finally {
  removeScratch(scratch)
}
console.log(`file admission: ${failures} failed`)
process.exit(failures ? 1 : 0)
