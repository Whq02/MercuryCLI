#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { stageInstall } from '../lib/stagedInstall.ts'
import { skipProof } from '../lib/captureDriver.ts'

if (process.platform === 'win32') {
  skipProof('install-report-and-removal', 'the staged release archive is the POSIX one; the Windows install is walked by hand')
}

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'report-')))
const archive = stageInstall('release', join(SCRATCH, 'archive'))
const launcher = join(dirname(archive.bundle), 'mercury')
const VERSION = basename(dirname(archive.bundle))
const home = join(SCRATCH, 'home')
mkdirSync(home)
const mercuryHome = join(home, '.mercury')
const versions = join(mercuryHome, 'versions')

const run = (command: string, args: string[]): { status: number | null; stdout: string; stderr: string } =>
  spawnSync(command, args, { env: { ...archive.env, HOME: home, PATH: '/usr/bin:/bin', SHELL: '/bin/zsh' }, encoding: 'utf8', timeout: 180_000 })

let failures = 0
const check = (label: string, ok: boolean, detail: string, fix: string): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${fix}`}`)
}

console.log('============================================================')
console.log(' what mercury install says of the Mercury home, and what its removal leaves there')
console.log('============================================================')
try {
  const made = run(launcher, ['install', '--allow-unsigned'])
  const own = existsSync(mercuryHome) ? readdirSync(mercuryHome).filter(name => name !== 'versions') : []
  check(
    'an install into a home never used writes its own files there, and its report does not call that home untouched: it says the settings and sessions are as they were',
    made.status === 0 && own.length > 0 && !made.stdout.includes('not touched') && made.stdout.includes('your settings and sessions live in your Mercury home; this install changed neither'),
    `exit ${made.status}; the install wrote ${own.join(', ') || 'nothing'} beside versions; its report ends: ${made.stdout.trim().split('\n').slice(-3).join(' | ')}`,
    'the report is built in installVerb in src/commands/verbs/installVerb.ts',
  )

  const marker = join(versions, `provenance-noted-${VERSION}.txt`)
  const first = run(nodeBinPath(), [join(versions, VERSION, 'verify-artifact.mjs'), '--launcher'])
  check(
    'the launcher\'s provenance step of an unsigned build (what a bare start in a terminal runs) says so once and keeps its marker beside the version pointer',
    first.status === 0 && first.stderr.includes('this installation is unsigned') && existsSync(marker),
    `exit ${first.status}: ${first.stdout.slice(-200)}${first.stderr.slice(-300)} · ${existsSync(versions) ? readdirSync(versions).join(', ') : 'no versions folder'}`,
    'the marker is written by recordProvenanceNotice in src/platform/update-channel/provenanceNotice.ts',
  )
  const gone = run(launcher, ['install', '--uninstall'])
  check(
    'mercury install --uninstall takes that marker with the versions: the folder is removed whole',
    gone.status === 0 && !existsSync(versions) && gone.stdout.includes(`removed: ${versions}`),
    `exit ${gone.status}; left in the versions folder: ${existsSync(versions) ? readdirSync(versions).join(', ') : 'nothing'}; it said: ${gone.stdout.trim().split('\n')[0] ?? ''}`,
    'what a removal owns is listed by layoutMembers in src/platform/update-channel/installLayout.ts',
  )

  run(launcher, ['install', '--allow-unsigned'])
  run(nodeBinPath(), [join(versions, VERSION, 'verify-artifact.mjs'), '--launcher'])
  const theUsers = ['provenance-noted-kept.txt', 'provenance-noted-mine.txt', 'provenance-noted-.txt']
  mkdirSync(join(versions, 'provenance-noted-kept.txt'))
  writeFileSync(join(versions, 'provenance-noted-kept.txt', 'keep.md'), 'kept\n')
  writeFileSync(join(versions, 'provenance-noted-mine.txt'), 'mine\n')
  writeFileSync(join(versions, 'provenance-noted-.txt'), 'mine too\n')
  const stood = existsSync(marker)
  const beside = run(launcher, ['install', '--uninstall'])
  const left = existsSync(versions) ? readdirSync(versions).sort() : []
  check(
    'only the launcher\'s own marker is the removal\'s: a file or a folder of the user\'s whose name merely begins the same way is left as found, and the report says so',
    stood && beside.status === 0 && JSON.stringify(left) === JSON.stringify([...theUsers].sort()) && existsSync(join(versions, 'provenance-noted-kept.txt', 'keep.md')) && beside.stdout.includes('(its other files were left as found)'),
    `the marker stood before: ${stood}; exit ${beside.status}; left: ${left.join(', ') || 'nothing'}; it said: ${beside.stdout.trim().split('\n')[0] ?? ''}`,
    'layoutMembers in src/platform/update-channel/installLayout.ts owns a regular file named provenance-noted-<a version>.txt and nothing else of that name',
  )
} finally {
  removeScratch(SCRATCH)
}

console.log(failures === 0 ? '\nprove-install-report-and-removal: ALL HOLD' : `\nprove-install-report-and-removal: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
