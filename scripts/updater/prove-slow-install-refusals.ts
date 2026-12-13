#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { stageInstall } from '../lib/stagedInstall.ts'
import { skipProof } from '../lib/captureDriver.ts'

if (process.platform === 'win32') {
  skipProof('install-refusals', 'the staged release archive is the POSIX one; on Windows a version file or folder held open is walked with a packaged archive')
}

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'install-refusals-')))
const archive = stageInstall('release', join(SCRATCH, 'archive'))
const payload = dirname(archive.bundle)
const launcher = join(payload, 'mercury')
const VERSION = basename(payload)
const RESPIN = join(payload, 'respin.txt')
const HINT = 'performInstallTransaction and performRollback in src/platform/update-channel/updateService.ts turn a failed staging or pointer write into a refusal through stagingRefusal and pointerRefusal'

type Ran = { status: number | null; stdout: string; stderr: string }
const run = (home: string, command: string, args: string[], fault?: string): Ran =>
  spawnSync(command, args, { env: { ...archive.env, HOME: home, PATH: '/usr/bin:/bin', SHELL: '/bin/zsh', ...(fault === undefined ? {} : { MERCURY_UPDATE_FAULT: fault }) }, encoding: 'utf8', timeout: 180_000 })
const install = (home: string, fault?: string, json = false): Ran => run(home, launcher, ['install', '--allow-unsigned', ...(json ? ['--json'] : [])], fault)
const freshHome = (name: string): string => {
  const home = join(SCRATCH, name)
  mkdirSync(home)
  return home
}
const versionsOf = (home: string): string => join(home, '.mercury', 'versions')
const pointerOf = (home: string): string | null => (existsSync(join(versionsOf(home), 'current.txt')) ? readFileSync(join(versionsOf(home), 'current.txt'), 'utf8').trim() : null)
const crashed = (home: string, ran: Ran): boolean => ran.stderr.includes('COULD NOT START') || (existsSync(join(home, '.mercury', 'crashes')) && readdirSync(join(home, '.mercury', 'crashes')).length > 0)
const leftovers = (home: string): string[] => (existsSync(versionsOf(home)) ? readdirSync(versionsOf(home)).filter(name => name.startsWith('.staging-') || name.startsWith('.replaced-')) : [])
const parsed = (ran: Ran): Record<string, unknown> | null => {
  try {
    return JSON.parse(ran.stdout) as Record<string, unknown>
  } catch {
    return null
  }
}
const said = (ran: Ran): string => `exit ${ran.status}: ${ran.stderr.trim().split('\n').slice(-4).join(' | ')}`

let failures = 0
const check = (label: string, ok: boolean, detail: string): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} · ${HINT}`}`)
}
const section = (title: string): void => console.log('\n' + '─'.repeat(76) + '\n' + title)

try {
  section('§1 an install whose version pointer cannot be written refuses in words, as an update does, and the next install completes')
  {
    const home = freshHome('pointer')
    const ran = install(home, 'pointer-write-current')
    check('it ends 1 with the refusal at the pointer, says the active installation is unchanged and names `mercury install` to run again', ran.status === 1 && ran.stderr.includes('install refused at pointer: pointer selection failed: injected pointer-write-current failure') && ran.stderr.includes('the active installation is unchanged; rerun `mercury install`'), said(ran))
    check('it is no crash: no "could not start" and no crash report in the Mercury home', !crashed(home, ran), said(ran))
    check('the version pointer is not written', pointerOf(home) === null, `current.txt reads ${pointerOf(home)}`)
    const asJson = parsed(install(home, 'pointer-write-current', true))
    check('with --json the refusal is one JSON object naming the pointer stage', asJson?.mode === 'install' && asJson.state === 'refused' && asJson.stage === 'pointer', JSON.stringify(asJson))
    const again = install(home)
    check('the install run again completes and points at the version', again.status === 0 && pointerOf(home) === VERSION, said(again))
  }

  section('§2 an install whose new version cannot be put in place, as a file held open refuses it, names the stage and the step to take')
  {
    const home = freshHome('held')
    const ran = install(home, 'promote-rename')
    check('it ends 1 with the refusal at staging', ran.status === 1 && ran.stderr.includes('install refused at staging: staging into the versions directory failed: promote rename failed (injected promote-rename failure)'), said(ran))
    check('it names `mercury install` to run again, never `mercury update`, and does not send the person to free disk space for a file held open', ran.stderr.includes('rerun `mercury install`') && !ran.stderr.includes('mercury update') && !ran.stderr.includes('free disk space'), said(ran))
    check('where no version stood it claims no working copy restored, and leaves no staging folder', !ran.stderr.includes('working copy was restored') && leftovers(home).length === 0 && pointerOf(home) === null, `${said(ran)} · left ${leftovers(home).join(', ')}`)
  }

  section('§3 the same version from another build: the build in place stays whole when the new one cannot take its place')
  {
    const home = freshHome('respin')
    const first = install(home)
    const inPlace = join(versionsOf(home), VERSION)
    check('the first build is installed', first.status === 0 && pointerOf(home) === VERSION && existsSync(join(inPlace, 'mercury.mjs')), said(first))
    writeFileSync(RESPIN, 'another build of the same version\n')
    try {
      const aside = install(home, 'displace-rename')
      check('when the build in place cannot be moved aside the install refuses at staging, names `mercury install` and not disk space', aside.status === 1 && aside.stderr.includes('install refused at staging: staging into the versions directory failed: injected displace-rename failure') && aside.stderr.includes('rerun `mercury install`') && !aside.stderr.includes('free disk space'), said(aside))
      check('and the build in place is the first one, still pointed at, with no staging folder left', !existsSync(join(inPlace, 'respin.txt')) && existsSync(join(inPlace, 'mercury.mjs')) && pointerOf(home) === VERSION && leftovers(home).length === 0, `respin ${existsSync(join(inPlace, 'respin.txt'))} · pointer ${pointerOf(home)} · left ${leftovers(home).join(', ')}`)
      const put = install(home, 'promote-rename')
      check('when the new build cannot be put in place after the first was moved aside, the first is put back and the refusal says so', put.status === 1 && put.stderr.includes('the previous working copy was restored') && put.stderr.includes('rerun `mercury install`') && !put.stderr.includes('mercury update'), said(put))
      check('and the first build stands whole and pointed at again', !existsSync(join(inPlace, 'respin.txt')) && existsSync(join(inPlace, 'mercury.mjs')) && pointerOf(home) === VERSION && leftovers(home).length === 0, `respin ${existsSync(join(inPlace, 'respin.txt'))} · pointer ${pointerOf(home)} · left ${leftovers(home).join(', ')}`)
    } finally {
      rmSync(RESPIN, { force: true })
    }
  }

  section('§4 a rollback whose version pointer cannot be written refuses in words')
  {
    const home = freshHome('rollback')
    const first = install(home)
    writeFileSync(join(versionsOf(home), 'previous.txt'), `${VERSION}\n`)
    const ran = run(home, join(versionsOf(home), VERSION, 'mercury'), ['update', '--rollback'], 'pointer-write-current')
    check('it ends 1 with "rollback refused", the pointer named, and `mercury update --rollback` to run again', first.status === 0 && ran.status === 1 && ran.stderr.includes('rollback refused: pointer selection failed: injected pointer-write-current failure') && ran.stderr.includes('rerun `mercury update --rollback`'), said(ran))
    check('it is no crash', !crashed(home, ran), said(ran))
  }
} finally {
  removeScratch(SCRATCH)
}

console.log(failures === 0 ? '\nprove-install-refusals: ALL HOLD' : `\nprove-install-refusals: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
