#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

const HOME = realpathSync(mkdtempSync(join(tmpdir(), 'clean-hands-home-')))
const REPO = realpathSync(mkdtempSync(join(tmpdir(), 'clean-hands-repo-')))
process.env.MERCURY_CONFIG_DIR = HOME
process.env.NODE_ENV = 'test'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

execFileSync('git', ['init', '-q'], { cwd: REPO })
writeFileSync(join(REPO, 'a.txt'), 'tracked\n')
execFileSync('git', ['add', '.'], { cwd: REPO })
execFileSync('git', ['-c', 'user.email=p@p', '-c', 'user.name=proof', 'commit', '-q', '-m', 'seed'], { cwd: REPO })
process.chdir(REPO)

const { getIsClean } = await import('../../src/platform/git/git.ts')

let failures = 0
const WHERE_TO_LOOK = 'to fix: getIsClean runs probeClean in src/platform/git/git.ts, which parses git status --porcelain and must skip only paths under the project dir health/ folder while counting every other untracked file'
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ' — ' + detail : ''}${cond ? '' : ' — ' + WHERE_TO_LOOK}`)
  if (!cond) failures++
}

check('a clean repo reads clean', await getIsClean(), 'baseline')

mkdirSync(join(REPO, '.mercury', 'health'), { recursive: true })
writeFileSync(join(REPO, '.mercury', 'health', 'last-cert.json'), '{}')
check('/health exhaust alone still reads CLEAN (FC-070)', await getIsClean())

writeFileSync(join(REPO, 'real-work.txt'), 'untracked work\n')
check('real untracked work still reads dirty', (await getIsClean()) === false)


rmSync(HOME, { recursive: true, force: true })
removeScratch(REPO)
if (failures > 0) {
  console.error(`\nprove-cert-clean-hands: ${failures} FAILURE(S)`)
  process.exit(1)
}
console.log('\nprove-cert-clean-hands: all green')
