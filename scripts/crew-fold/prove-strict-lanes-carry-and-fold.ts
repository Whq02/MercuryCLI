#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { armLaneEnvironment, openLaneWorld, type Lane } from '../crew-leases/laneWorld.ts'

armLaneEnvironment()
Object.assign(process.env, { GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@example.invalid', GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@example.invalid', GIT_CONFIG_NOSYSTEM: '1' })

const REPO = join(import.meta.dir, '..', '..')
const SESSION = '00000000-0000-4000-8000-0000000c1f0d'
const TARGET = 'main'
const WHERE = 'fix: three rules a wave of strict lanes needs. Running is reading: a leased path named as the script a shell or an interpreter runs, or handed to a test runner, is not refused, and a program file\'s own text is not searched (src/tools/shell/leaseTargets.ts). Carrying is not writing: in a helper\'s own worktree a cherry-pick, merge, pull, rebase or branch switch may change a path the helper does not hold when that path ends byte-identical to the incoming commit\'s version (same file). An older copy is not a change: before any line merge the fold lets the target\'s version stand for a path whose lane version the target took on after their common base and has since replaced, and a carried path whose version is another lane\'s unlanded work answers merge_blocked naming that lane, never outside_leases (src/crew/fold/queue.ts, src/crew/fold/ladder.ts)'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the strict-lanes journey ran past 300s: a tool call or a fold never returned; the last row printed above names it. ${WHERE}`)
  process.exit(1)
}, 300_000)
watchdog.unref?.()

const V0 = 'export const rate = 1\n'
const V1 = 'export const rate = 2\n'
const V2 = 'export const rate = 3\n'
const F0 = "export const flags = ['base']\n"
const F3 = "export const flags = ['base']\nexport const beta = true\n"
const NOTES = 'top\none\ntwo\nthree\nfour\nbottom\n'
const NOTES_OWNER = 'top\none\ntwo\nthree\nfour\nbottom by the owner\n'
const NOTES_BLENDER = 'top by the blender\none\ntwo\nthree\nfour\nbottom\n'
const REPORT = 'the carrier\'s own report\n'

const world = await openLaneWorld('strict-lanes-journey', SESSION, {
  'a/ledger.ts': V0,
  'a/flags.ts': F0,
  'a/notes.md': NOTES,
  'b/tool.mjs': "import { appendFileSync } from 'node:fs'\nappendFileSync(process.argv[2], 'written by a tool\\n')\n",
  'c/lib.mjs': 'export const answer = 42\n',
  'proofs/prove-ledger.mjs': "import { answer } from '../c/lib.mjs'\nif (answer !== 42) process.exit(1)\nconsole.log('PROOF-RAN by node')\n",
  'proofs/ledger.test.mjs': "import { test } from 'node:test'\nimport { strictEqual } from 'node:assert'\nimport { answer } from '../c/lib.mjs'\ntest('PROOF-RAN by the test runner', () => strictEqual(answer, 42))\n",
  'proofs/run-all.sh': 'node proofs/prove-ledger.mjs\n',
  'proofs/writes.sh': "printf 'x\\n' > c/lib.mjs\n",
  'proofs/data.json': '{}\n',
})
const leaseDoor = await import(join(REPO, 'src/crew/leases/door.ts'))
const foldDoor = await import(join(REPO, 'src/crew/fold/door.ts')).catch(() => null)
const baseline = await import(join(REPO, 'src/platform/git/worktree/baseline.ts'))

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
git(world.root, 'config', 'core.autocrlf', 'false')
const gitOk = (cwd: string, ...args: string[]): boolean => {
  try {
    git(cwd, ...args)
    return true
  } catch {
    return false
  }
}
const put = (base: string, rel: string, text: string): void => {
  mkdirSync(dirname(join(base, rel)), { recursive: true })
  writeFileSync(join(base, rel), text)
}
const read = (base: string, rel: string): string | null => (existsSync(join(base, rel)) ? readFileSync(join(base, rel), 'utf8') : null)
const head = (cwd: string): string => git(cwd, 'rev-parse', 'HEAD').trim()
const commit = (cwd: string, message: string, ...files: string[]): string => {
  git(cwd, 'add', '--', ...files)
  git(cwd, 'commit', '--quiet', '-m', message)
  return head(cwd)
}
const targetHead = (): string => git(world.root, 'rev-parse', `refs/heads/${TARGET}`).trim()
const onTarget = (rel: string): string | null => {
  try {
    return git(world.root, 'show', `refs/heads/${TARGET}:${rel}`)
  } catch {
    return null
  }
}
const mainStatus = (): string => git(world.root, 'status', '--porcelain').split('\n').filter(line => line !== '' && !line.slice(3).startsWith('.mercury/') && !line.slice(3).startsWith('node_modules')).join(' | ')

type Verdict = { status?: string; reason?: string; stage?: string; paths?: string[]; next?: string; laneId?: string; commitSha?: string }
type Made = { id: string; path: string; lane: Lane; leases: string[]; run: AbortController | null }
const made: Made[] = []
function begun(path: string, id: string, start: string | undefined): void {
  if (start === undefined) return
  put(path, start, `${id} has begun\n`)
  commit(path, `${id}: begins its own work`, start)
}
async function strictLane(id: string, leases: string[], start?: string): Promise<Made> {
  const path = world.worktree(id)
  await baseline.writeWorktreeTarget(path, TARGET)
  begun(path, id, start)
  const run = new AbortController()
  leaseDoor.beginCrewmateProjectLeases(id, run.signal)
  const granted = (await leaseDoor.grantLaunchLeases(id, { root: path, leases, strict_leases: true, seat: id, untilSettled: true })) as { ok: boolean; message?: string }
  check(`${id} starts in its own worktree with strict leases on ${leases.join(' and ')}`, granted.ok, granted.message ?? JSON.stringify(granted).slice(0, 300))
  const lane: Made = { id, path, lane: await world.lane(id, { cwd: path, crewmate: true }), leases, run }
  made.push(lane)
  return lane
}
async function plainLane(id: string, start: string): Promise<Made> {
  const path = world.worktree(id)
  await baseline.writeWorktreeTarget(path, TARGET)
  begun(path, id, start)
  const lane: Made = { id, path, lane: await world.lane(id, { cwd: path, crewmate: true }), leases: [], run: null }
  made.push(lane)
  return lane
}
async function fold(lane: Made, ended = true): Promise<Verdict | null> {
  if (foldDoor === null) return null
  const verdict = (await foldDoor.foldFinishedLane({ agentId: lane.id, worktreePath: lane.path, completed: true, mergeBack: true, name: lane.id, ...(lane.leases.length > 0 ? { leases: lane.leases } : {}) })) as Verdict | null
  if (ended) lane.run?.abort()
  console.log(`    fold ${lane.id}: ${said(verdict).slice(0, 160)}`)
  return verdict
}
const said = (verdict: Verdict | null): string => (verdict === null ? 'no verdict' : `${verdict.status}${verdict.reason ? ` ${verdict.reason}` : ''}${verdict.stage ? ` (${verdict.stage})` : ''}${verdict.paths ? ` [${verdict.paths.join(', ')}]` : ''}${verdict.next ? ` — next: ${verdict.next.slice(0, 200)}` : ''}`)
async function carry(lane: Made, what: string, command: string, expected: Array<[string, string]>, byHand: string[]): Promise<void> {
  const before = head(lane.path)
  const result = await lane.lane.call('Bash', { command })
  const identical = expected.every(([rel, text]) => read(lane.path, rel) === text)
  check(`${lane.id}: ${what} runs in its own worktree, and each path it brings ends byte-identical to the incoming commit's version`, !result.isError && identical && head(lane.path) !== before, `it read: ${JSON.stringify(result.text.slice(0, 300))}; ${expected.map(([rel, text]) => `${rel} ${read(lane.path, rel) === text ? 'is the incoming version' : 'is not'}`).join(', ')}; the command: ${command}`)
  if (!identical) {
    gitOk(lane.path, 'cherry-pick', '--abort')
    gitOk(lane.path, 'merge', '--abort')
    git(lane.path, ...byHand)
  }
}

try {
  check('src/crew/fold/door.ts exports foldFinishedLane', foldDoor !== null && typeof foldDoor.foldFinishedLane === 'function', 'the door or the function is absent')
  for (const [holder, path] of [['proofs-lane', 'proofs/'], ['third-lane', 'c/']] as const) {
    const took = (await leaseDoor.takeProjectLeases(world.root, [path], leaseDoor.projectLeaseHolder(holder))) as { ok: boolean }
    check(`${holder} leases ${path}`, took.ok, JSON.stringify(took).slice(0, 200))
  }
  const ownerOne = await strictLane('owner-one', ['a/ledger.ts', 'a/notes.md'])
  const ownerFlags = await strictLane('owner-flags', ['a/flags.ts'])
  put(ownerOne.path, 'a/ledger.ts', V1)
  const A1 = commit(ownerOne.path, 'owner: the rate is 2', 'a/ledger.ts')
  put(ownerOne.path, 'a/notes.md', NOTES_OWNER)
  const AN = commit(ownerOne.path, 'owner: a note at the bottom', 'a/notes.md')
  put(ownerFlags.path, 'a/flags.ts', F3)
  const A3 = commit(ownerFlags.path, 'owner: the beta flag', 'a/flags.ts')

  console.log('\n── carrying another lane\'s commit is not writing its files ──')
  const carrier = await strictLane('carrier', ['b/'], 'b/start.md')
  const olderCopy = await strictLane('older-copy', ['d/'], 'd/start.md')
  const revertedCopy = await strictLane('reverted-copy', ['e/'], 'e/start.md')
  const merger = await strictLane('merger', ['m/'], 'm/start.md')
  await carry(carrier, 'git cherry-pick of the owner\'s commit', `git cherry-pick ${A1}`, [['a/ledger.ts', V1]], ['cherry-pick', A1])
  await carry(olderCopy, 'git cherry-pick of the same commit', `git cherry-pick ${A1}`, [['a/ledger.ts', V1]], ['cherry-pick', A1])
  await carry(revertedCopy, 'git cherry-pick of another owner\'s commit', `git cherry-pick ${A3}`, [['a/flags.ts', F3]], ['cherry-pick', A3])
  await carry(merger, 'git merge of the owner\'s branch', 'git merge --no-edit lane-owner-flags', [['a/flags.ts', F3]], ['merge', '--no-edit', 'lane-owner-flags'])
  const blender = await strictLane('blender', ['blend/'], 'blend/start.md')
  put(blender.path, 'a/notes.md', NOTES_BLENDER)
  const blenderHead = commit(blender.path, 'blender: its own line at the top, made before the owner leased the file', 'a/notes.md')
  const blend = await blender.lane.call('Bash', { command: `git cherry-pick ${AN}` })
  check('a carry that would blend the helper\'s own change into a path the owner leases is refused, naming the owner, and changes nothing', blend.isError && blend.text.includes('owner-one') && read(blender.path, 'a/notes.md') === NOTES_BLENDER && head(blender.path) === blenderHead, `it read: ${JSON.stringify(blend.text.slice(0, 300))}; a/notes.md ${read(blender.path, 'a/notes.md') === NOTES_BLENDER ? 'is unchanged' : 'changed'}`)
  if (head(blender.path) !== blenderHead || read(blender.path, 'a/notes.md') !== NOTES_BLENDER) {
    gitOk(blender.path, 'cherry-pick', '--abort')
    git(blender.path, 'reset', '--quiet', '--hard', blenderHead)
  }
  const bystander = await world.lane('bystander')
  const sharedBefore = head(world.root)
  const shared = await bystander.call('Bash', { command: `git cherry-pick ${A1}` })
  check('in the checkout the lanes share, the same cherry-pick is still refused, naming the owner', shared.isError && shared.text.includes('owner-one') && head(world.root) === sharedBefore && read(world.root, 'a/ledger.ts') === V0, `it read: ${JSON.stringify(shared.text.slice(0, 300))}; the shared checkout's HEAD ${head(world.root) === sharedBefore ? 'did not move' : 'moved'}`)
  if (head(world.root) !== sharedBefore) git(world.root, 'reset', '--quiet', '--hard', sharedBefore)

  const plainOlder = await plainLane('plain-older', 'f/start.md')
  git(plainOlder.path, 'cherry-pick', A1)
  put(plainOlder.path, 'f/work.md', 'the plain lane\'s own work\n')
  commit(plainOlder.path, 'plain-older: its own work', 'f/work.md')
  const plainRevert = await plainLane('plain-revert', 'g/start.md')
  git(plainRevert.path, 'cherry-pick', A3)
  put(plainRevert.path, 'g/work.md', 'the plain lane\'s own work\n')
  commit(plainRevert.path, 'plain-revert: its own work', 'g/work.md')

  console.log('\n── running another lane\'s proof is reading it ──')
  const proofsLane = await world.lane('proofs-lane')
  const RUNS: Array<[string, string]> = [
    ['a proof file under the proofs lane\'s lease, run by node, which imports a third lane\'s file', 'node proofs/prove-ledger.mjs'],
    ['the suite runner under that lease, by name', 'sh proofs/run-all.sh'],
    ['a test file under that lease, handed to a test runner', 'node --test proofs/ledger.test.mjs'],
  ]
  if (Bun.which('node') === null) {
    console.log('  [SKIP] running another lane\'s proof: node is not on PATH on this machine')
  } else {
    for (const [what, command] of RUNS) {
      const own = await proofsLane.call('Bash', { command })
      check(`${what}: runs for its own lease holder`, !own.isError && own.text.includes('PROOF-RAN'), `it read: ${JSON.stringify(own.text.slice(0, 300))}; the command: ${command}`)
      const result = await carrier.lane.call('Bash', { command })
      check(`${what}: runs for a strict lane that does not hold it`, !result.isError && result.text.includes('PROOF-RAN'), `it read: ${JSON.stringify(result.text.slice(0, 300))}; the command: ${command}`)
    }
  }
  const STAYS: Array<[string, string, string]> = [
    ['text typed into the command that writes a leased path', `node -e "require('node:fs').writeFileSync('proofs/prove-ledger.mjs', 'x')"`, 'proofs/prove-ledger.mjs'],
    ['a leased path handed as data to a program nothing is known about', 'node b/tool.mjs proofs/data.json', 'proofs/data.json'],
    ['a shell script whose own text shows a write to a third lane\'s file', 'sh proofs/writes.sh', 'c/lib.mjs'],
  ]
  for (const [what, command, target] of STAYS) {
    const before = read(carrier.path, target)
    const result = await carrier.lane.call('Bash', { command })
    check(`${what}: still refused, naming a holder, with the file untouched`, result.isError && (result.text.includes('proofs-lane') || result.text.includes('third-lane')) && read(carrier.path, target) === before, `it read: ${JSON.stringify(result.text.slice(0, 300))}; ${target} ${read(carrier.path, target) === before ? 'is unchanged' : 'changed'}; the command: ${command}`)
    if (read(carrier.path, target) !== before) gitOk(carrier.path, 'checkout', '--', target)
  }

  console.log('\n── a lane that carries unlanded work waits for the lane it came from ──')
  const wrote = await carrier.lane.call('Write', { file_path: join(carrier.path, 'b/report.md'), content: REPORT })
  const committed = await carrier.lane.call('Bash', { command: 'git add b/report.md && git commit -q -m "carrier: its own report"' })
  check('the carrier writes and commits its own work under its lease', !wrote.isError && !committed.isError && git(carrier.path, 'status', '--porcelain', '--', 'b/').trim() === '' && read(carrier.path, 'b/report.md') === REPORT, `Write: ${wrote.text.slice(0, 160)}; commit: ${committed.text.slice(0, 160)}`)
  if (git(carrier.path, 'status', '--porcelain', '--', 'b/').trim() !== '' || read(carrier.path, 'b/report.md') !== REPORT) {
    put(carrier.path, 'b/report.md', REPORT)
    commit(carrier.path, 'carrier: its own report', 'b/report.md')
  }
  const before = targetHead()
  const waits = await fold(carrier, false)
  check('its fold answers merge_blocked, naming the path it carries and the lane whose unlanded work that is', waits?.status === 'merge_blocked' && (waits.paths ?? []).includes('a/ledger.ts') && JSON.stringify(waits).includes('owner-one') && typeof waits.next === 'string' && waits.next !== '', said(waits))
  check('nothing landed, the target checkout is clean, and the carrier\'s worktree keeps its work', targetHead() === before && mainStatus() === '' && read(carrier.path, 'b/report.md') === REPORT && read(carrier.path, 'a/ledger.ts') === V1, `target ${before.slice(0, 8)} -> ${targetHead().slice(0, 8)}; status ${JSON.stringify(mainStatus())}`)
  const landedOwner = await fold(ownerOne)
  check('the owner lands its own change', landedOwner?.status === 'landed' && onTarget('a/ledger.ts') === V1 && onTarget('a/notes.md') === NOTES_OWNER, said(landedOwner))
  let again: Verdict | null = null
  for (let waited = 0; again === null && waited < 3000; waited += 100) {
    const rows = foldDoor === null ? [] : ((await foldDoor.foldQueueRows(world.root)) as Array<{ laneId: string; state: string; verdict: Verdict | null }>)
    again = rows.find(row => row.laneId === 'carrier' && row.state === 'settled' && row.verdict?.status === 'landed')?.verdict ?? null
    if (again === null) await new Promise(resolve => setTimeout(resolve, 100))
  }
  const byItself = again !== null
  if (again === null) again = await fold(carrier)
  else carrier.run?.abort()
  check(`once the owner has landed, the carrier lands (${byItself ? 'asked again by the queue' : 'on one more fold call'}), with its own file and the owner's version of the carried one`, again?.status === 'landed' && onTarget('b/report.md') === REPORT && onTarget('a/ledger.ts') === V1 && mainStatus() === '', `${said(again)}; b/report.md on the target: ${JSON.stringify(onTarget('b/report.md'))}`)

  console.log('\n── an older copy at the fold, after its owner landed a newer version ──')
  const ownerTwo = await strictLane('owner-two', ['a/ledger.ts'])
  put(ownerTwo.path, 'a/ledger.ts', V2)
  commit(ownerTwo.path, 'owner: the rate is 3', 'a/ledger.ts')
  const newer = await fold(ownerTwo)
  check('the owner lands a newer version of the file the other lanes carry', newer?.status === 'landed' && onTarget('a/ledger.ts') === V2, said(newer))
  put(olderCopy.path, 'd/work.md', 'the strict lane\'s own work\n')
  commit(olderCopy.path, 'older-copy: its own work', 'd/work.md')
  const strictOlder = await fold(olderCopy)
  check('a strict lane that carries the older copy lands its own work, and the owner\'s newer version stands on the target', strictOlder?.status === 'landed' && onTarget('d/work.md') !== null && onTarget('a/ledger.ts') === V2, `${said(strictOlder)}; a/ledger.ts on the target: ${JSON.stringify(onTarget('a/ledger.ts'))}`)
  const plainVerdict = await fold(plainOlder)
  check('a plain lane with no lease that carries the same older copy lands the same way', plainVerdict?.status === 'landed' && onTarget('f/work.md') !== null && onTarget('a/ledger.ts') === V2, `${said(plainVerdict)}; a/ledger.ts on the target: ${JSON.stringify(onTarget('a/ledger.ts'))}`)

  console.log('\n── a version the owner landed and then reverted ──')
  const flagged = await fold(ownerFlags)
  check('the owner lands the flag', flagged?.status === 'landed' && onTarget('a/flags.ts') === F3, said(flagged))
  const ownerRevert = await strictLane('owner-revert', ['a/flags.ts'])
  put(ownerRevert.path, 'a/flags.ts', F0)
  commit(ownerRevert.path, 'owner: take the beta flag back out', 'a/flags.ts')
  const reverted = await fold(ownerRevert)
  check('and then lands its revert', reverted?.status === 'landed' && onTarget('a/flags.ts') === F0, said(reverted))
  put(revertedCopy.path, 'e/work.md', 'the strict lane\'s own work\n')
  commit(revertedCopy.path, 'reverted-copy: its own work', 'e/work.md')
  const strictRevert = await fold(revertedCopy)
  check('a strict lane that carries the reverted version lands its own work, and the flag stays out', strictRevert?.status === 'landed' && onTarget('e/work.md') !== null && onTarget('a/flags.ts') === F0, `${said(strictRevert)}; a/flags.ts on the target: ${JSON.stringify(onTarget('a/flags.ts'))}`)
  const plainRevertVerdict = await fold(plainRevert)
  check('a plain lane that carries it lands too, and its merge does not bring the reverted line back', plainRevertVerdict?.status === 'landed' && onTarget('g/work.md') !== null && onTarget('a/flags.ts') === F0, `${said(plainRevertVerdict)}; a/flags.ts on the target: ${JSON.stringify(onTarget('a/flags.ts'))}`)
  check('at the end the target holds the owner\'s last word on every file the lanes carried, and its checkout matches it', onTarget('a/ledger.ts') === V2 && onTarget('a/flags.ts') === F0 && onTarget('a/notes.md') === NOTES_OWNER && mainStatus() === '', `ledger ${JSON.stringify(onTarget('a/ledger.ts'))}; flags ${JSON.stringify(onTarget('a/flags.ts'))}; status ${JSON.stringify(mainStatus())}`)
} catch (error) {
  check('the journey ran to its end', false, error instanceof Error ? `${error.message}\n${error.stack?.split('\n').slice(1, 4).join(' ')}` : String(error))
} finally {
  for (const lane of made) lane.run?.abort()
  await world.close()
  removeScratch(world.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
