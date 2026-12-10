import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openCloudBox } from './cloudBox.ts'

const COMMITTED = `canary-submodule-commit-${randomUUID()}`
const EDITED = `canary-submodule-edit-${randomUUID()}`
const TRACKED = `tracked-change-${randomUUID()}`

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const box = openCloudBox('cloud ci sends the commit', {})
try {
  const repo = join(box.work, 'repo'), library = join(box.work, 'library'), other = join(box.work, 'other'), second = join(box.work, 'second')
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'protocol.file.allow=always', '-c', 'user.name=Proof', '-c', 'user.email=proof@localhost', ...args], { cwd, encoding: 'utf8' }).trim()
  for (const folder of [library, other]) {
    mkdirSync(folder)
    git(folder, 'init', '-q')
    writeFileSync(join(folder, 'notes.txt'), 'notes\n')
    git(folder, 'add', '.'); git(folder, 'commit', '-qm', 'base')
  }
  git(repo, 'submodule', '--quiet', 'add', library, 'sub'); git(repo, 'commit', '-qm', 'a submodule')
  writeFileSync(join(repo, 'sub', 'secret.txt'), `${COMMITTED}\n`)
  git(join(repo, 'sub'), 'add', '.'); git(join(repo, 'sub'), 'commit', '-qm', 'ahead of the pin')
  writeFileSync(join(repo, 'sub', 'draft.txt'), `${EDITED}\n`)
  git(join(repo, 'sub'), 'add', '-N', 'draft.txt')
  appendFileSync(join(repo, 'README.md'), `${TRACKED}\n`)
  git(repo, 'config', 'diff.submodule', 'diff')
  git(repo, 'worktree', 'add', '-q', second)

  type Ci = { code: number | null; verdict: unknown; said: string; cache: string | undefined; out: string }
  const ci = async (cwd: string, script: string): Promise<Ci> => {
    const ran = await box.mercuryIn(cwd, 'cloud', 'ci', '--target', 'box:proof', '--runtime', 'bare-ssh', '--', 'sh', '-c', `${script}; echo "cache=$XDG_CACHE_HOME"`)
    const rows = ran.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Record<string, unknown>)
    const said = rows.filter(row => row.type === 'log').map(row => String(row.text)).join('')
    return { code: ran.status, verdict: rows.find(row => row.type === 'verdict')?.code, said, cache: /cache=.*\/([^/\n]+)\n/.exec(said)?.[1], out: (ran.stdout + ran.stderr).slice(-900) }
  }

  const first = await ci(repo, 'cat README.md; echo "in sub: $(ls -A sub | wc -l)"; grep -r canary-submodule /tmp/mercury-run-* "$HOME"; touch "$XDG_CACHE_HOME/kept"')
  check('with diff.submodule=diff in the repository\'s own config, cloud ci runs the command on the commit and the tracked change, and no file of the submodule is on the machine: not the one its newer commit added, not the one new in its work tree', first.code === 0 && first.verdict === 0 && first.said.includes(TRACKED) && first.said.includes('in sub: 0') && !first.said.includes(COMMITTED) && !first.said.includes(EDITED), first)

  const pathHash = createHash('sha256').update(realpathSync(repo)).digest('hex').slice(0, 24)
  const again = await ci(repo, 'ls "$XDG_CACHE_HOME"')
  const fromWorktree = await ci(second, 'ls "$XDG_CACHE_HOME"')
  const elsewhere = await ci(other, 'ls "$XDG_CACHE_HOME"')
  check('the cache folder on the machine is named by 24 random hex digits and not by a hash of this computer\'s path to the repository', /^[0-9a-f]{24}$/.test(first.cache ?? '') && first.cache !== pathHash && !first.said.includes(pathHash), { cache: first.cache, pathHash })
  check('the name is the repository\'s: a second run and a run from another work tree of it find the first run\'s cache, and another repository gets another folder', again.cache === first.cache && again.said.includes('kept') && fromWorktree.cache === first.cache && fromWorktree.said.includes('kept') && /^[0-9a-f]{24}$/.test(elsewhere.cache ?? '') && elsewhere.cache !== first.cache && !elsewhere.said.includes('kept'), { first: first.cache, again, fromWorktree, elsewhere })
} finally {
  await box.close()
}

console.log(failures === 0 ? '✅ cloud ci sends the commit: a submodule goes as its pinned commit id whatever the repository\'s config says, and the cache folder on the machine is named by a random id kept for the repository' : `❌ cloud ci sends the commit: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
