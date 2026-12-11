#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { quote, runDoor, say, sceneRoot } from '../hooks/lib/runDoor.ts'
import { accountLinks, cloneRoadExpected, LINK_PRIVILEGE } from '../lib/cloneRoad.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'

let failures = 0
const check = (label: string, cond: boolean, detail = '', hint = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ' — ' + detail : ''}${!cond && hint ? ' | ' + hint : ''}`)
  if (!cond) failures++
}
const skip = (label: string): void => noteProofSkip('crewmate-start-waits-for-copy', label)
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)

type Seen = { event: string; crewmate: string | null; dirs: Record<string, { path: string; seen: string }> }
type Aftermath = { laneGone: boolean; sourcePackages: number; listed: string; held?: { kept: boolean; linkKept: boolean; ownFiles: boolean; listed: string; sourcePackages: number } }
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@invalid', GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@invalid' }
const LOOKER = 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const fs=require("fs");const p=JSON.parse(s);const out={event:p.event,crewmate:p.crewmate_id||null,dirs:{}};for(const k of ["cwd","directory","worktree_path"]){const d=p[k];if(typeof d!=="string")continue;let seen="absent";try{seen=fs.lstatSync(d+"/node_modules").isSymbolicLink()?"link":fs.existsSync(d+"/node_modules/pkg-299/f99.js")?"whole":"partial"}catch{}out.dirs[k]={path:d,seen}}fs.appendFileSync(process.argv[1],JSON.stringify(out)+"\\n")})'

const scene = async (name: string, events: readonly string[], answering: boolean, after?: (made: { root: string; repo: string; lane: string | null; git: (...args: string[]) => string }) => Promise<Aftermath>): Promise<{ rows: Seen[]; lane: string | null; code: number | null; reached: boolean; stderr: string; clones: boolean; links: boolean; root: string; sourcePackages: number; after: Aftermath | null }> => {
  const paths = sceneRoot(`crewmate-hooks-${name}-`)
  const root = realpathSync(paths.root)
  const repo = join(root, 'workspace')
  const seenAt = join(root, 'seen.jsonl')
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: gitEnv, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const look = `node -e ${quote(LOOKER)} ${quote(seenAt)}`
  try {
    const clones = cloneRoadExpected(root)
    const links = process.platform === 'win32' || accountLinks(root)
    const result = await runDoor(
      { home: join(root, 'home'), cwd: repo },
      {
        args: ['--mode', 'sovereign'],
        timeoutMs: 180_000,
        turns: [
          { kind: 'tool_use', name: 'Crewmate', id: 'isolated-helper', input: { description: 'isolated helper', prompt: 'say done', isolation: 'worktree' } },
          { kind: 'text', text: 'helper done' },
          { kind: 'text', text: 'parent done' },
          { kind: 'text', text: 'all done' },
        ],
        hooks: Object.fromEntries(events.map(event => [event, [{ name: `look at ${event}`, run: answering && event === 'crewmate.start' ? `${look}; ${say({ context: 'the copy was looked at' })}` : look }]])),
        beforeRun: () => {
          git('init', '-q', '-b', 'main')
          writeFileSync(join(repo, '.gitignore'), 'node_modules/\n.mercury/\n')
          writeFileSync(join(repo, 'package.json'), '{"name":"hooks-in-a-copy"}\n')
          mkdirSync(join(repo, 'src'))
          writeFileSync(join(repo, 'src', 'index.js'), 'module.exports = 1\n')
          git('add', '.gitignore', 'package.json', 'src/index.js')
          git('commit', '-q', '-m', 'first')
          for (let pkg = 0; pkg < 300; pkg++) {
            mkdirSync(join(repo, 'node_modules', `pkg-${pkg}`), { recursive: true })
            for (let index = 0; index < 100; index++) writeFileSync(join(repo, 'node_modules', `pkg-${pkg}`, `f${index}.js`), `module.exports = ${pkg * 100 + index}\n`)
          }
        },
      },
    )
    const rows = existsSync(seenAt) ? readFileSync(seenAt, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Seen) : []
    const lanes = existsSync(join(repo, '.mercury', 'worktrees')) ? readdirSync(join(repo, '.mercury', 'worktrees')).filter(entry => entry.startsWith('agent-')) : []
    const lane = lanes.length === 1 ? join(repo, '.mercury', 'worktrees', lanes[0] as string) : null
    const ended = lane !== null && lstatSync(join(lane, 'node_modules')).isDirectory()
    const sourcePackages = readdirSync(join(repo, 'node_modules')).length
    const aftermath = after === undefined ? null : await after({ root, repo, lane, git })
    return { rows, lane: ended || !clones ? lane : null, code: result.code, reached: result.wire.some(request => JSON.stringify(request.body).includes('the copy was looked at')), stderr: result.stderr.slice(-300), clones, links, root, sourcePackages, after: aftermath }
  } finally {
    try {
      execFileSync('chmod', ['-R', 'u+rwx', root])
    } catch {
    }
    rmSync(root, { recursive: true, force: true })
  }
}
const inCopy = (rows: readonly Seen[], lane: string | null): Array<{ event: string; field: string; seen: string }> =>
  rows.flatMap(row => Object.entries(row.dirs).filter(([, dir]) => lane !== null && dir.path === lane).map(([field, dir]) => ({ event: row.event, field, seen: dir.seen })))
const wanted = (made: { clones: boolean; links: boolean }): string => (made.clones || !made.links ? 'whole' : 'link')

section('§1 a crewmate.start hook looks at the directory its crewmate works in')
const started = await scene('start', ['crewmate.start'], true)
const startLooks = inCopy(started.rows, started.lane)
console.log(`  the hook saw: ${startLooks.map(look => `${look.event} ${look.field} ${look.seen}`).join(', ') || 'nothing in the copy'}`)
check('the run ends well and the hook\'s words reach the crewmate', started.code === 0 && started.reached, started.stderr, 'to fix: the crewmate.start firing in src/tools/crewmate/run/prepare.ts must complete and hand the hook\'s context to the crewmate; read the stderr tail above')
check('the hook was given the crewmate\'s worktree', startLooks.some(look => look.event === 'crewmate.start' && look.field === 'directory'), JSON.stringify(started.rows).slice(0, 300), 'to fix: the crewmate.start payload in src/tools/crewmate/run/prepare.ts must carry directory set to the crewmate\'s worktree')
if (!started.clones) skip(started.links ? 'this volume or platform does not clone: the dependency folder is the link, in place before the hook as before' : `this platform does not clone, and ${LINK_PRIVILEGE}: the dependency folder is the copy this account gets in place of the link, whole before the hook`)
check('the hook found the dependency folder in place: it runs once the copy is ready, as it did when the launch waited', startLooks.length > 0 && startLooks.every(look => look.seen === wanted(started)), JSON.stringify(startLooks), 'to fix: runAgent (src/tools/crewmate/run/prepare.ts) must await worktreeHoldOf (src/tools/crewmate/run/worktreeReadiness.ts) before firing crewmate.start, so the hook sees the finished dependency folder')
check('the copy holds the folder at the end', started.lane !== null, '', 'to fix: the worktree readiness path (src/tools/crewmate/run/worktreeReadiness.ts) must leave one agent-* worktree under .mercury/worktrees with node_modules in place')
check('the main checkout\'s dependency folder is whole after the run: 300 packages', started.sourcePackages === 300, `${started.sourcePackages} packages`, 'to fix: placing the dependency folder in a worktree (linkCheckoutDirectories in src/platform/git/worktree/worktree.ts) must never write into the source')

section('§2 the hooks of a crewmate that calls no tool: its answer, its turn\'s end, its own end')
const ended = await scene('end', ['turn.answer', 'turn.end', 'crewmate.end'], false)
const endLooks = inCopy(ended.rows, ended.lane)
console.log(`  the hooks saw: ${endLooks.map(look => `${look.event} ${look.field} ${look.seen}`).join(', ') || 'nothing in the copy'}`)
check('the run ends well', ended.code === 0 && ended.lane !== null, ended.stderr, 'to fix: the run must end with code 0 and one agent-* worktree under .mercury/worktrees; read the stderr tail above')
check('a turn.answer hook of the crewmate ran in its copy', endLooks.some(look => look.event === 'turn.answer'), JSON.stringify(ended.rows.map(row => [row.event, row.crewmate, Object.keys(row.dirs)])).slice(0, 300), 'to fix: a turn.answer hook of an isolated crewmate must receive its copy as cwd, directory or worktree_path in its payload (the crewmate.end payload is built in src/tools/crewmate/run/crewmateEnd.ts)')
check('a crewmate.end hook was handed the copy', endLooks.some(look => look.event === 'crewmate.end' && look.field === 'worktree_path'), JSON.stringify(ended.rows.map(row => [row.event, row.crewmate, Object.keys(row.dirs)])).slice(0, 300), 'to fix: the crewmate.end payload in src/tools/crewmate/run/crewmateEnd.ts must carry worktree_path for an isolated crewmate')
check('every hook that looked into the copy found the dependency folder in place', endLooks.length > 0 && endLooks.every(look => look.seen === wanted(ended)), JSON.stringify(endLooks), 'to fix: hooks of the events in hookMayMeetCopy (src/tools/crewmate/run/worktreeReadiness.ts) must wait for the copy via worktreeHoldOf before they run')
check('the main checkout\'s dependency folder is whole after the run: 300 packages', ended.sourcePackages === 300, `${ended.sourcePackages} packages`, 'to fix: placing the dependency folder in a worktree (linkCheckoutDirectories in src/platform/git/worktree/worktree.ts) must never write into the source')

section('§3 the janitor removes an aged crewmate worktree, folder and all, and leaves the main checkout\'s dependency folder whole')
const swept = await scene('janitor', ['crewmate.start'], false, async ({ root, repo, lane, git }) => {
  if (lane === null) return { laneGone: false, sourcePackages: readdirSync(join(repo, 'node_modules')).length, listed: '' }
  const aged = new Date(Date.now() - 10 * 86_400_000)
  utimesSync(lane, aged, aged)
  rmSync(join(root, 'home', '.last-cleanup'), { force: true })
  await runDoor({ home: join(root, 'home'), cwd: repo }, { args: ['--mode', 'sovereign'], timeoutMs: 120_000, hooks: {}, turns: [{ kind: 'paced', deltas: ['the janitor had its time'], gapMs: 0, startDelayMs: 20_000 }] })
  return { laneGone: !existsSync(lane), sourcePackages: readdirSync(join(repo, 'node_modules')).length, listed: git('worktree', 'list') }
})
check('the aged worktree is gone, folder and all', swept.after?.laneGone === true, JSON.stringify(swept.after), 'to fix: cleanupStaleCrewmateWorktrees (src/platform/git/worktree/worktree.ts) must unlink the links it placed, let git remove the worktree, and remove what git left')
check('git no longer lists it', swept.after !== null && swept.after.listed !== '' && !swept.after.listed.includes('agent-'), swept.after?.listed ?? '', 'to fix: removeCrewmateWorktree must leave no registered agent-* worktree behind')
check('the main checkout\'s dependency folder is whole after the janitor: 300 packages', swept.after?.sourcePackages === 300, `${swept.after?.sourcePackages} packages`, 'to fix: no road that removes a worktree may walk into a folder it linked (releaseWorktreeLinks in src/platform/git/worktree/worktreeClone.ts)')

section('§4 a junction the janitor cannot unlink stops the removal: the worktree stays, link and all, until the link can go')
if (process.platform !== 'win32') skip('the junction gate is Windows\': on macOS and Linux the dependency folder is a symlink, which every removal there takes as a link')
else {
  const deny = (path: string, right: 'DE' | 'DC', add: boolean): void => {
    execFileSync('icacls', [path, ...(add ? ['/deny', `*S-1-1-0:(${right})`] : ['/remove:d', '*S-1-1-0']), ...(right === 'DE' ? ['/L'] : [])], { stdio: 'ignore' })
  }
  const stopped = await scene('held', ['crewmate.start'], false, async ({ root, repo, lane, git }) => {
    const packages = (): number => readdirSync(join(repo, 'node_modules')).length
    if (lane === null) return { laneGone: false, sourcePackages: packages(), listed: '' }
    const junction = join(lane, 'node_modules')
    const sweep = async (): Promise<void> => {
      const aged = new Date(Date.now() - 10 * 86_400_000)
      utimesSync(lane, aged, aged)
      rmSync(join(root, 'home', '.last-cleanup'), { force: true })
      await runDoor({ home: join(root, 'home'), cwd: repo }, { args: ['--mode', 'sovereign'], timeoutMs: 120_000, hooks: {}, turns: [{ kind: 'paced', deltas: ['the janitor had its time'], gapMs: 0, startDelayMs: 20_000 }] })
    }
    const linkThere = (): boolean => {
      try {
        return lstatSync(junction).isSymbolicLink()
      } catch {
        return false
      }
    }
    deny(junction, 'DE', true)
    deny(lane, 'DC', true)
    let held: NonNullable<Aftermath['held']>
    try {
      await sweep()
      held = { kept: existsSync(lane), linkKept: linkThere(), ownFiles: existsSync(join(lane, 'package.json')) && existsSync(join(lane, 'src', 'index.js')), listed: git('worktree', 'list'), sourcePackages: packages() }
    } finally {
      if (existsSync(lane)) deny(lane, 'DC', false)
      if (linkThere()) deny(junction, 'DE', false)
    }
    await sweep()
    return { laneGone: !existsSync(lane), sourcePackages: packages(), listed: git('worktree', 'list'), held }
  })
  const held = stopped.after?.held
  check('with its junction undeletable, the janitor keeps the aged worktree untouched: the folder, its own files, the link and its registration', held !== undefined && held.kept && held.ownFiles && held.linkKept && held.listed.includes('agent-'), JSON.stringify(stopped.after), 'to fix: releaseWorktreeLinks (src/platform/git/worktree/worktreeClone.ts) must throw when a recorded junction cannot be unlinked, and removeWorktreeTree must stop there, before git worktree remove')
  check('the main checkout\'s dependency folder is whole while the link is held: 300 packages', held?.sourcePackages === 300, `${held?.sourcePackages} packages`, 'to fix: a failed unlink must stop every road before it removes anything')
  check('once the link can go, the next janitor removes the worktree, folder and all', stopped.after?.laneGone === true && stopped.after.listed !== '' && !stopped.after.listed.includes('agent-'), JSON.stringify(stopped.after), 'to fix: the stopped removal must leave the worktree whole for the next janitor')
  check('and the main checkout\'s dependency folder is whole after it: 300 packages', stopped.after?.sourcePackages === 300, `${stopped.after?.sourcePackages} packages`)
}

console.log('\n' + '─'.repeat(76))
console.log(failures === 0 ? '  ALL PASS' : `  ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
