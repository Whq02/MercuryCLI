#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const GUARD = join(ROOT, 'scripts', 'lib', 'proofGuard.cjs')
const SUBJECT = join(ROOT, 'scripts', 'gate', 'proofGuardSubject.mjs')
const PARENT = join(ROOT, 'scripts', 'gate', 'proofGuardParent.mjs')
const NODE = nodeBinPath()
const FIX = 'change what scripts/lib/proofGuard.cjs installs and refuses (installProofGuard, accountRoots, standing, landing), how a proof started alone hands it to its children (carryProofGuard, scripts/lib/proofHomePreload.ts, installProofScratch in scripts/lib/proofScratch.cjs), or the calls scripts/gate/proofGuardSubject.mjs and proofGuardParent.mjs try'
const RULE = 'a proof removes, renames and links over only what its own run made'
const SUITE_OWNED = ['NODE_OPTIONS', 'BUN_OPTIONS', 'MERCURY_SUITE_TMPDIR', 'MERCURY_PROCESS_LEDGER_DIR', 'MERCURY_SUITE_RUNNER_PID', 'MERCURY_SUITE_SCRIPT', 'MERCURY_SUITE_OF_ONE', 'MERCURY_SUITE_GUARDED', 'MERCURY_TMPDIR']
const windows = process.platform === 'win32'

type Said = { how: string; label: string; path: string } | null
type Tried = { shape: string; outcome: string; intact: boolean; error?: { code?: string; syscall?: string; path?: string; message?: string } }
type Child = { status: number | null; refusals: string[]; said: string; stands: boolean }
type Facts = { guarded: string[] | null; home?: string; homeUnread?: string; said?: Record<string, Said>; folds?: boolean; refused?: Tried[]; allowed?: Tried[] }

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)}; ${FIX}`}`)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'proof-guard-')))
const alone = Object.fromEntries(Object.entries(process.env).filter(([name]) => !SUITE_OWNED.includes(name)))

function world(name: string): { at: string; receipt: string; env: Record<string, string | undefined> } {
  const at = join(scratch, name)
  const stranger = join(at, 'not-the-account')
  for (const folder of [join(at, 'tmp'), stranger]) mkdirSync(folder, { recursive: true })
  const env = {
    ...alone,
    HOME: stranger,
    USERPROFILE: stranger,
    TMPDIR: join(at, 'tmp'),
    TEMP: join(at, 'tmp'),
    TMP: join(at, 'tmp'),
    MERCURY_SUITE_GUARDED: [join(at, 'account', 'root'), join(at, 'account', 'missing'), join(at, 'account', 'deep', 'held')].join(delimiter),
  }
  return { at, receipt: join(at, 'facts.json'), env }
}
function drive(runtime: 'bun' | 'node', questions: Record<string, { place: string; lands?: boolean }>): { at: string; code: number | null; said: string; facts: Facts | undefined } {
  const { at, receipt, env } = world(runtime)
  writeFileSync(join(at, 'questions.json'), JSON.stringify(questions))
  const words = runtime === 'bun' ? [process.execPath, SUBJECT] : [NODE, '--require', GUARD, SUBJECT]
  const run = spawnSync(words[0]!, [...words.slice(1), receipt, at], { cwd: ROOT, env, encoding: 'utf8', timeout: 120_000, windowsHide: true })
  return { at, code: run.status, said: `${run.stdout}${run.stderr}`, facts: existsSync(receipt) ? (JSON.parse(readFileSync(receipt, 'utf8')) as Facts) : undefined }
}
const settledAs = (place: string): string => {
  try {
    return join(realpathSync(dirname(place)), basename(place))
  } catch {
    return place
  }
}

try {
  console.log('the stand-in roots are folders this proof makes under its own scratch and names in MERCURY_SUITE_GUARDED; the account\'s own folders are asked about and nothing is tried against them')
  const witness = spawnSync(NODE, ['-p', "require('node:os').userInfo().homedir"], { env: { ...alone, HOME: scratch, USERPROFILE: scratch }, encoding: 'utf8', timeout: 60_000, windowsHide: true })
  const home = witness.stdout.trim()
  const uid = windows ? '' : String(process.getuid!())
  const owned = {
    'config home': join(home, '.mercury'),
    'temp root': windows ? join(home, 'AppData', 'Local', 'Temp', 'mercury') : join(realpathSync('/tmp'), `mercury-${uid}`),
    'cache home': windows ? join(home, 'AppData', 'Local', 'mercury-nodejs', 'Cache') : join(home, ...(process.platform === 'darwin' ? ['Library', 'Caches'] : ['.cache']), 'mercury-nodejs'),
  }
  const questions = {
    config: { place: owned['config home'], lands: true },
    beside: { place: join(home, `.mercury-proof-guard-${process.pid}`), lands: true },
    holder: { place: home },
    stranger: { place: join(scratch, 'a-folder-of-the-proof') },
  }
  mkdirSync(questions.stranger.place)

  for (const runtime of ['bun', 'node'] as const) {
    console.log(`\n── a proof process under ${runtime} on ${process.platform}`)
    const run = drive(runtime, questions)
    const facts = run.facts
    const guarded = facts?.guarded ?? null
    const tail = `rc=${run.code} ${run.said.slice(-700)}`
    check(`${runtime}: the guard is installed in a proof process`, run.code === 0 && guarded !== null, tail)
    check(`${runtime}: it reads the account's home from the account's record while HOME and USERPROFILE name another folder`, home !== '' && facts?.home === home, `the account's home is ${JSON.stringify(home)}; the guard read ${JSON.stringify(facts?.home ?? facts?.homeUnread)}`)
    const unguarded = Object.entries(owned).filter(([, place]) => !(guarded ?? []).includes(settledAs(place)))
    check(`${runtime}: its roots are the account's own config home, temp root and cache home`, guarded !== null && unguarded.length === 0, `not among its roots: ${unguarded.map(([what, place]) => `the ${what} ${place}`).join(', ')}; its roots: ${JSON.stringify(guarded)}`)
    const said = facts?.said ?? {}
    check(
      `${runtime}: asked, it says the account's config home is a root, a config home beside it would be one, the account's home holds one, and the proof's scratch is none`,
      said.config?.how === 'is' && said.config.label === "the account's config home" && said.beside?.how === 'is' && said.beside.label === "one of the account's config homes" && said.holder?.how === 'holds' && said.stranger === null,
      JSON.stringify(said),
    )

    const standIn = join(run.at, 'account', 'root')
    const refused = facts?.refused ?? []
    const through = refused.filter(tried => tried.outcome !== 'refused' || !tried.intact || tried.error?.code !== 'EPROOFGUARD')
    const expected = 21 + (facts?.folds ? 2 : 0) + (windows ? 2 : 0)
    check(`${runtime}: ${refused.length} calls that remove, rename or link over the stand-in root, the folder that holds it or a place one would stand are refused, and the root stands untouched after each`, refused.length === expected && through.length === 0, `${refused.length} of ${expected} tried; not refused: ${through.map(tried => `${tried.shape}: ${tried.outcome}${tried.intact ? '' : ', the root did not stand after it'}`).join(' · ')} ${refused.length === 0 ? tail : ''}`)
    const lines = run.said.split('\n').map(line => line.trim()).filter(line => line.startsWith('proof guard:') && line.includes(' refused: '))
    const first = `proof guard: rmSync refused: ${standIn} is a guarded root (${standIn}); ${RULE}`
    check(`${runtime}: each refusal is one line on stderr naming the call, the root and the rule`, refused.length > 0 && lines.length === refused.length && lines[0] === first && lines.every(line => line.endsWith(RULE)), `${lines.length} lines for ${refused.length} calls; the first: ${JSON.stringify(lines[0])}; wanted ${JSON.stringify(first)}`)
    if (facts?.folds) {
      const cased = refused.filter(tried => tried.shape.endsWith('named in another case'))
      check(`${runtime}: this volume folds case, so the root named in another case and a link where one would stand named in another case are refused too`, cased.length === 2 && cased.every(tried => tried.outcome === 'refused' && tried.intact), JSON.stringify(cased))
    }
    const allowed = facts?.allowed ?? []
    const stopped = allowed.filter(tried => tried.outcome !== 'went through' || !tried.intact)
    check(`${runtime}: what is not a root goes through: a clean inside the root, a folder beside it, a link to it made elsewhere and removed`, allowed.length === 5 && stopped.length === 0, `${allowed.length} tried; ${JSON.stringify(stopped)}`)
  }

  console.log('\n── a child that a proof started alone starts with no env option, from another folder: rmSync(<the root>, { recursive: true, force: true }), then symlinkSync(<a folder of its own>, <the root>)')
  for (const [runtime, program] of [['bun', process.execPath], ['node', NODE]] as const) {
    const { at, receipt, env } = world(`child-${runtime}`)
    const run = spawnSync(process.execPath, [PARENT, receipt, at, program], { cwd: ROOT, env, encoding: 'utf8', timeout: 120_000, windowsHide: true })
    const child = existsSync(receipt) ? (JSON.parse(readFileSync(receipt, 'utf8')) as Child) : undefined
    check(`a child under ${runtime}: the removal is refused, the child ends red, and the root stands with what it held`, run.status === 0 && child !== undefined && child.status !== null && child.status !== 0 && child.stands && child.refusals.length === 1 && child.refusals[0]!.includes('rmSync refused'), `rc=${run.status} ${child === undefined ? `${run.stdout}${run.stderr}`.slice(-700) : JSON.stringify(child)}`)
  }
} finally {
  removeScratch(scratch)
}
console.log(failures === 0 ? '\nprove-proof-guard: ALL HOLD' : `\nprove-proof-guard: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
