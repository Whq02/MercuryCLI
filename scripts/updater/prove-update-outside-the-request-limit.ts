#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { IS_WIN, hostAssetName, makeFixtures, makePayload, spawnFixtureReleaseServer } from './journeyFixtures.ts'

const ROOT = join(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist', 'mercury.mjs')
if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — run bun run build.ts before the proof')
  process.exit(1)
}

const OLD = '9.9.0'
const NEW = '9.9.1'
const ASSET = hostAssetName(NEW)
const SCRATCH = mkdtempSync(join(tmpdir(), 'limit-'))
const home = join(SCRATCH, 'home')
const versionsDir = join(SCRATCH, 'versions')
const ABSENT_GH = JSON.stringify([join(SCRATCH, 'absent', 'gh')])
mkdirSync(join(home, '.mercury'), { recursive: true })
;(globalThis as Record<string, unknown>).MACRO = { VERSION: OLD }

const { keyIdOf, signArchive } = await import('../../src/platform/update-channel/artifactSigning.js')
const { checkForUpdate, performUpdate } = await import('../../src/platform/update-channel/updateService.js')
const { runQuietUpdateCheck } = await import('../../src/platform/update-channel/quietUpdateNotice.js')

const pair = generateKeyPairSync('ed25519')
const publicKeySpkiB64 = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
const roster = [{ keyId: keyIdOf(publicKeySpkiB64), publicKeySpkiB64, label: 'the release key of this proof' }]
const released = makeFixtures(join(SCRATCH, 'fixtures'), 'released', [{ version: OLD, prerelease: false }, { version: NEW, prerelease: false }])
const archive = readFileSync(join(released, 'assets', `v${NEW}`, ASSET))
writeFileSync(
  join(released, 'assets', `v${NEW}`, `${ASSET}.sig`),
  JSON.stringify(signArchive(ASSET, createHash('sha256').update(archive).digest('hex'), pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString())),
)
const onlyPrereleases = makeFixtures(join(SCRATCH, 'fixtures'), 'only-prereleases', [{ version: `${NEW}-beta.1` }])

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — fix listChannelReleases, checkChannelAccess or latestFullRelease in src/platform/update-channel/channelTransport.ts (the newest full release is read from the repository's releases/latest redirect first, the REST listing or probe second)`}`)
}

function seedInstalled(version: string): void {
  rmSync(versionsDir, { recursive: true, force: true })
  makePayload(join(versionsDir, version), version)
  writeFileSync(join(versionsDir, 'current.txt'), `${version}\n`)
}

function mercury(args: string[], base: string): { code: number; all: string; json: Record<string, unknown> } {
  const ran = spawnSync('node', [DIST, ...args], {
    encoding: 'utf8',
    timeout: 180_000,
    env: {
      ...(IS_WIN ? process.env : {}),
      PATH: process.env.PATH ?? '',
      HOME: home,
      ...(IS_WIN ? { LOCALAPPDATA: join(home, 'AppData', 'Local') } : {}),
      ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
      MERCURY_CONFIG_DIR: join(home, '.mercury'),
      MERCURY_VERSIONS_DIR: versionsDir,
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_UPDATE_API_BASE_URL: base,
      MERCURY_GH_CMD: ABSENT_GH,
      CI: '1',
      TERM: 'dumb',
    },
  })
  const all = `${ran.stdout ?? ''}${ran.stderr ?? ''}`
  const json = args.includes('--json') && (ran.stdout ?? '').trim().startsWith('{') ? (JSON.parse(ran.stdout) as Record<string, unknown>) : {}
  return { code: ran.status ?? -1, all, json }
}

const requestsIn = (log: string): string[] =>
  existsSync(log)
    ? readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => line.split(' ').slice(0, 2).join(' '))
    : []
const spendsTheLimit = (request: string): boolean => request.startsWith('GET /repos/')

console.log('============================================================')
console.log(' the newest release is read outside GitHub\'s anonymous request limit')
console.log('============================================================')
try {
  console.log(`── the limit used up (every REST request answers 403), v${OLD} installed, v${NEW} released ──`)
  {
    const log = join(SCRATCH, 'used-up.log')
    const github = await spawnFixtureReleaseServer({ fixtures: released, log, rateLimit: true, rateResetSeconds: 540 })
    seedInstalled(OLD)
    const said = mercury(['update', '--check'], github.url)
    check('mercury update --check still names the newer release, read anonymously', said.code === 0 && said.all.includes(`update available: v${NEW} (installed: ${OLD})`) && said.all.includes('read anonymously'), said.all.slice(0, 400))
    const record = mercury(['update', '--check', '--json'], github.url).json
    const slug = String(record.channelRepo ?? '')
    check('the record names the release\'s own download address and its signature file', record.state === 'update-available' && record.assetUrl === `${github.url}/${slug}/releases/download/v${NEW}/${ASSET}` && (record.archiveSignature as { state?: string; name?: string } | undefined)?.name === `${ASSET}.sig`, JSON.stringify(record).slice(0, 400))
    const asked = requestsIn(log)
    check('the redirect of releases/latest was asked first, the REST listing second', asked[0] === `GET /${slug}/releases/latest` && asked[1] === `GET /repos/${slug}/releases?per_page=50`, asked.join(' | '))
    const beforeStatus = requestsIn(log).length
    const status = mercury(['update', '--status'], github.url)
    const statusAsked = requestsIn(log).slice(beforeStatus)
    check('mercury update --status agrees: channel access ok, read anonymously, by the redirect alone', status.code === 0 && status.all.includes('channel access:    ok (read anonymously — no sign-in needed)') && statusAsked.length === 1 && statusAsked[0] === `GET /${slug}/releases/latest`, `${status.all.split('\n').find(line => line.startsWith('channel access:')) ?? status.all.slice(0, 300)} · ${statusAsked.join(' | ')}`)
    if (IS_WIN) {
      console.log('  [SKIP] the update itself under the limit: the in-process update of this proof is the POSIX one')
      seedInstalled(NEW)
    } else {
      Object.assign(process.env, { MERCURY_UPDATE_API_BASE_URL: github.url, MERCURY_GH_CMD: ABSENT_GH })
      delete process.env.MERCURY_UPDATE_CHANNEL_REPO
      const updated = (await performUpdate({ versionsDir, binDir: join(SCRATCH, 'bin'), shimPath: join(SCRATCH, 'bin', 'mercury'), isWindows: false }, () => {}, { roster, allowUnsigned: true })) as { state: string; from?: string; to?: string; reason?: string }
      check(`mercury update installs it: ${OLD} → ${NEW}, the archive vouched for by its signature`, updated.state === 'updated' && updated.from === OLD && updated.to === NEW && readFileSync(join(versionsDir, 'current.txt'), 'utf8').trim() === NEW, JSON.stringify(updated).slice(0, 400))
    }
    const before = requestsIn(log).length
    const current = mercury(['update', '--check'], github.url)
    const spent = requestsIn(log).slice(before)
    check(`with v${NEW} installed the check reads current by ONE request, the redirect`, current.code === 0 && current.all.includes(`Mercury is current: ${NEW}`) && spent.length === 1 && spent[0] === `GET /${slug}/releases/latest`, `${current.all.slice(0, 300)} · ${spent.join(' | ')}`)
    await github.close()
  }

  console.log('── the limit not used up ──')
  {
    const log = join(SCRATCH, 'answering.log')
    const github = await spawnFixtureReleaseServer({ fixtures: released, log })
    seedInstalled(NEW)
    const current = mercury(['update', '--check'], github.url)
    check('a check of a current install spends none of the sixty requests an hour', current.code === 0 && current.all.includes(`Mercury is current: ${NEW}`) && !requestsIn(log).some(spendsTheLimit), `${current.all.slice(0, 300)} · ${requestsIn(log).join(' | ')}`)
    seedInstalled(OLD)
    const record = mercury(['update', '--check', '--json'], github.url).json
    check('a newer release is judged by its own listing, which here names no signature file: removed', record.state === 'update-available' && (record.archiveSignature as { state?: string } | undefined)?.state === 'removed' && requestsIn(log).some(spendsTheLimit), `${JSON.stringify(record).slice(0, 400)} · ${requestsIn(log).join(' | ')}`)
    const beforeStatus = requestsIn(log).length
    const status = mercury(['update', '--status'], github.url)
    check('mercury update --status spends none of the sixty either', status.code === 0 && status.all.includes('channel access:    ok (read anonymously — no sign-in needed)') && !requestsIn(log).slice(beforeStatus).some(spendsTheLimit), `${status.all.split('\n').find(line => line.startsWith('channel access:')) ?? status.all.slice(0, 300)} · ${requestsIn(log).slice(beforeStatus).join(' | ')}`)
    await github.close()
  }

  console.log('── a redirect that names no readable tag ──')
  {
    const github = await spawnFixtureReleaseServer({ fixtures: released, latestTag: '%E0%A4%A' })
    seedInstalled(OLD)
    const said = mercury(['update', '--check'], github.url)
    check('it is no answer: the listing judges as before', said.code === 0 && said.all.includes(`update available: v${NEW} (installed: ${OLD})`), said.all.slice(0, 400))
    await github.close()
  }

  console.log('── releases/latest never answers and the listing does ──')
  {
    const github = await spawnFixtureReleaseServer({ fixtures: released, latestNeverAnswers: true })
    seedInstalled(OLD)
    const began = Date.now()
    const said = mercury(['update', '--check'], github.url)
    const took = Date.now() - began
    check('mercury update --check leaves that page after its own short bound and answers from the listing, inside 20 s', said.code === 0 && said.all.includes(`update available: v${NEW} (installed: ${OLD})`) && took < 20_000, `${took} ms · ${said.all.slice(0, 300)}`)
    Object.assign(process.env, { MERCURY_UPDATE_API_BASE_URL: github.url, MERCURY_GH_CMD: ABSENT_GH })
    delete process.env.MERCURY_UPDATE_CHANNEL_REPO
    const told: string[] = []
    const noticed = await runQuietUpdateCheck({
      check: () => checkForUpdate({ versionsDir, binDir: join(SCRATCH, 'bin'), shimPath: join(SCRATCH, 'bin', 'mercury'), isWindows: IS_WIN }, () => {}),
      readCache: () => null,
      writeCache: () => {},
      notify: text => told.push(text),
      now: Date.now,
      runningVersion: OLD,
      installedVersion: OLD,
    })
    check('the once-a-day notice still tells of the update inside its own bound', noticed === 'notified' && told.join() === `v${NEW} available — mercury update`, `${noticed} · ${told.join(' | ')}`)
    await github.close()
  }

  console.log('── the limit used up and no full release to read by the redirect ──')
  {
    const github = await spawnFixtureReleaseServer({ fixtures: onlyPrereleases, rateLimit: true, rateResetSeconds: 540 })
    seedInstalled(OLD)
    const said = mercury(['update', '--check'], github.url)
    check('the limit\'s own sentence stands, with its reset in minutes', said.code === 1 && said.all.includes('anonymous request limit') && said.all.includes('resets in 9 minutes'), said.all.slice(0, 400))
    const status = mercury(['update', '--status'], github.url)
    check('and mercury update --status names the same state as the check: rate-limited', status.code === 0 && status.all.includes('channel access:    rate-limited') && status.all.includes('resets in 9 minutes'), status.all.split('\n').find(line => line.startsWith('channel access:')) ?? status.all.slice(0, 300))
    seedInstalled(`${OLD}-beta.1`)
    const logOfBeta = join(SCRATCH, 'beta.log')
    const answering = await spawnFixtureReleaseServer({ fixtures: released, log: logOfBeta })
    const beta = mercury(['update', '--status'], answering.url)
    check('an install of a pre-release is not answered by the page of full releases: its status asks the REST probe as before', beta.code === 0 && beta.all.includes('channel access:    ok (read anonymously — no sign-in needed)') && requestsIn(logOfBeta).length === 1 && spendsTheLimit(requestsIn(logOfBeta)[0] ?? ''), `${beta.all.split('\n').find(line => line.startsWith('channel access:')) ?? beta.all.slice(0, 300)} · ${requestsIn(logOfBeta).join(' | ')}`)
    await answering.close()
    await github.close()
  }
} finally {
  removeScratch(SCRATCH)
}

console.log(failures === 0 ? '\nprove-update-outside-the-request-limit: ALL HOLD' : `\nprove-update-outside-the-request-limit: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
