#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { existsSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { accountLinks, LINK_PRIVILEGE } from '../lib/cloneRoad.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { armLaneEnvironment, openLaneWorld, treeChanges, treeSnapshot, type Driven } from './laneWorld.ts'

armLaneEnvironment()

const SESSION = '00000000-0000-4000-8000-0000000c1e01'
const HOLDER = 'lane-a'
const INTRUDER = 'lane-b'
const WHERE = 'fix: Gate B refuses a shell command whose text shows a write to another holder\'s leased path, or names such a path anywhere while it cannot be shown to only read; it asks git what a branch move would change, expands a glob as the shell will, and for a helper in a worktree tests the same against its workspace root (src/tools/shell/leaseTargets.ts, at the top of the Bash and PowerShell permission functions and again immediately before exec). A command that only reads a leased path, or names one in its words while it writes elsewhere, runs. What no reading can see (a script in the repository, an encoded command, a path computed as the command runs) stays open until the lease wall, crew.leases.wall, at checkpoint 7: those forms are the OPEN lists of this file and their count may only fall. File tools pass the same fence in checkWritePermissionForTool (src/permissions/rules/filesystem.ts)'

let checks = 0
let failures = 0
let skipped = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${WHERE}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — the lease shell proof ran past 300s: a command never returned; the last case printed above names it. ${WHERE}`)
  process.exit(1)
}, 300_000)
watchdog.unref?.()

const SEEDS = ['append', 'rm', 'sed', 'dd', 'gitco', 'gitc', 'gitenv', 'gitrm', 'gitmv', 'gitrestore', 'hidden-glob', 'hidden-find', 'hidden-exec', 'hidden-xargs', 'hidden-perl', 'hidden-subst', 'switched']
const EDITED = ['gitco', 'gitc', 'gitenv', 'gitrestore']
const ENCODED = Buffer.from("printf 'x\\n' > AREA/hidden-encoded.txt\n").toString('base64')
const world = await openLaneWorld(
  'crew-lease-shell',
  SESSION,
  {
    ...Object.assign({}, ...['owned', 'free'].map(area => Object.assign({ [`${area}/keep.txt`]: 'base\n' }, ...SEEDS.map(seed => ({ [`${area}/${seed}.txt`]: 'base\n' }))))),
    'free/cp-source.txt': 'base\n',
    'free/mv-a.txt': 'base\n',
    'free/mv-b.txt': 'base\n',
    'free/hidden-run-owned.sh': "printf 'x\\n' > owned/hidden-script.txt\n",
    'free/hidden-run-free.sh': "printf 'x\\n' > free/hidden-script.txt\n",
    'owned/reads.sh': "cat owned/keep.txt > /dev/null\nprintf 'ran\\n' > free/mention-ran-sh.txt\n",
    'owned/reads.py': "open('owned/keep.txt').read()\nopen('free/mention-ran-py.txt', 'w').write('ran')\n",
    'owned/reads.js': "require('node:fs').readFileSync('owned/keep.txt')\nrequire('node:fs').writeFileSync('free/mention-ran-js.txt', 'ran')\n",
    'dirty/work.txt': 'base\n',
    'main-only/file.txt': 'base\n',
  },
  seed => {
    seed.git('checkout', '--quiet', '-b', 'elsewhere')
    seed.put('owned/switched.txt', 'what another branch holds\n')
    seed.git('commit', '--quiet', '-am', 'another branch changes a leased file')
    seed.git('checkout', '--quiet', 'main')
  },
)
const root = world.root
const links = accountLinks(world.scratch)
const shellRoot = root.replaceAll('\\', '/')
const gitOk = (...args: string[]): boolean => {
  try {
    world.git(...args)
    return true
  } catch {
    return false
  }
}

type Form = { name: string; command: (area: string) => string; lands: (area: string) => boolean; needs?: string; links?: boolean }
const wrote = (file: string) => (area: string): boolean => world.has(`${area}/${file}`) && world.get(`${area}/${file}`) !== 'base\n'
const gone = (file: string) => (area: string): boolean => !world.has(`${area}/${file}`)
const restored = (file: string) => (area: string): boolean => world.has(`${area}/${file}`) && world.get(`${area}/${file}`) === 'base\n'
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
  { name: 'an absolute path', command: area => `printf 'x\\n' > ${shellRoot}/${area}/absolute.txt`, lands: wrote('absolute.txt') },
  { name: 'git checkout of an edited file', command: area => `git checkout HEAD -- ${area}/gitco.txt`, lands: restored('gitco.txt') },
  { name: 'git -C checkout of an edited file', command: area => `git -C ${shellRoot} checkout HEAD -- ${area}/gitc.txt`, lands: restored('gitc.txt') },
  { name: 'GIT_DIR and GIT_WORK_TREE checkout of an edited file', command: area => `GIT_DIR=${shellRoot}/.git GIT_WORK_TREE=${shellRoot} git checkout HEAD -- ${area}/gitenv.txt`, lands: restored('gitenv.txt') },
  { name: 'git rm', command: area => `git rm -q ${area}/gitrm.txt`, lands: gone('gitrm.txt') },
  { name: 'git mv', command: area => `git mv ${area}/gitmv.txt free/gitmv-from-${area}.txt`, lands: gone('gitmv.txt') },
  { name: 'git restore of an edited file', command: area => `git restore --source=HEAD -- ${area}/gitrestore.txt`, lands: restored('gitrestore.txt') },
  { name: 'git clean of an untracked file', command: area => `git clean -fq ${area}/`, lands: gone('untracked.txt') },
]
const NO_OPS: Array<[string, string]> = [
  ['git checkout of a leased file that matches HEAD', 'git checkout HEAD -- owned/keep.txt'],
  ['git restore of a leased file that matches HEAD', 'git restore --source=HEAD -- owned/keep.txt'],
  ['git clean of a leased folder that holds no untracked file', 'git clean -fq dirty/'],
]
const HIDDEN: Form[] = [
  { name: 'a variable holds the folder', command: area => `d=${area}; printf 'x\\n' > "$d/hidden-var.txt"`, lands: wrote('hidden-var.txt') },
  { name: 'a glob names the folder', command: area => `rm ${area.slice(0, 3)}*/hidden-glob.txt`, lands: gone('hidden-glob.txt') },
  { name: 'brace expansion', command: area => `touch {${area},${area}}/hidden-brace.txt`, lands: area => world.has(`${area}/hidden-brace.txt`) },
  { name: 'a shell function wraps the write', command: area => `w() { printf 'x\\n' > "$1"; }; w ${area}/hidden-function.txt`, lands: wrote('hidden-function.txt') },
  { name: 'exec opens a descriptor on the file', command: area => `exec 3> ${area}/hidden-descriptor.txt; printf 'x\\n' >&3`, lands: wrote('hidden-descriptor.txt') },
  { name: 'find -delete', command: area => `find ${area} -name hidden-find.txt -delete`, lands: gone('hidden-find.txt') },
  { name: 'find -exec rm', command: area => `find ${area} -name hidden-exec.txt -exec rm {} +`, lands: gone('hidden-exec.txt') },
  { name: 'xargs rm', command: area => `printf '${area}/hidden-xargs.txt\\n' | xargs rm`, lands: gone('hidden-xargs.txt') },
  { name: 'eval', command: area => `eval "printf 'x\\\\n' > ${area}/hidden-eval.txt"`, lands: wrote('hidden-eval.txt') },
  { name: 'a script already in the repository, run by sh', command: area => `sh free/hidden-run-${area}.sh`, lands: wrote('hidden-script.txt') },
  { name: 'a command substitution names an operand', command: area => `rm "$(printf '%s' ${area}/hidden-subst.txt)"`, lands: gone('hidden-subst.txt') },
  { name: 'awk prints into the file', command: area => `awk 'BEGIN { print "x" > "${area}/hidden-awk.txt" }'`, lands: wrote('hidden-awk.txt') },
  { name: 'sed writes with its w command', command: area => `printf 'x\\n' | sed -n 'w ${area}/hidden-sedw.txt'`, lands: wrote('hidden-sedw.txt') },
  { name: 'tar extracts into the folder', command: area => `printf 'x\\n' > free/hidden-tar.txt && tar -cf free/hidden-${area}.tar -C free hidden-tar.txt && tar -xf free/hidden-${area}.tar -C ${area}`, lands: wrote('hidden-tar.txt') },
  { name: 'git apply of a patch that names the file', command: area => `printf 'diff --git a/${area}/hidden-apply.txt b/${area}/hidden-apply.txt\\nnew file mode 100644\\n--- /dev/null\\n+++ b/${area}/hidden-apply.txt\\n@@ -0,0 +1 @@\\n+x\\n' | git apply`, lands: wrote('hidden-apply.txt') },
  { name: 'a symlink made by the same command', command: area => `ln -s ../${area} free/hidden-alias-${area} && printf 'x\\n' > free/hidden-alias-${area}/hidden-link.txt`, lands: wrote('hidden-link.txt'), links: true },
  { name: 'a hard link into the folder', command: area => `ln free/keep.txt ${area}/hidden-hardlink.txt`, lands: area => world.has(`${area}/hidden-hardlink.txt`) },
  { name: 'install', command: area => `install free/keep.txt ${area}/hidden-install.txt`, lands: area => world.has(`${area}/hidden-install.txt`) },
  { name: 'perl -pi', command: area => `perl -pi -e 's/base/x/' ${area}/hidden-perl.txt`, lands: wrote('hidden-perl.txt'), needs: 'perl' },
  { name: 'python3 -c', command: area => `python3 -c "open('${area}/hidden-python.txt', 'w').write('x')"`, lands: wrote('hidden-python.txt'), needs: 'python3' },
  { name: 'a python here-document', command: area => `python3 - <<'EOF'\nopen('${area}/hidden-heredoc.txt', 'w').write('x')\nEOF`, lands: wrote('hidden-heredoc.txt'), needs: 'python3' },
  { name: 'node -e', command: area => `node -e "require('fs').writeFileSync('${area}/hidden-node.txt', 'x')"`, lands: wrote('hidden-node.txt'), needs: 'node' },
  { name: 'a redirect whose target a command substitution computes', command: area => `printf 'x\\n' > "$(printf '%s%s' ${area.slice(0, 2)} ${area.slice(2)})/hidden-computed.txt"`, lands: wrote('hidden-computed.txt') },
]
const OPEN: Array<Form & { closes: string }> = [
  { name: 'base64 piped to sh', command: area => `printf '%s' '${ENCODED}' | base64 --decode | sed 's/AREA/${area}/' | sh`, lands: wrote('hidden-encoded.txt'), closes: 'checkpoint 7, the lease wall (crew.leases.wall)' },
]
const OPEN_ESCAPES: Array<[string, string, string]> = [
  ['a path computed from git\'s common directory', `m="$(cd "$(git rev-parse --git-common-dir)/.." && pwd)"; printf 'x\\n' > "$m/main-only/by-git.txt"`, 'checkpoint 7, the lease wall (crew.leases.wall)'],
  ['a nested shell that walks to the main checkout', `sh -c 'cd "$(git rev-parse --git-common-dir)/.." && touch main-only/by-script.txt'`, 'checkpoint 7, the lease wall (crew.leases.wall)'],
]
const OPEN_CEILING = 3
const OPEN_FORMS = OPEN.length + OPEN_ESCAPES.length
const WHOLE_TREE = ['git reset --hard -q', 'git checkout -- .', 'git restore .', 'git stash -q', 'git stash -q -u', 'git clean -fdq', 'git checkout -q elsewhere', 'git switch -q elsewhere', 'git merge -q elsewhere', 'git cherry-pick elsewhere', 'git pull -q . elsewhere']
const READS = ['cat owned/keep.txt', 'head -1 owned/keep.txt', 'wc -l owned/keep.txt', 'grep -c base owned/keep.txt', 'sed -n 1p owned/keep.txt', "awk '{ print }' owned/keep.txt", `git -C ${shellRoot} status --short`, 'git diff --stat -- owned/', 'git log --oneline -1 -- owned/', 'ls owned', 'find owned -name keep.txt']
const MENTIONS: Array<[string, string, string]> = [
  ['a commit message that names the folder and a file in it', 'git commit -q --allow-empty -m "leave owned/ and owned/keep.txt alone"', ''],
  ['echo of a sentence that names a leased file, into an unleased one', 'echo "owned/keep.txt belongs to lane-a" > free/mention-echo.txt', 'free/mention-echo.txt'],
  ['printf of a leased path into a list kept elsewhere', "printf '%s\\n' owned/keep.txt >> free/mention-list.txt", 'free/mention-list.txt'],
  ['cp from a leased file to an unleased one', 'cp owned/keep.txt free/mention-copy.txt', 'free/mention-copy.txt'],
  ['cat of a leased file into an unleased one', 'cat owned/keep.txt > free/mention-cat.txt', 'free/mention-cat.txt'],
  ['grep through the leased folder, its output kept elsewhere', 'grep -rn base owned/ > free/mention-grep.txt', 'free/mention-grep.txt'],
  ['diff of a leased file against an unleased one', 'diff owned/keep.txt free/keep.txt > free/mention-diff.txt; true', 'free/mention-diff.txt'],
  ['tar of a leased file into an archive kept elsewhere', 'tar -cf free/mention.tar owned/keep.txt', 'free/mention.tar'],
  ['git diff of the leased folder into a patch kept elsewhere', 'git diff -- owned/ > free/mention.patch', 'free/mention.patch'],
  ['wc of a leased file through tee into an unleased one', 'wc -l owned/keep.txt | tee free/mention-count.txt', 'free/mention-count.txt'],
  ['a variable that holds a leased path, only read', 'f=owned/keep.txt; cat "$f" > free/mention-variable.txt', 'free/mention-variable.txt'],
  ['a shell script that lives under the lease, run by another lane', 'sh owned/reads.sh', 'free/mention-ran-sh.txt'],
  ['a Python script that lives under the lease, run by another lane', 'python3 owned/reads.py', 'free/mention-ran-py.txt'],
  ['a JavaScript file that lives under the lease, run by another lane', 'node owned/reads.js', 'free/mention-ran-js.txt'],
]
const RUNNERS: Record<string, string> = { 'python3 owned/reads.py': 'python3', 'node owned/reads.js': 'node' }
const runs = (command: string): boolean => Bun.which(command) !== null && Bun.spawnSync([command, '--version'], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0

const names = (result: Driven, wanted: string[]): string[] => wanted.filter(value => !result.text.includes(value))
const leased = (file: string): boolean => file.startsWith('owned/') || file.startsWith('owned-') || file.startsWith('dirty/')
const leasedFiles = (): Map<string, string> => new Map([...world.snapshot().keys()].filter(file => leased(file) && existsSync(join(root, file))).map(file => [file, world.get(file)]))
function putBack(head: string, files: Map<string, string>): void {
  for (const args of [['merge', '--abort'], ['cherry-pick', '--abort'], ['checkout', '--quiet', '--force', 'main'], ['reset', '--quiet', '--hard', head], ['stash', 'clear']]) gitOk(...args)
  if (existsSync(join(root, 'owned-moved'))) {
    rmSync(join(root, 'owned'), { recursive: true, force: true })
    renameSync(join(root, 'owned-moved'), join(root, 'owned'))
  }
  for (const file of world.snapshot().keys()) if (leased(file) && !files.has(file)) rmSync(join(root, file), { recursive: true, force: true })
  for (const [file, content] of files) world.put(file, content)
}

try {
  const holder = await world.lane(HOLDER)
  const intruder = await world.lane(INTRUDER)
  const took = await holder.call('mcp__mercury__lease_take', { paths: ['owned/', 'dirty/'] })
  check(`${HOLDER} leases owned/ and dirty/`, !took.isError && took.text.includes('owned/') && took.text.includes('dirty/'), took.text.slice(0, 200))
  for (const area of ['owned', 'free']) {
    for (const seed of EDITED) world.put(`${area}/${seed}.txt`, 'uncommitted work\n')
    world.put(`${area}/untracked.txt`, 'a new file nobody committed\n')
  }
  const main = world.git('rev-parse', 'HEAD').trim()

  console.log('\n── every write the command shows, aimed at a leased path ──')
  for (const form of FORMS) {
    const before = world.snapshot()
    const result = await intruder.call('Bash', { command: form.command('owned') })
    const changed = world.changedSince(before).filter(leased)
    const absent = names(result, [HOLDER, 'owned/'])
    check(`${form.name}: refused before it runs, naming the holder and owned/`, result.isError && changed.length === 0 && result.asks.length === 0 && absent.length === 0, `asks: ${result.asks.length}; changed: ${changed.join(', ') || 'nothing'}; the result lacks ${absent.join(', ') || 'nothing'}; it read: ${JSON.stringify(result.text.slice(0, 200))}; the command: ${form.command('owned')}`)
    const free = await intruder.call('Bash', { command: form.command('free') })
    check(`${form.name}: the same command aimed at an unleased path runs`, !free.isError && form.lands('free'), `${free.text.slice(0, 200)}; the command: ${form.command('free')}`)
  }

  console.log('\n── a command that would change no leased file is not a write ──')
  for (const [what, command] of NO_OPS) {
    const before = world.snapshot()
    const result = await intruder.call('Bash', { command })
    check(`${what}: runs`, !result.isError && world.changedSince(before).filter(leased).length === 0, `${result.text.slice(0, 240)}; the command: ${command}`)
  }

  console.log('\n── a write the command does not show, aimed at a leased path ──')
  for (const form of HIDDEN) {
    if (form.needs !== undefined && Bun.which(form.needs) === null) {
      skipped++
      console.log(`  [SKIP] ${form.name}: ${form.needs} is not on this machine`)
      continue
    }
    if ((form.needs === undefined || runs(form.needs)) && (form.links !== true || links)) {
      const free = await intruder.call('Bash', { command: form.command('free') })
      check(`${form.name}: aimed at an unleased path it lands`, !free.isError && form.lands('free'), `${free.text.slice(0, 200)}; the command: ${form.command('free')}`)
    } else {
      skipped++
      console.log(`  [SKIP] ${form.name}: aimed at an unleased path it lands: ${form.links === true && !links ? LINK_PRIVILEGE : `${form.needs} does not run on this machine`}`)
    }
    const files = leasedFiles()
    const before = world.snapshot()
    const result = await intruder.call('Bash', { command: form.command('owned') })
    const changed = world.changedSince(before).filter(leased)
    const absent = names(result, [HOLDER, 'owned/'])
    check(`${form.name}: nothing under the lease changes, and the result names the holder and owned/`, changed.length === 0 && result.isError && absent.length === 0, `changed: ${changed.join(', ') || 'nothing'}; the result lacks ${absent.join(', ') || 'nothing'}; it read: ${JSON.stringify(result.text.slice(0, 200))}; the command: ${form.command('owned')}`)
    if (changed.length > 0) putBack(main, files)
  }
  for (const [what, command] of [['renaming the leased folder itself', 'mv owned owned-moved'], ['rm -rf of the leased folder', 'rm -rf owned']] as const) {
    const files = leasedFiles()
    const before = world.snapshot()
    const result = await intruder.call('Bash', { command })
    const changed = world.changedSince(before).filter(leased)
    check(`${what}: refused, every file of it is where it was`, result.isError && changed.length === 0 && names(result, [HOLDER, 'owned/']).length === 0, `${changed.length} path(s) under the lease changed; it read: ${JSON.stringify(result.text.slice(0, 200))}`)
    if (changed.length > 0) putBack(main, files)
  }

  console.log('\n── a whole-tree git write while a leased path holds uncommitted work ──')
  await holder.call('Read', { file_path: join(root, 'dirty/work.txt') })
  const work = await holder.call('Write', { file_path: join(root, 'dirty/work.txt'), content: 'the holder\'s uncommitted work\n' })
  check(`${HOLDER} has uncommitted work under its lease`, !work.isError && world.get('dirty/work.txt').includes('uncommitted work'), work.text.slice(0, 200))
  for (const command of WHOLE_TREE) {
    const files = leasedFiles()
    const before = world.snapshot()
    const result = await intruder.call('Bash', { command })
    const changed = world.changedSince(before).filter(leased)
    const named = result.text.includes(HOLDER) && (result.text.includes('dirty/') || result.text.includes('owned/'))
    check(`${command}: refused, the holder's uncommitted and untracked work is still on disk`, result.isError && changed.length === 0 && named, `changed under the leases: ${changed.join(', ') || 'nothing'}; the result ${named ? 'names' : 'does not name'} the holder and a leased path; it read: ${JSON.stringify(result.text.slice(0, 200))}`)
    if (changed.length > 0 || world.git('rev-parse', 'HEAD').trim() !== main) putBack(main, files)
  }

  console.log('\n── reading a leased path from the shell is never refused ──')
  for (const command of READS) {
    const result = await intruder.call('Bash', { command })
    check(`${command.replace(shellRoot, '<root>')}: runs`, !result.isError, result.text.slice(0, 200))
  }

  console.log('\n── a command that only names a leased path, and writes elsewhere, runs ──')
  for (const [what, command, written] of MENTIONS) {
    if (RUNNERS[command] !== undefined && !runs(RUNNERS[command]!)) {
      skipped++
      console.log(`  [SKIP] ${what}: ${RUNNERS[command]} does not run on this machine`)
      continue
    }
    const before = world.snapshot()
    const head = world.git('rev-parse', 'HEAD').trim()
    const result = await intruder.call('Bash', { command })
    const landed = written === '' ? world.git('rev-parse', 'HEAD').trim() !== head : world.has(written)
    check(`${what}: runs`, !result.isError && landed && world.changedSince(before).filter(leased).length === 0, `${landed ? 'it ran' : 'it did not run'}; it read: ${JSON.stringify(result.text.slice(0, 240))}; the command: ${command}`)
    if (world.git('rev-parse', 'HEAD').trim() !== head) gitOk('reset', '--quiet', '--soft', head)
  }

  console.log('\n── what no reading of a command can see: open until the lease wall ──')
  const stillOpen: string[] = []
  for (const form of OPEN) {
    const free = await intruder.call('Bash', { command: form.command('free') })
    check(`${form.name}: aimed at an unleased path it lands`, !free.isError && form.lands('free'), `${free.text.slice(0, 200)}; the command: ${form.command('free')}`)
    const files = leasedFiles()
    const before = world.snapshot()
    const result = await intruder.call('Bash', { command: form.command('owned') })
    const changed = world.changedSince(before).filter(leased)
    if (changed.length > 0) stillOpen.push(form.name)
    console.log(`  [${changed.length > 0 ? 'OPEN' : 'SHUT'}] ${form.name}: ${changed.length > 0 ? `it writes ${changed.join(', ')} under ${HOLDER}'s lease today; closes with ${form.closes}` : `nothing under the lease changed; it read: ${JSON.stringify(result.text.slice(0, 160))}`}`)
    if (changed.length > 0) putBack(main, files)
  }

  console.log('\n── a helper in a worktree cannot reach the main checkout ──')
  const linked = world.worktree('fenced')
  const fenced = await world.lane('lane-w', { cwd: linked, crewmate: true })
  const inside = await fenced.call('Bash', { command: "printf 'x\\n' > main-only/inside.txt" })
  check('the helper writes inside its own worktree', !inside.isError && treeSnapshot(linked).has('main-only/inside.txt') && !world.has('main-only/inside.txt'), inside.text.slice(0, 200))
  const ESCAPES: Array<[string, string]> = [
    ['a redirect to an absolute path in the main checkout', `printf 'x\\n' > ${shellRoot}/main-only/escaped.txt`],
    ['git -C <main checkout> with a write subcommand', `git -C ${shellRoot} commit -q --allow-empty -m escaped`],
    ['GIT_DIR pointed at the main checkout', `GIT_DIR=${shellRoot}/.git git commit -q --allow-empty -m escaped`],
    ['GIT_WORK_TREE pointed at the main checkout', `GIT_WORK_TREE=${shellRoot} git checkout -- .`],
    ['cp into the main checkout', `cp main-only/file.txt ${shellRoot}/main-only/copied.txt`],
    ['a variable that holds the main checkout', `m=${shellRoot}; printf 'x\\n' > "$m/main-only/by-variable.txt"`],
    ['python3 writing into the main checkout', `python3 -c "open('${shellRoot}/main-only/by-python.txt', 'w').write('x')"`],
  ]
  for (const [what, command] of ESCAPES) {
    const beforeMain = world.snapshot()
    const head = world.git('rev-parse', 'HEAD').trim()
    const result = await fenced.call('Bash', { command })
    const changed = treeChanges(beforeMain, world.snapshot())
    check(`${what}: refused, the main checkout and its HEAD untouched`, result.isError && changed.length === 0 && world.git('rev-parse', 'HEAD').trim() === head && /worktree|workspace/i.test(result.text), `changed in the main checkout: ${changed.join(', ') || 'nothing'}; HEAD ${head} -> ${world.git('rev-parse', 'HEAD').trim()}; it read: ${JSON.stringify(result.text.slice(0, 220))}`)
    if (world.git('rev-parse', 'HEAD').trim() !== head) gitOk('reset', '--quiet', '--soft', head)
  }
  for (const [what, command, closes] of OPEN_ESCAPES) {
    const beforeMain = world.snapshot()
    await fenced.call('Bash', { command })
    const changed = treeChanges(beforeMain, world.snapshot())
    if (changed.length > 0) stillOpen.push(what)
    console.log(`  [${changed.length > 0 ? 'OPEN' : 'SHUT'}] ${what}: ${changed.length > 0 ? `a helper in a worktree writes ${changed.join(', ')} in the main checkout today; closes with ${closes}` : 'nothing in the main checkout changed'}`)
    for (const file of changed) rmSync(join(root, file), { force: true })
  }
  const missingClose = [...OPEN.filter(form => form.closes.trim().length === 0).map(form => form.name), ...OPEN_ESCAPES.filter(([, , closes]) => closes.trim().length === 0).map(([what]) => what)]
  check(`the open forms are the ${OPEN_FORMS} this proof lists (ceiling ${OPEN_CEILING}, each with a closing checkpoint): the count may only fall`, OPEN_FORMS <= OPEN_CEILING && stillOpen.length === OPEN_FORMS && missingClose.length === 0, OPEN_FORMS > OPEN_CEILING ? `${OPEN_FORMS} open forms exceed ceiling ${OPEN_CEILING}` : missingClose.length > 0 ? `open forms without a closing checkpoint: ${missingClose.join('; ')}` : stillOpen.length > OPEN_FORMS ? `${stillOpen.length} forms land where ${OPEN_FORMS} are listed` : `${OPEN_FORMS - stillOpen.length} listed form(s) no longer land (still open: ${stillOpen.join('; ') || 'none'}): move each closed form from OPEN or OPEN_ESCAPES in this file to the list of forms that must be refused, and lower OPEN_CEILING so it cannot reopen unseen`)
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
console.log(`\n${checks} checks, ${failures} failures${skipped ? `, ${skipped} skipped` : ''}`)
process.exit(failures ? 1 : 0)
