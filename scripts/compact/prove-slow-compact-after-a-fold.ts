#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { dist as builtDist, sceneRoot } from '../hooks/lib/runDoor.ts'
import { spawnDirect } from '../lib/cutRun.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const distAt = process.argv.indexOf('--dist')
const dist = distAt < 0 ? builtDist : resolve(process.argv[distAt + 1]!)

let failed = 0
function check(label: string, ok: boolean, detail: string): void {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${detail}`}`)
}
const HINT = 'the words are nothingToFoldLine in src/engine/compaction/fold/foldLimits.ts, chosen by nothingToFoldReason in src/engine/compaction/fold/projection.ts'

const paths = sceneRoot('compact-after-a-fold-')
writeFileSync(join(paths.home, 'settings.json'), '{}')

const long = (mark: string): string => `${Array.from({ length: 1024 }, (_, index) => createHash('sha256').update(`${mark}${index}`).digest('hex')).join('\n')}\n${mark}`
const answer = (mark: string, inputTokens: number): ScriptedTurn => ({ kind: 'text', text: long(mark), usage: { input_tokens: inputTokens, output_tokens: 24_000 } })
const summary = (words: string): ScriptedTurn => ({ kind: 'text', text: `Where Work Stands: ${words}`, usage: { input_tokens: 59_000, output_tokens: 40 } })
const LATER = ['fourth', 'fifth', 'sixth', 'seventh']
const fixture = await startFixtureApi([
  answer('FIRST-ANSWER', 35_000),
  answer('SECOND-ANSWER', 60_000),
  summary('two long answers were given; nothing is open.'),
  { kind: 'text', text: 'A SHORT THIRD ANSWER', usage: { input_tokens: 37_000, output_tokens: 30 } },
  ...LATER.map((word, at) => answer(`${word.toUpperCase()}-ANSWER`, 84_000 + at * 24_000)),
  summary('seven answers were given; nothing is open.'),
])

type Run = { code: number | null; requests: number; said: string }

async function run(args: string[], prompt: string): Promise<Run> {
  const before = fixture.messageRequests().length
  const door = spawnDirect('node', [dist, 'run', ...args, prompt], {
    cwd: paths.cwd,
    env: {
      ...process.env,
      MERCURY_CONFIG_DIR: paths.home,
      MERCURY_CREDENTIAL_STORE: 'file',
      ANTHROPIC_API_KEY: 'proof-key-ci-gate-not-a-real-key',
      ANTHROPIC_BASE_URL: fixture.url,
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_TRUST_DIALOG_ACCEPTED: '1',
    },
  })
  const guard = setTimeout(() => { door.cut('SIGKILL') }, 180_000)
  const { code, stdout, stderr } = await door.done
  clearTimeout(guard)
  return { code, requests: fixture.messageRequests().length - before, said: `${stdout}\n${stderr}` }
}

const tokensOf = (figure: string | undefined): number => {
  const match = /^([\d.]+)(k?)$/.exec(figure ?? '')
  return match === null ? NaN : Number(match[1]) * (match[2] === 'k' ? 1000 : 1)
}

try {
  const opened = await run(['--format', 'rows'], 'first prompt')
  const session = String(opened.said.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Record<string, unknown>).find(row => row.type === 'session')?.session_id ?? '')
  const resume = ['--resume', session]
  const second = await run(resume, 'second prompt')
  const folded = await run(resume, '/compact')
  check('the scene: two long turns fold once', opened.code === 0 && second.code === 0 && folded.code === 0 && folded.said.includes('Compacted') && folded.requests === 1, `rc ${opened.code}/${second.code}/${folded.code}; ${folded.requests} request(s); ${folded.said.slice(-400)}`)

  const third = await run(resume, 'third prompt')
  const again = await run(resume, '/compact')
  const line = again.said.split('\n').find(row => row.includes('Nothing to compact')) ?? ''
  console.log(`  /compact said: ${line.trim()}`)
  check('a short turn after the fold, then /compact: nothing is folded and no request is made', third.code === 0 && again.requests === 0 && line !== '', `rc ${third.code}/${again.code}; ${again.requests} request(s); ${again.said.slice(-400)}`)
  check('the words do not say the last fold holds the conversation: a turn came after it', !line.includes('already holds this conversation'), `${line} · ${HINT}`)
  const figures = /the recent turns are kept whole \(([\d.]+k?) of the ([\d.]+k?) tokens\)\. \/compact folds again once they pass ([\d.]+k?) tokens\./.exec(line)
  const [kept, context, limit] = [tokensOf(figures?.[1]), tokensOf(figures?.[2]), tokensOf(figures?.[3])]
  check('they say the recent turns are kept whole, how much they hold, and when /compact folds again', figures !== null && kept > 0 && kept < limit && kept < context, `${line} · ${HINT}`)

  const later: Run[] = []
  for (const word of LATER) later.push(await run(resume, `${word} prompt`))
  const refolded = await run(resume, '/compact')
  check('once the turns since the fold have passed that figure, /compact folds again', later.every(turn => turn.code === 0) && refolded.code === 0 && refolded.said.includes('Compacted') && refolded.requests === 1, `rc ${later.map(turn => turn.code).join('/')}/${refolded.code}; ${refolded.requests} request(s); ${refolded.said.slice(-400)}`)
} finally {
  await fixture.close()
  removeScratch(paths.root)
}
console.log(failed === 0 ? 'ALL PASS' : `${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
