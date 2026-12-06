#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')
let failures = 0
function check(label: string, cond: boolean, detail = '', hint = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}${!cond && hint ? ` — ${hint}` : ''}`)
}
function section(title: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + title + '\n' + '─'.repeat(76))
}

section('(1) AGENTS.md — the one root guide, a screen long, complete')
{
  const path = join(ROOT, 'AGENTS.md')
  check('AGENTS.md exists', existsSync(path), '', 'restore AGENTS.md at the repository root; it is the one root guide')
  const guide = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const lines = guide.split('\n').length
  check(`AGENTS.md stays a screen long (${lines} lines ≤ 80)`, lines <= 80, '', 'trim AGENTS.md at the repository root to 80 lines or fewer')
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { engines?: { node?: string } }
  const range = pkg.engines?.node ?? ''
  check(`AGENTS.md states the supported Node range (${range})`, range !== '' && guide.includes(range), '', 'make the Node range in AGENTS.md (Prerequisites) match engines.node in package.json, and keep engines.node set')
}

section('(2) AGENTS.md stands alone at the root')
{
  check('no second guide file sits beside AGENTS.md', !existsSync(join(ROOT, 'CLAUDE.md')), '', 'delete CLAUDE.md at the repository root and keep the guidance in AGENTS.md')
}

section('(3) no tool-specific developer estate is tracked')
{
  const tracked = execFileSync('git', ['ls-files', '--', '.claude', '.mercury'], { cwd: ROOT, encoding: 'utf8' }).trim()
  check('nothing under .claude/ or .mercury/ is tracked', tracked === '', tracked.split('\n').slice(0, 3).join(', '), 'untrack these paths with git rm --cached and add .claude/ and .mercury/ to .gitignore')
}

section('(4) the commit-msg hook: a message passes as written, the attribution trailer is spelled exactly')
{
  const HOOK = join(ROOT, 'scripts', 'git-hooks', 'commit-msg')
  const hookDir = mkdtempSync(join(tmpdir(), 'commit-hook-'))
  let n = 0
  const runHook = (msg: string): { status: number; after: string } => {
    const file = join(hookDir, `msg-${n++}.txt`)
    writeFileSync(file, msg)
    const res = spawnSync('bash', [HOOK, file], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
    })
    return { status: res.status ?? 1, after: readFileSync(file, 'utf8') }
  }
  const clean = 'Add a change.\n'
  const a = runHook(clean)
  check('a message passes byte-unchanged', a.status === 0 && a.after === clean, '', 'scripts/git-hooks/commit-msg must exit 0 and leave a message without a Mercury trailer unchanged')
  const other = clean + '\nCo-Authored-By: A Person <person@example.invalid>\n'
  const b = runHook(other)
  check('another co-author passes byte-unchanged', b.status === 0 && b.after === other, '', 'scripts/git-hooks/commit-msg must exit 0 and leave a non-Mercury Co-Authored-By trailer unchanged')
  const attribution = clean + '\nCo-Authored-By: Mercury <https://mercury-cli.ai>\n'
  const c = runHook(attribution)
  check('the attribution trailer passes byte-unchanged', c.status === 0 && c.after === attribution, '', 'scripts/git-hooks/commit-msg must accept the exact trailer Co-Authored-By: Mercury <https://mercury-cli.ai> and leave the message unchanged')
  const d = runHook(clean + '\nCo-Authored-By: Mercury <https://mercury-cli.com>\n')
  check('a misspelled attribution trailer is refused (exit 1)', d.status === 1, '', 'scripts/git-hooks/commit-msg must exit 1 for a Mercury trailer that is not spelled exactly as Co-Authored-By: Mercury <https://mercury-cli.ai>')
  rmSync(hookDir, { recursive: true, force: true })
}

section('(5) the committed commit-msg hook: one sentence of at most 100 characters')
{
  const HOOK = '.githooks/commit-msg'
  const CHECK = 'scripts/verify/commit-message.mjs'
  const hint = `change ${CHECK}, which ${HOOK} runs on every commit message`
  const repo = mkdtempSync(join(tmpdir(), 'commit-message-'))
  for (const rel of [HOOK, CHECK]) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true })
    copyFileSync(join(ROOT, rel), join(repo, rel))
  }
  const env = { ...process.env, GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@invalid', GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@invalid' }
  const git = (...args: string[]) => spawnSync('git', ['-c', 'core.hooksPath=.githooks', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env, encoding: 'utf8' })
  git('init', '-q')
  const commit = (message: string): { landed: boolean; said: string } => {
    writeFileSync(join(repo, 'message.txt'), message)
    const run = git('commit', '-q', '--allow-empty', '-F', 'message.txt')
    return { landed: run.status === 0, said: `${run.stderr}${run.stdout}`.trim() }
  }
  const lands = (label: string, message: string): void => {
    const run = commit(message)
    check(label, run.landed, run.landed ? '' : `the hook refused it: ${run.said}`, hint)
  }
  const refused = (label: string, message: string, words: string): void => {
    const run = commit(message)
    check(label, !run.landed && run.said.includes(words), run.landed ? 'the commit landed' : run.said.includes(words) ? '' : `it was refused without "${words}": ${run.said}`, hint)
  }
  lands('one sentence that says what changed and where lands', 'scripts/gate/suites-for-diff.ts names every suite a diff reaches.\n')
  lands('a line of exactly 100 characters lands', `${'x'.repeat(99)}.\n`)
  lands('a revert carries its one line of provenance', `Revert the suite selector in scripts/gate.\n\nThis reverts commit ${'a'.repeat(40)}.\n`)
  lands('the diff under the scissors of git commit -v is not read', 'scripts/gate/suites-for-diff.ts reads the head tree.\n# ------------------------ >8 ------------------------\ndiff --git a/x b/x\n')
  lands('a message of non-ASCII words is counted in characters', `${'é'.repeat(99)}.\n`)
  refused('a line over 100 characters is refused, naming its length', `${'x'.repeat(100)}.\n`, '101 characters long (100 at most)')
  refused('a second sentence is refused', 'The selector reads the head tree. It also lists stored screens.\n', 'more than one sentence')
  refused('a body is refused', 'The selector reads the head tree.\n\nIt also lists stored screens.\n', '1 more line(s) after the first')
  refused('a message of comments only is refused', '# nothing but a comment\n', 'it is empty')
  rmSync(repo, { recursive: true, force: true })
}

console.log('\n' + '='.repeat(60))
if (failures > 0) {
  console.log(`❌ root guide: ${failures} check(s) FAILED`)
  process.exit(1)
}
console.log('✅ root guide: all checks passed')
