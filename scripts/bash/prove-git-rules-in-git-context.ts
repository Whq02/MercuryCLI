#!/usr/bin/env bun
import { plugin } from 'bun'
import { proofHome } from '../lib/hermetic.ts'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

plugin({
  name: 'stub-color-diff-napi',
  setup(build) {
    build.module('color-diff-napi', () => ({
      loader: 'object',
      exports: { ColorDiff: class {}, ColorFile: class {}, getSyntaxTheme: () => ({}) },
    }))
  },
})

const ROOT = realpathSync(join(import.meta.dir, '..', '..'))
process.chdir(ROOT)
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
delete process.env.NODE_ENV
delete process.env.MERCURY_SHELL_ENGINE
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'git-rules-')))

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(72) + '\n' + t)

writeFileSync(join(proofHome, 'settings.json'), '{}')
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { resetSettingsCache } = await import('../../src/platform/settings/settingsCache.ts')
const { setCwdState } = await import('../../src/boot/process-state/processState.ts')
const { getIsGit } = await import('../../src/platform/git/git.ts')
const { getGitStatus, getSystemContext } = await import('../../src/engine/requestContext.ts')
const gitRulesText = ((await import('../../src/engine/gitRules.ts').catch(() => null)) as { gitRulesText?: () => string } | null)?.gitRulesText ?? (() => 'no src/engine/gitRules.ts on this tree')
const { getSimplePrompt } = await import('../../src/tools/shell/prompt.ts')
const { appendSystemContext } = await import('../../src/engine/messages/apiSystemAndToolSchema.ts')

const git = (cwd: string, args: string[]): void => {
  execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@example.invalid', GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@example.invalid' } })
}
const fresh = async (cwd: string): Promise<Record<string, string>> => {
  setCwdState(cwd)
  getIsGit.cache.clear?.()
  getGitStatus.cache.clear?.()
  getSystemContext.cache.clear?.()
  resetSettingsCache()
  return getSystemContext()
}

const EXPECTED_RULES = [
  'Git in this repository: commit only when the user asks for one, and never push unless asked. Never change the git config. A failing hook is investigated and fixed, never skipped (no `--no-verify`, no `--no-gpg-sign`); after a failed pre-commit hook there is no new commit, so the fix lands in a fresh commit, never an amend. Amend, force-push, `reset --hard`, `checkout .`, `restore .`, `clean -f` and `branch -D` only on an explicit ask. Stage named files, never `git add -A` or `git add .`; `git status` never with `-uall`; nothing staged means no commit. Git\'s interactive `-i` flag and `rebase --no-edit` do not work here, and a commit message travels in a quoted heredoc:',
  '```\ngit commit -m "$(cat <<\'EOF\'\n<the subject line>\nEOF\n)"\n```',
  'GitHub work — issues, pull requests, checks, releases, a GitHub URL — goes through `gh` run by the Bash tool; a pull request\'s body is a heredoc too, and the user gets the PR URL to open.',
].join('\n\n')

section('§1 a git repository: the system context carries gitRules beside gitStatus — the git facts no other section carries, once')
const repo = join(SCRATCH, 'repo')
mkdirSync(repo, { recursive: true })
git(repo, ['init', '-q', '-b', 'main'])
writeFileSync(join(repo, 'README.md'), 'proof\n')
git(repo, ['add', 'README.md'])
git(repo, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init'])
const inRepo = await fresh(repo)
check('gitStatus is present in a repository', typeof inRepo.gitStatus === 'string' && inRepo.gitStatus.includes('Current branch: main'), JSON.stringify(Object.keys(inRepo)) + ' | getSystemContext in src/engine/requestContext.ts should return gitStatus inside a git repository')
check('gitRules is present beside it', typeof inRepo.gitRules === 'string', JSON.stringify(Object.keys(inRepo)) + ' | getSystemContext in src/engine/requestContext.ts should add gitRules from gitRulesText (src/engine/gitRules.ts) when gitStatus exists')
check('gitRules carries the hook fact (investigated, never skipped; a fresh commit after a failed hook)', (inRepo.gitRules ?? '').includes('never skipped (no `--no-verify`, no `--no-gpg-sign`)') && (inRepo.gitRules ?? '').includes('a fresh commit, never an amend'), 'restore the hook sentence in gitRulesText in src/engine/gitRules.ts')
check('gitRules carries the gh fact for GitHub work', (inRepo.gitRules ?? '').includes('goes through `gh` run by the Bash tool'), 'restore the GitHub sentence in gitRulesText in src/engine/gitRules.ts')
check('with no credit setting gitRules carries no attribution: a bare message in the heredoc and no PR line', typeof inRepo.gitRules === 'string' && !inRepo.gitRules.includes('Co-Authored-By') && !inRepo.gitRules.includes('with the attribution trailer') && !inRepo.gitRules.includes('Generated with [Mercury CLI]') && inRepo.gitRules.includes('<the subject line>\nEOF'), (inRepo.gitRules ?? '').slice(-260) + ' | getAttributionTexts (src/engine/attributionText.ts) returns no commit and no pr line unless credit.mercury is true or credit.lines names one')
check('gitRules opens on the commit rule', (inRepo.gitRules ?? '').startsWith('Git in this repository: commit only when the user asks for one'), 'gitRulesText in src/engine/gitRules.ts must open on the commit rule')
check('gitRules repeats nothing the Acting-with-care section or the batching rule carries (no workflow procedures, no destructive-operation sermon, no headings)', !(inRepo.gitRules ?? '').includes('# Committing changes with git') && !(inRepo.gitRules ?? '').includes('Commit workflow') && !(inRepo.gitRules ?? '').includes('batch independent commands') && !(inRepo.gitRules ?? '').includes('PR workflow'), 'remove workflow or batching text from gitRulesText in src/engine/gitRules.ts')
check('gitRules is the text word for word: the rule, the heredoc, the GitHub line (933 bytes with no attribution)', inRepo.gitRules === EXPECTED_RULES && Buffer.byteLength(EXPECTED_RULES, 'utf8') === 933, `${Buffer.byteLength(inRepo.gitRules ?? '', 'utf8')} bytes | gitRulesText in src/engine/gitRules.ts must produce EXPECTED_RULES of this file; change the text there, or this expectation if the wording moved on purpose`)
check('the keys come in the order gitStatus, gitRules', JSON.stringify(Object.keys(inRepo)) === JSON.stringify(['gitStatus', 'gitRules']), JSON.stringify(Object.keys(inRepo)) + ' | keep gitStatus before gitRules in the object returned by getSystemContext in src/engine/requestContext.ts')
const rendered = appendSystemContext(['the prompt'], inRepo)
check('the system block renders gitRules: after gitStatus:', rendered.length === 2 && /gitStatus: [\s\S]*\ngitRules: Git in this repository:/.test(rendered[1] ?? ''), JSON.stringify(rendered[1]?.slice(0, 120)) + ' | appendSystemContext in src/engine/messages/apiSystemAndToolSchema.ts should render each context key as key: value')
check('the Bash description carries no git workflow in a repository', !getSimplePrompt(null).includes('# Committing changes with git') && !getSimplePrompt(null).includes('Git in this repository:'), 'remove git workflow text from getSimplePrompt in src/tools/shell/prompt.ts')

section('§2 outside a repository: no gitRules, no gitStatus')
const plain = join(SCRATCH, 'plain')
mkdirSync(plain, { recursive: true })
const outside = await fresh(plain)
check('no gitStatus outside a repository', outside.gitStatus === undefined, JSON.stringify(Object.keys(outside)) + ' | getSystemContext in src/engine/requestContext.ts should skip gitStatus outside a git repository')
check('no gitRules outside a repository', outside.gitRules === undefined, JSON.stringify(Object.keys(outside)) + ' | getSystemContext in src/engine/requestContext.ts adds gitRules only when gitStatus exists')
check('the Bash description carries no git workflow outside a repository either', !getSimplePrompt(null).includes('# Committing changes with git'), 'remove git workflow text from getSimplePrompt in src/tools/shell/prompt.ts')

section('§3 briefs.git: false switches the rules off in their new place')
writeFileSync(join(proofHome, 'settings.json'), JSON.stringify({ briefs: { git: false } }))
const switchedOff = await fresh(repo)
check('with briefs.git false the repository session carries no gitStatus', switchedOff.gitStatus === undefined, JSON.stringify(Object.keys(switchedOff)) + ' | getSystemContext in src/engine/requestContext.ts should honour shouldIncludeGitInstructions (src/engine/gitSettings.ts) for briefs.git')
check('…and no gitRules', switchedOff.gitRules === undefined, JSON.stringify(Object.keys(switchedOff)) + ' | gitRulesText in src/engine/gitRules.ts returns empty when shouldIncludeGitInstructions is false')
check('gitRulesText() itself is empty under briefs.git false', gitRulesText() === '', 'gitRulesText in src/engine/gitRules.ts should return an empty string when shouldIncludeGitInstructions (src/engine/gitSettings.ts) is false')
check('the Bash description carries no git workflow with briefs.git false', !getSimplePrompt(null).includes('# Committing changes with git'), 'remove git workflow text from getSimplePrompt in src/tools/shell/prompt.ts')

section('§4 the attribution settings shape the rules: credit.mercury true opts in, a line of your own wins')
writeFileSync(join(proofHome, 'settings.json'), JSON.stringify({ credit: { mercury: true } }))
const credited = await fresh(repo)
check('with credit.mercury true the heredoc carries Mercury\'s trailer', typeof credited.gitRules === 'string' && credited.gitRules.includes('with the attribution trailer') && credited.gitRules.includes('<the subject line>\n\nCo-Authored-By: Mercury <https://mercury-cli.ai>\nEOF'), (credited.gitRules ?? '').slice(-260) + ' | getAttributionTexts (src/engine/attributionText.ts) returns Mercury\'s commit line when credit.mercury is true')
check('…and the PR body ends with Mercury\'s line', typeof credited.gitRules === 'string' && credited.gitRules.includes(', ending with `Generated with [Mercury CLI](https://mercury-cli.ai)`'), 'getAttributionTexts (src/engine/attributionText.ts) returns Mercury\'s pr line when credit.mercury is true')
writeFileSync(join(proofHome, 'settings.json'), JSON.stringify({ credit: { mercury: false } }))
const uncredited = await fresh(repo)
check('with credit.mercury false the trailer leaves the rules and the heredoc shows a bare message', typeof uncredited.gitRules === 'string' && !uncredited.gitRules.includes('Co-Authored-By') && !uncredited.gitRules.includes('with the attribution trailer') && uncredited.gitRules.includes('<the subject line>\nEOF'), uncredited.gitRules?.slice(0, 80) + ' | gitRulesText in src/engine/gitRules.ts should drop the trailer when getAttributionTexts (src/engine/attributionText.ts) returns no commit line')
check('…and the PR body example carries no attribution line', typeof uncredited.gitRules === 'string' && !uncredited.gitRules.includes('Generated with [Mercury CLI]'), 'gitRulesText in src/engine/gitRules.ts should drop the PR line when getAttributionTexts (src/engine/attributionText.ts) returns no pr line')
writeFileSync(join(proofHome, 'settings.json'), JSON.stringify({ credit: { lines: { commit: 'Signed-off-by: Proof <proof@example.invalid>', pr: 'Made by Proof' } } }))
const custom = await fresh(repo)
check('custom credit lines land in the trailer example and the PR body', typeof custom.gitRules === 'string' && custom.gitRules.includes('Signed-off-by: Proof <proof@example.invalid>') && custom.gitRules.includes('Made by Proof'), custom.gitRules?.slice(-200) + ' | gitRulesText in src/engine/gitRules.ts should use the credit.lines.commit and credit.lines.pr texts from getAttributionTexts (src/engine/attributionText.ts)')
writeFileSync(join(proofHome, 'settings.json'), JSON.stringify({ credit: { lines: { commit: 'Signed-off-by: Proof <proof@example.invalid>' } } }))
const commitOnly = await fresh(repo)
check('an unset member follows credit.mercury: a commit line of your own alone adds no PR line', typeof commitOnly.gitRules === 'string' && commitOnly.gitRules.includes('Signed-off-by: Proof <proof@example.invalid>') && !commitOnly.gitRules.includes('Generated with [Mercury CLI]') && commitOnly.gitRules.includes('a heredoc too, and the user gets'), (commitOnly.gitRules ?? '').slice(-200) + ' | getAttributionTexts (src/engine/attributionText.ts) gives an unset credit.lines member Mercury\'s line only when credit.mercury is true')
writeFileSync(join(proofHome, 'settings.json'), JSON.stringify({ credit: { mercury: true, lines: { commit: '' } } }))
const emptyCommit = await fresh(repo)
check('an empty member omits its line even with credit.mercury true, and the other member keeps Mercury\'s', typeof emptyCommit.gitRules === 'string' && !emptyCommit.gitRules.includes('Co-Authored-By') && emptyCommit.gitRules.includes('Generated with [Mercury CLI](https://mercury-cli.ai)'), (emptyCommit.gitRules ?? '').slice(-200) + ' | getAttributionTexts (src/engine/attributionText.ts): a credit.lines member that is set is used as written, an empty string adding no line')

for (const dir of [SCRATCH, proofHome]) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    continue
  }
}
console.log(`\n${failures === 0 ? `ALL GREEN (${checks} checks)` : `${failures} FAILURE(S) of ${checks}`}`)
process.exit(failures === 0 ? 0 : 1)
