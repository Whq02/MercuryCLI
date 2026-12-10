import { execFileSync } from 'node:child_process'
import { appendFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openCloudBox } from './cloudBox.ts'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const box = openCloudBox('cloud ci line endings', {})
try {
  const repo = join(box.work, 'repo'), home = join(box.work, 'home')
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } }).trim()
  writeFileSync(join(repo, 'notes.txt'), 'first line\nsecond line\n')
  git('add', 'notes.txt'); git('commit', '-qm', 'notes')
  writeFileSync(join(home, '.gitconfig'), '[core]\n\tautocrlf = true\n')
  for (const file of ['README.md', 'notes.txt']) rmSync(join(repo, file))
  git('checkout', '--', 'README.md', 'notes.txt')
  appendFileSync(join(repo, 'notes.txt'), 'third line\r\n')
  const checkedOut = execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } }).trim()

  const ran = await box.mercury('cloud', 'ci', '--target', 'box:proof', '--runtime', 'bare-ssh', '--', 'sh', '-c', 'git status --porcelain; echo "readme-cr=$(tr -cd "\\r" < README.md | wc -c) notes-cr=$(tr -cd "\\r" < notes.txt | wc -c)"; tail -n 1 notes.txt')
  const rows = ran.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Record<string, unknown>)
  const said = rows.filter(row => row.type === 'log' && row.stream === 'stdout').map(row => String(row.text)).join('')
  const status = said.split('\n').filter(line => /^ ?[MADRCU?]{1,2} /.test(line)).map(line => line.trim())
  check('the checkout here is made with core.autocrlf=true: its text files carry CR line ends, and git status sees only the one edit', checkedOut === 'M notes.txt', checkedOut)
  check('cloud ci runs the command (exit 0)', ran.status === 0 && rows.some(row => row.type === 'verdict' && row.code === 0), (ran.stdout + ran.stderr).slice(-900))
  check('on the runner git status names only the file that was edited here, not every text file of the checkout', JSON.stringify(status) === JSON.stringify(['M notes.txt']), said)
  check('the runner\'s files keep the repository\'s LF line ends: no CR came with the tracked change', said.includes('readme-cr=0 notes-cr=0'), said)
  check('the edit itself reached the runner', said.trimEnd().endsWith('third line'), said)
} finally {
  await box.close()
}

console.log(failures === 0 ? '✅ cloud ci line endings: a checkout made with core.autocrlf=true sends only its edits, with the repository\'s line ends' : `❌ cloud ci line endings: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
