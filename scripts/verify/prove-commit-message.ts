#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const HOOK = '.githooks/commit-msg'
const CHECK = 'scripts/verify/commit-message.mjs'
const HINT = `change ${CHECK}, which ${HOOK} runs on every commit message`
let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${cond ? '' : ` — ${detail}; ${HINT}`}`)
  if (!cond) failures++
}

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
  check(label, run.landed, `the hook refused it: ${run.said}`)
}
const refused = (label: string, message: string, words: string): void => {
  const run = commit(message)
  check(label, !run.landed && run.said.includes(words), run.landed ? 'the commit landed' : `it was refused without "${words}": ${run.said}`)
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

removeScratch(repo)
console.log(failures === 0 ? '\n  ALL PASS' : `\n  ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
