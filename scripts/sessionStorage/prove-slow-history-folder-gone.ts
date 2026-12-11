import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { dist as builtDist, sceneRoot } from '../hooks/lib/runDoor.ts'
import { spawnDirect } from '../lib/cutRun.ts'
import { startFixtureApi, type CapturedRequest, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const distAt = process.argv.indexOf('--dist')
const dist = distAt < 0 ? builtDist : resolve(process.argv[distAt + 1]!)

let failed = 0
function check(label: string, ok: boolean, detail: string): void {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${detail}`}`)
}
const HINT_WALK = 'the walk over the sealed parts is sealedExtents in src/sessions/transcripts/historyParts.ts; every write of a record goes through it (scanRecordIds in src/sessions/transcripts/transcriptReader.ts)'
const HINT_OWNED = 'what a deletion takes with the transcript is ownedHistoryParts in src/sessions/transcripts/historyParts.ts; the figure it reports is summed in operatorPruneTranscripts (src/daemon/switchboard/transcriptPruneDoor.ts)'
const HINT_NOTICE = 'the line is untoldMissingHistoryLines in src/sessions/transcripts/missingHistory.ts, said with the first message in src/engine/user-input/processUserInput.ts'
const NOTICE = 'Older history of this session is not on this computer'

const long = (mark: string): string => `${Array.from({ length: 1024 }, (_, index) => createHash('sha256').update(`${mark}${index}`).digest('hex')).join('\n')}\n${mark}`
const answer = (mark: string, inputTokens: number): ScriptedTurn => ({ kind: 'text', text: long(mark), usage: { input_tokens: inputTokens, output_tokens: 24_000 } })
const summary = (words: string): ScriptedTurn => ({ kind: 'text', text: `Where Work Stands: ${words}`, usage: { input_tokens: 59_000, output_tokens: 40 } })
const LATER = ['fourth', 'fifth', 'sixth', 'seventh']

type Run = { code: number | null; wire: CapturedRequest[]; said: string; out: string; err: string }
const times = (text: string, words: string): number => text.split(words).length - 1

const filesUnder = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)])) : [])

const bytesUnder = (path: string): string => (statSync(path).isDirectory() ? filesUnder(path) : [path]).map(file => `${file} ${createHash('sha256').update(readFileSync(file)).digest('hex')}`).sort().join('\n')

type Linked = { link: string; outside: string }

async function scene(name: string, lose: (historyDir: string, root: string) => Linked | void, then: 'go on' | 'delete', folds: 1 | 2 = 1): Promise<void> {
  const paths = sceneRoot('history-gone-')
  writeFileSync(join(paths.home, 'settings.json'), '{}')
  const fixture = await startFixtureApi([
    answer('FIRST-ANSWER', 35_000),
    answer('SECOND-ANSWER', 60_000),
    summary('two long answers were given; nothing is open.'),
    answer('THIRD-ANSWER', 60_000),
    ...LATER.map((word, at) => answer(`${word.toUpperCase()}-ANSWER`, 84_000 + at * 24_000)),
    summary('seven long answers were given; nothing is open.'),
    { kind: 'text', text: 'EIGHTH-ANSWER' },
  ])
  const mercury = async (args: string[]): Promise<Run> => {
    const before = fixture.messageRequests().length
    const door = spawnDirect('node', [dist, ...args], {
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
    return { code, wire: fixture.messageRequests().slice(before), said: `${stdout}\n${stderr}`, out: stdout, err: stderr }
  }
  const run = (args: string[], prompt: string): Promise<Run> => mercury(['run', '--format', 'rows', ...args, prompt])
  const transcriptOf = (session: string): string => {
    const projects = join(paths.home, 'projects')
    for (const dir of readdirSync(projects)) {
      const file = join(projects, dir, `${session}.jsonl`)
      if (existsSync(file)) return file
    }
    throw new Error(`no transcript for ${session}`)
  }
  const sent = (turn: Run): string => JSON.stringify(turn.wire[0]?.body ?? '')
  try {
    const opened = await run([], 'first prompt')
    const session = String(opened.said.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Record<string, unknown>).find(row => row.type === 'session')?.session_id ?? '')
    const resume = ['--resume', session]
    const second = await run(resume, 'second prompt')
    const folded = await run(resume, '/compact')
    const file = transcriptOf(session)
    const historyDir = join(dirname(file), basename(file, '.jsonl'), 'history')
    const sealed = readFileSync(file, 'utf8').startsWith('{"annotations":{"historyPart":1,') && existsSync(historyDir) && readdirSync(historyDir).some(part => part.endsWith('.jsonl'))
    check(`${name}: the scene: two turns fold once, the live transcript names a sealed part and the part is in the history folder`, opened.code === 0 && second.code === 0 && folded.code === 0 && sealed, `rc ${opened.code}/${second.code}/${folded.code}; ${existsSync(historyDir) ? readdirSync(historyDir).join(', ') : 'no history folder'}; ${folded.said.slice(-300)}`)

    if (folds === 2) {
      const more = [await run(resume, 'third prompt')]
      for (const word of LATER) more.push(await run(resume, `${word} prompt`))
      const again = await run(resume, '/compact')
      const parts = readdirSync(historyDir).filter(part => part.endsWith('.jsonl'))
      check(`${name}: the scene: five more turns fold a second time, so the history folder holds two parts`, more.every(turn => turn.code === 0) && again.code === 0 && parts.length === 2, `rc ${more.map(turn => turn.code).join('/')}/${again.code}; ${readdirSync(historyDir).join(', ')}; ${again.said.slice(-300)}`)
    }
    const linked = lose(historyDir, paths.root)
    if (linked !== undefined) {
      const before = bytesUnder(linked.outside)
      const refused = await mercury(['sessions', 'delete', session, '--yes'])
      check(`${name}: mercury sessions delete refuses the session, and what lies outside its own folder is as it was`, refused.code === 1 && refused.said.includes('was not deleted') && existsSync(file) && lstatSync(linked.link).isSymbolicLink() && bytesUnder(linked.outside) === before, `rc ${refused.code}; transcript ${existsSync(file) ? 'still there' : 'gone'}; outside ${bytesUnder(linked.outside) === before ? 'as it was' : 'CHANGED'}; ${refused.said.trim().slice(-300)}; ${HINT_OWNED}`)
      return
    }
    if (then === 'delete') {
      const store = dirname(file)
      const sizes = new Map(filesUnder(store).filter(path => path.slice(store.length + 1).startsWith(session)).map(path => [path, statSync(path).size]))
      const deleted = await mercury(['sessions', 'delete', session, '--yes'])
      const stayed = [...sizes.keys()].filter(path => existsSync(path)).map(path => path.slice(store.length + 1))
      const left = [...sizes].filter(([path]) => !existsSync(path)).reduce((sum, [, size]) => sum + size, 0)
      const freed = /— (\d+) KB freed\./.exec(deleted.said)?.[1]
      check(`${name}: mercury sessions delete removes the session and what is left of its history folder`, deleted.code === 0 && !existsSync(file) && !existsSync(historyDir), `rc ${deleted.code}; transcript ${existsSync(file) ? 'still there' : 'gone'}; history folder ${existsSync(historyDir) ? readdirSync(historyDir).join(', ') : 'gone'}; ${deleted.said.trim().slice(-300)}; ${HINT_OWNED}`)
      check(`${name}: it says "Deleted session" with no file of the session left on disk`, deleted.said.includes(`Deleted session ${session}`) && stayed.length === 0, `still on disk: ${stayed.join(', ') || 'nothing'}; ${deleted.said.trim().slice(-200)}; ${HINT_OWNED}`)
      check(`${name}: the figure it gives as freed is what left the disk (${Math.max(1, Math.round(left / 1024))} KB)`, freed === String(Math.max(1, Math.round(left / 1024))), `it said ${freed === undefined ? 'no figure' : `${freed} KB`}; the session's files that are gone held ${left} bytes; ${HINT_OWNED}`)
      return
    }
    const bytesBefore = statSync(file).size
    const third = await run(resume, 'third prompt')
    const bytesAfter = statSync(file).size
    check(`${name}: the next turn is answered and its request still carries the fold`, third.code === 0 && sent(third).includes('Where Work Stands: two long answers were given') && sent(third).includes('third prompt'), `rc ${third.code}; ${sent(third).slice(0, 300)}; ${third.said.slice(-300)}`)
    check(`${name}: the turn is saved: the live transcript grows by the answer`, bytesAfter > bytesBefore + 60_000 && readFileSync(file, 'utf8').includes('THIRD-ANSWER'), `${bytesBefore} bytes before, ${bytesAfter} after; ${HINT_WALK}`)
    check(`${name}: the session says once, on standard error, that its older history is gone and that it goes on from its last fold`, times(third.err, NOTICE) === 1 && times(third.err, 'The session goes on from its last fold') === 1 && times(third.out, NOTICE) === 0, `${times(third.err, NOTICE)} time(s) on standard error, ${times(third.out, NOTICE)} on standard output · ${HINT_NOTICE} · ${third.said.split('\n').filter(line => line.includes('history')).join(' | ').slice(0, 400)}`)

    const later: Run[] = []
    for (const word of LATER) later.push(await run(resume, `${word} prompt`))
    const refolded = await run(resume, '/compact')
    const live = readFileSync(file, 'utf8')
    check(`${name}: the session folds again and the fold is written`, later.every(turn => turn.code === 0) && refolded.code === 0 && refolded.said.includes('Compacted') && live.includes('seven long answers were given'), `rc ${later.map(turn => turn.code).join('/')}/${refolded.code}; ${refolded.said.slice(-300)}; ${HINT_WALK}`)

    const after = await run(resume, 'eighth prompt')
    check(`${name}: and the session goes on from that fold`, after.code === 0 && sent(after).includes('Where Work Stands: seven long answers were given') && sent(after).includes('eighth prompt') && readFileSync(file, 'utf8').includes('EIGHTH-ANSWER'), `rc ${after.code}; ${sent(after).slice(0, 300)}`)
  } finally {
    await fixture.close()
    removeScratch(paths.root)
  }
}

const loseFolder = (historyDir: string): void => rmSync(historyDir, { recursive: true })
const loseParts = (historyDir: string): void => {
  for (const part of readdirSync(historyDir)) if (part.endsWith('.jsonl')) rmSync(join(historyDir, part))
}
await scene('folder', loseFolder, 'go on')
await scene('parts', loseParts, 'go on')
const loseIndexes = (historyDir: string): void => {
  for (const part of readdirSync(historyDir)) if (part.endsWith('.index')) rmSync(join(historyDir, part))
}
const loseNewestPart = (historyDir: string): void => {
  const newest = Math.max(...readdirSync(historyDir).filter(part => part.endsWith('.jsonl')).map(part => parseInt(part, 10)))
  rmSync(join(historyDir, `${newest}.jsonl`))
  rmSync(join(historyDir, `${newest}.jsonl.index`))
}
await scene('folder, deleted', loseFolder, 'delete')
await scene('parts, deleted', loseParts, 'delete')
await scene('indexes, deleted', loseIndexes, 'delete')
await scene('newest of two parts, deleted', loseNewestPart, 'delete', 2)
await scene('nothing lost, deleted', () => {}, 'delete', 2)
await scene('history is a link to a folder elsewhere', (historyDir, root) => {
  const outside = join(root, 'elsewhere')
  renameSync(historyDir, outside)
  symlinkSync(outside, historyDir)
  return { link: historyDir, outside }
}, 'delete')
await scene('a part is a link to a file elsewhere', (historyDir, root) => {
  const link = join(historyDir, readdirSync(historyDir).find(name => name.endsWith('.jsonl'))!)
  const outside = join(root, 'elsewhere.jsonl')
  renameSync(link, outside)
  symlinkSync(outside, link)
  return { link, outside }
}, 'delete')

console.log(failed === 0 ? 'ALL PASS' : `${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
