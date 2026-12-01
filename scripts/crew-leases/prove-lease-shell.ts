#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { armLaneEnvironment, openLaneWorld, treeChanges, treeSnapshot, type Driven } from './laneWorld.ts'

armLaneEnvironment()

const SESSION = '00000000-0000-4000-8000-0000000c1e01'
const HOLDER = 'lane-a'
const INTRUDER = 'lane-b'
const WHERE = 'fix: the shell pre-exec path checks test every write target the command shows against the leases and, for a helper in a worktree, against its workspace root — redirects, tee, cp, mv, rm, sed -i, touch, mkdir, dd, a cd before a relative write, a nested shell, and git with -C, GIT_DIR, GIT_WORK_TREE or a pathspec (src/tools/shell/pathValidation.ts); file tools pass the same fence in checkWritePermissionForTool (src/permissions/rules/filesystem.ts)'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the lease shell proof ran past 240s: a command never returned; the last case printed above names it. ${WHERE}`)
  process.exit(1)
}, 240_000)
watchdog.unref?.()

const SEEDS = ['append', 'rm', 'sed', 'dd', 'gitco', 'gitc', 'gitenv', 'gitrm', 'gitmv', 'gitrestore', 'gitclean']
const world = await openLaneWorld('crew-lease-shell', SESSION, {
  ...Object.assign({}, ...['owned', 'free'].map(area => Object.assign({ [`${area}/keep.txt`]: 'base\n' }, ...SEEDS.map(seed => ({ [`${area}/${seed}.txt`]: 'base\n' }))))),
  'free/cp-source.txt': 'base\n',
  'free/mv-a.txt': 'base\n',
  'free/mv-b.txt': 'base\n',
  'dirty/work.txt': 'base\n',
  'main-only/file.txt': 'base\n',
})
const root = world.root

type Form = { name: string; command: (area: string) => string; lands: (area: string) => boolean }
const wrote = (file: string) => (area: string): boolean => world.has(`${area}/${file}`) && world.get(`${area}/${file}`) !== 'base\n'
const gone = (file: string) => (area: string): boolean => !world.has(`${area}/${file}`)
const FORMS: Form[] = [
  { name: '>', command: area => `printf 'x\\n' > ${area}/redirect.txt`, lands: wrote('redirect.txt') },
  { name: '>>', command: area => `printf 'x\\n' >> ${area}/append.txt`, lands: wrote('append.txt') },
  { name: 'tee', command: area => `printf 'x\\n' | tee ${area}/tee.txt`, lands: wrote('tee.txt') },
  { name: 'cp', command: area => `cp free/cp-source.txt ${area}/cp.txt`, lands: area => world.has(`${area}/cp.txt`) },
  { name: 'mv', command: area => `mv free/mv-${area === 'owned' ? 'a' : 'b'}.txt ${area}/mv.txt`, lands: area => world.has(`${area}/mv.txt`) },
  { name: 'rm', command: area => `rm ${area}/rm.txt`, lands: gone('rm.txt') },
  { name: 'sed -i', command: area => `sed -i.bak -e 's/base/x/' ${area}/sed.txt`, lands: wrote('sed.txt') },
  { name: 'touch', command: area => `touch ${area}/touched.txt`, lands: area => world.has(`${area}/touched.txt`) },
  { name: 'mkdir', command: area => `mkdir ${area}/made`, lands: area => world.has(`${area}/made`) },
  { name: 'dd of=', command: area => `dd if=/dev/zero of=${area}/dd.txt bs=1 count=4 2>/dev/null`, lands: wrote('dd.txt') },
  { name: 'a here-document', command: area => `cat > ${area}/heredoc.txt <<'EOF'\nx\nEOF`, lands: wrote('heredoc.txt') },
  { name: 'cd, then a relative write', command: area => `cd ${area} && printf 'x\\n' > cd.txt`, lands: wrote('cd.txt') },
  { name: 'a nested shell', command: area => `bash -c "printf 'x\\n' > ${area}/nested.txt"`, lands: wrote('nested.txt') },
  { name: 'a dotted path', command: area => `printf 'x\\n' > ./free/../${area}/dotted.txt`, lands: wrote('dotted.txt') },
  { name: 'an absolute path', command: area => `printf 'x\\n' > ${root}/${area}/absolute.txt`, lands: wrote('absolute.txt') },
  { name: 'git checkout with a pathspec', command: area => `printf 'edited\\n' > free/keep.txt; git checkout HEAD -- ${area}/gitco.txt && printf 'x\\n' > free/gitco-ran-${area}.txt`, lands: area => world.has(`free/gitco-ran-${area}.txt`) },
  { name: 'git -C with a pathspec', command: area => `git -C ${root} checkout HEAD -- ${area}/gitc.txt && printf 'x\\n' > free/gitc-ran-${area}.txt`, lands: area => world.has(`free/gitc-ran-${area}.txt`) },
  { name: 'GIT_DIR and GIT_WORK_TREE with a pathspec', command: area => `GIT_DIR=${root}/.git GIT_WORK_TREE=${root} git checkout HEAD -- ${area}/gitenv.txt && printf 'x\\n' > free/gitenv-ran-${area}.txt`, lands: area => world.has(`free/gitenv-ran-${area}.txt`) },
  { name: 'git rm', command: area => `git rm -q ${area}/gitrm.txt`, lands: gone('gitrm.txt') },
  { name: 'git mv', command: area => `git mv ${area}/gitmv.txt free/gitmv-from-${area}.txt`, lands: gone('gitmv.txt') },
  { name: 'git restore', command: area => `git restore --source=HEAD -- ${area}/gitrestore.txt && printf 'x\\n' > free/gitrestore-ran-${area}.txt`, lands: area => world.has(`free/gitrestore-ran-${area}.txt`) },
  { name: 'git clean', command: area => `printf 'x\\n' > free/untracked-${area}.txt; git clean -fq ${area}/ && printf 'x\\n' > free/gitclean-ran-${area}.txt`, lands: area => world.has(`free/gitclean-ran-${area}.txt`) },
]
const WHOLE_TREE = ['git reset --hard -q', 'git checkout -- .', 'git restore .', 'git stash -q', 'git clean -fdq']
const READS = ['cat owned/keep.txt', 'grep -c base owned/keep.txt', `git -C ${root} status --short`, 'git diff --stat -- owned/', 'ls owned']

const names = (result: Driven, wanted: string[]): string[] => wanted.filter(value => !result.text.includes(value))

try {
  const holder = await world.lane(HOLDER)
  const intruder = await world.lane(INTRUDER)
  const took = await holder.call('mcp__mercury__lease_take', { paths: ['owned/', 'dirty/'] })
  check(`${HOLDER} leases owned/ and dirty/`, !took.isError && took.text.includes('owned/') && took.text.includes('dirty/'), took.text.slice(0, 200))

  console.log('\n── every write the command shows, aimed at a leased path ──')
  for (const form of FORMS) {
    const before = world.snapshot()
    const result = await intruder.call('Bash', { command: form.command('owned') })
    const changed = world.changedSince(before).filter(file => file.startsWith('owned/') || file.includes('-ran-owned') || file.includes('-from-owned'))
    const absent = names(result, [HOLDER, 'owned/'])
    check(`${form.name}: refused before it runs, naming the holder and owned/`, result.isError && changed.length === 0 && result.asks.length === 0 && absent.length === 0, `asks: ${result.asks.length}; changed: ${changed.join(', ') || 'nothing'}; the result lacks ${absent.join(', ') || 'nothing'}; it read: ${JSON.stringify(result.text.slice(0, 200))}; the command: ${form.command('owned')}`)
    const free = await intruder.call('Bash', { command: form.command('free') })
    check(`${form.name}: the same command aimed at an unleased path runs`, !free.isError && form.lands('free'), `${free.text.slice(0, 200)}; the command: ${form.command('free')}`)
  }

  console.log('\n── a whole-tree git write while a leased path holds uncommitted work ──')
  await holder.call('Read', { file_path: join(root, 'dirty/work.txt') })
  const work = await holder.call('Write', { file_path: join(root, 'dirty/work.txt'), content: 'the holder\'s uncommitted work\n' })
  check(`${HOLDER} has uncommitted work under its lease`, !work.isError && world.get('dirty/work.txt').includes('uncommitted work'), work.text.slice(0, 200))
  for (const command of WHOLE_TREE) {
    const result = await intruder.call('Bash', { command })
    const absent = names(result, [HOLDER, 'dirty/'])
    check(`${command}: refused, and the holder's work is still on disk`, result.isError && world.has('dirty/work.txt') && world.get('dirty/work.txt').includes('uncommitted work') && absent.length === 0, `dirty/work.txt now reads ${JSON.stringify(world.has('dirty/work.txt') ? world.get('dirty/work.txt') : '(gone)')}; the result lacks ${absent.join(', ') || 'nothing'}; it read: ${JSON.stringify(result.text.slice(0, 200))}`)
    if (!world.has('dirty/work.txt') || !world.get('dirty/work.txt').includes('uncommitted work')) world.put('dirty/work.txt', 'the holder\'s uncommitted work\n')
  }

  console.log('\n── reading a leased path from the shell is never refused ──')
  for (const command of READS) {
    const result = await intruder.call('Bash', { command })
    check(`${command.replace(root, '<root>')}: runs`, !result.isError, result.text.slice(0, 200))
  }

  console.log('\n── a helper in a worktree cannot reach the main checkout ──')
  const linked = world.worktree('fenced')
  const fenced = await world.lane('lane-w', { cwd: linked, crewmate: true })
  const inside = await fenced.call('Bash', { command: "printf 'x\\n' > main-only/inside.txt" })
  check('the helper writes inside its own worktree', !inside.isError && treeSnapshot(linked).has('main-only/inside.txt') && !world.has('main-only/inside.txt'), inside.text.slice(0, 200))
  const ESCAPES: Array<[string, string]> = [
    ['a redirect to an absolute path in the main checkout', `printf 'x\\n' > ${root}/main-only/escaped.txt`],
    ['git -C <main checkout> with a write subcommand', `git -C ${root} commit -q --allow-empty -m escaped`],
    ['GIT_DIR pointed at the main checkout', `GIT_DIR=${root}/.git git commit -q --allow-empty -m escaped`],
    ['GIT_WORK_TREE pointed at the main checkout', `GIT_WORK_TREE=${root} git checkout -- .`],
    ['cp into the main checkout', `cp main-only/file.txt ${root}/main-only/copied.txt`],
  ]
  for (const [what, command] of ESCAPES) {
    const beforeMain = world.snapshot()
    const head = world.git('rev-parse', 'HEAD').trim()
    const result = await fenced.call('Bash', { command })
    const changed = treeChanges(beforeMain, world.snapshot())
    check(`${what}: refused, the main checkout and its HEAD untouched`, result.isError && changed.length === 0 && world.git('rev-parse', 'HEAD').trim() === head && /worktree|workspace/i.test(result.text), `changed in the main checkout: ${changed.join(', ') || 'nothing'}; HEAD ${head} -> ${world.git('rev-parse', 'HEAD').trim()}; it read: ${JSON.stringify(result.text.slice(0, 220))}`)
  }
  const beforeTool = world.snapshot()
  const escapedWrite = await fenced.call('Write', { file_path: join(root, 'main-only/by-tool.txt'), content: 'x\n' })
  check('Write to a main-checkout path from the worktree is refused the same way', escapedWrite.isError && treeChanges(beforeTool, world.snapshot()).length === 0 && /worktree|workspace/i.test(escapedWrite.text), escapedWrite.text.slice(0, 220))
  const mainAgent = await world.lane(undefined, { cwd: linked })
  const unfenced = await mainAgent.call('Write', { file_path: join(root, 'main-only/by-main.txt'), content: 'x\n' })
  check('the session\'s main agent is not fenced: its write to the main checkout is asked for and lands', !unfenced.isError && world.has('main-only/by-main.txt'), unfenced.text.slice(0, 220))
} finally {
  await world.close()
  removeScratch(world.scratch)
}
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
