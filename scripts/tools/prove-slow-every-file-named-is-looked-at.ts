#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { toolVerdicts, type ToolCall } from '../lib/toolVerdicts.ts'

const distAt = process.argv.indexOf('--dist')
if (distAt !== -1) process.env.MERCURY_PROOF_DIST = resolve(process.argv[distAt + 1] ?? '')

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'every-file-')))

let failures = 0
function check(label: string, ok: boolean, detail: string | undefined, fix: string): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(detail ?? 'no answer').slice(0, 700)} — ${fix}`}`)
}

try {
  {
    const FIX = 'the diagnostic.check step in src/tools/engines/journeys/runner.ts parses every file the step names and fails a step that names none'
    const root = join(scratch, 'journey')
    mkdirSync(root)
    const files = Array.from({ length: 21 }, (_, i) => `part${String(i + 1).padStart(2, '0')}.ts`)
    files.forEach((file, i) => writeFileSync(join(root, file), i === 20 ? 'export const broken = (\n' : `export const part${i + 1} = ${i + 1}\n`))
    const journey = (objective: string, names: string[]): ToolCall => ({ name: 'Journey', input: { op: 'run', objective, steps: [{ kind: 'diagnostic.check', files: names }] } })
    const [, [all, twenty, none]] = await toolVerdicts(
      [{ calls: [{ name: 'ToolSearch', input: { query: 'select:Journey' } }] }, { calls: [journey('every part parses', files), journey('the first twenty parts parse', files.slice(0, 20)), journey('no part is named', [])] }],
      { cwd: root, argv: ['--sovereign'] },
    )
    check('21 files, the last one broken: the step fails and names the file', all !== undefined && all.said.includes('[failed]') && all.said.includes('FAIL 0. diagnostic.check') && all.said.includes('part21.ts') && !all.said.includes('clean on 21 file(s)'), all?.said, FIX)
    check('the first 20, all sound: the step passes and says 20', twenty !== undefined && !twenty.refused && twenty.said.includes('[succeeded]') && twenty.said.includes('parse diagnostics clean on 20 file(s)'), twenty?.said, FIX)
    check('no file named: the step does not pass', none !== undefined && none.said.includes('[failed]') && none.said.includes('nothing was checked') && !none.said.includes('clean on 0 file(s)'), none?.said, FIX)
  }
  {
    const FIX = 'gitStatus in src/platform/git-graph/observe.ts takes every changed file into the digest: the content of the first 500 by path, the size and time of the rest'
    const root = join(scratch, 'status')
    mkdirSync(root)
    writeFileSync(join(root, 'README.md'), '# fixture\n')
    for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=Proof', '-c', 'user.email=proof@example.com', 'commit', '-q', '-m', 'The fixture as it starts.']]) {
      const ran = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
      if (ran.status !== 0) throw new Error(`git ${args.join(' ')} failed in the fixture: ${ran.stderr}`)
    }
    const names = Array.from({ length: 501 }, (_, i) => `f${String(i + 1).padStart(3, '0')}.txt`)
    for (const name of names) writeFileSync(join(root, name), `${name}\n`)
    const status: ToolCall = { name: 'Git', input: { op: 'status' } }
    const digestOf = (said: string | undefined): string => /digest ([0-9a-f]+)/.exec(said ?? '')?.[1] ?? ''
    const [, [before], [same], [after]] = await toolVerdicts(
      [
        { calls: [{ name: 'ToolSearch', input: { query: 'select:Git' } }] },
        { calls: [status] },
        { calls: [status] },
        { calls: () => { writeFileSync(join(root, names[500]!), 'these are other words, and more of them\n'); return [status] } },
      ],
      { cwd: root, argv: ['--sovereign'] },
    )
    check('501 changed files: the status names them and carries a digest', before !== undefined && before.said.includes('501 changed file(s)') && digestOf(before.said) !== '', before?.said.slice(0, 300), FIX)
    check('nothing changed: the digest is the same', digestOf(same?.said) !== '' && digestOf(same?.said) === digestOf(before?.said), `${digestOf(before?.said)} then ${digestOf(same?.said)}`, FIX)
    check('the 501st file rewritten: the digest moves', digestOf(after?.said) !== '' && digestOf(after?.said) !== digestOf(before?.said), `${digestOf(before?.said)} then ${digestOf(after?.said)}`, FIX)
  }
} finally {
  removeScratch(scratch)
}
console.log(`every file named is looked at: ${failures} failed`)
process.exit(failures ? 1 : 0)
