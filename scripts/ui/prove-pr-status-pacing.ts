#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

const FIX =
  'the rules are prStatusPacing in src/screen/composer/usePrStatus.ts (one ask a minute and "off after one slow answer", held outside the footer so a footer that comes back asks nothing, and the answer kept with the place it was asked for) and branchIsOnARemote and headPlace in src/platform/git/gitFilesystem.ts (gh is asked only for a branch a remote has; a place is the repository and what HEAD names)'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'pr-status-pacing-')))
const home = join(scratch, 'home')
const project = join(scratch, 'project')
const remote = join(scratch, 'remote.git')
const bin = join(scratch, 'bin')
const ghLog = join(scratch, 'gh.log')
let fail = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  ${cond ? '✓' : '✗'} ${label}${cond ? '' : ` — ${detail} — ${FIX}`}`)
  if (!cond) fail = 1
}

try {
  for (const dir of [home, bin]) mkdirSync(dir, { recursive: true })
  const stand = join(bin, 'gh.mjs')
  writeFileSync(
    stand,
    `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(ghLog)}, process.argv.slice(2).join(' ') + '\\n')\nprocess.stdout.write(JSON.stringify({ number: 7, url: 'https://example.invalid/pull/7', reviewDecision: '', isDraft: false, headRefName: 'pushed', state: 'OPEN' }))\n`,
  )
  if (process.platform === 'win32') writeFileSync(join(bin, 'gh.cmd'), `@"${process.execPath}" "${stand}" %*\r\n`)
  else {
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${stand}" "$@"\n`)
    chmodSync(join(bin, 'gh'), 0o755)
  }
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(scratch, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'proof',
    GIT_AUTHOR_EMAIL: 'proof@example.invalid',
    GIT_COMMITTER_NAME: 'proof',
    GIT_COMMITTER_EMAIL: 'proof@example.invalid',
  }
  writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '')
  const git = (cwd: string, ...args: string[]): void => {
    execFileSync('git', args, { cwd, env: gitEnv, stdio: ['ignore', 'ignore', 'inherit'] })
  }
  git(scratch, 'init', '-q', '--bare', remote)
  git(scratch, 'init', '-q', '-b', 'main', project)
  git(project, 'commit', '-q', '--allow-empty', '-m', 'first')
  git(project, 'remote', 'add', 'origin', remote)
  git(project, 'push', '-q', 'origin', 'main')
  git(project, 'checkout', '-q', '-b', 'pushed')
  git(project, 'push', '-q', 'origin', 'pushed')

  process.env.HOME = scratch
  process.env.USERPROFILE = scratch
  process.env.MERCURY_CONFIG_DIR = home
  process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`
  process.chdir(project)
  const { fetchPrStatus } = await import('../../src/platform/git/ghPrStatus.ts')
  const { headPlace, regroundGitWatch } = await import('../../src/platform/git/gitFilesystem.ts')
  const { prStatusPacing, PR_STATUS_POLL_MS, PR_STATUS_SLOW_MS, PR_STATUS_IDLE_STOP_MS } = await import('../../src/screen/composer/usePrStatus.ts')
  const asked = (): number => (existsSync(ghLog) ? readFileSync(ghLog, 'utf8').split('\n').filter(line => line !== '').length : 0)
  const at = async (...checkout: string[]): Promise<number | null> => {
    git(project, ...checkout)
    regroundGitWatch()
    return (await fetchPrStatus())?.number ?? null
  }

  const loose = await fetchPrStatus()
  const packed = await at('pack-refs', '--all')
  const tracking = await at('checkout', '-q', '-b', 'other-name', '--track', 'origin/pushed')
  check(
    'gh is asked for a branch a remote has: pushed under its name, the same once the refs are packed, and one that only tracks a remote branch',
    asked() === 3 && loose?.number === 7 && packed === 7 && tracking === 7,
    JSON.stringify({ asked: asked(), loose, packed, tracking }),
  )
  const neverPushed = await at('checkout', '-q', '--no-track', '-b', 'never-pushed', 'main')
  check('gh is not asked for a branch no remote has', asked() === 3 && neverPushed === null, JSON.stringify({ asked: asked(), neverPushed }))
  const detached = await at('checkout', '-q', '--detach')
  check('gh is not asked on a detached HEAD', asked() === 3 && detached === null, JSON.stringify({ asked: asked(), detached }))
  const places: string[] = [await headPlace()]
  for (const branch of ['pushed', 'other-name', 'pushed']) {
    git(project, 'checkout', '-q', branch)
    places.push(await headPlace())
  }
  const [onNoBranch, onPushed, onOther, onPushedAgain] = places as [string, string, string, string]
  check(
    'the place an answer is kept with is the repository and what HEAD names: two branches are two places, the same branch is the same place again, a detached HEAD is neither',
    onPushed !== onOther && onPushed === onPushedAgain && onNoBranch !== onPushed && onNoBranch !== onOther && new Set(places.map(place => place.split('\n')[0])).size === 1 && asked() === 3,
    JSON.stringify({ places, asked: asked() }),
  )

  let clock = 1_000_000
  let interaction = clock
  let took = 50
  let asks = 0
  let place = 'one\nrefs/heads/alpha'
  let whileAsked = (): void | Promise<void> => {}
  const pulls: Record<string, number> = { 'one\nrefs/heads/alpha': 7, 'one\nrefs/heads/beta': 8, 'two\nrefs/heads/beta': 9 }
  const world = (): ReturnType<typeof prStatusPacing> =>
    prStatusPacing(
      async () => {
        asks++
        clock += took
        const number = pulls[place]
        await whileAsked()
        return number === undefined ? null : { number, url: `https://example.invalid/pull/${number}`, reviewState: 'pending' as const }
      },
      () => clock,
      () => interaction,
      async () => place,
    )

  const pacing = world()
  let heard = 0
  const leave = pacing.follow(() => heard++)
  await pacing.arrive()
  const firstWait = pacing.wait()
  await pacing.ask()
  check('the first footer asks at once and is told the answer', firstWait === 0 && asks === 1 && heard === 1 && pacing.status().number === 7, JSON.stringify({ firstWait, asks, heard, status: pacing.status() }))

  leave()
  clock += 20_000
  await pacing.arrive()
  const backWait = pacing.wait()
  const backStatus = pacing.status().number
  await pacing.ask()
  check(
    'a footer that comes back inside the minute (after a card, or narrow and wide again) has the answer at once, waits out the rest of the minute and asks nothing',
    backWait === PR_STATUS_POLL_MS - 20_000 - took && backStatus === 7 && asks === 1,
    JSON.stringify({ backWait, backStatus, asks }),
  )

  clock += backWait ?? 0
  const dueWait = pacing.wait()
  await pacing.ask()
  check('when the minute is over it asks once more', dueWait === 0 && asks === 2, JSON.stringify({ dueWait, asks }))

  took = PR_STATUS_SLOW_MS + 1
  clock += PR_STATUS_POLL_MS
  const goesOn = await pacing.ask()
  clock += PR_STATUS_POLL_MS
  const offWait = pacing.wait()
  await pacing.ask()
  check('one answer slower than the limit turns it off for every later footer', goesOn === false && offWait === null && asks === 3, JSON.stringify({ goesOn, offWait, asks }))

  took = 50
  asks = 0
  const idle = world()
  clock += PR_STATUS_IDLE_STOP_MS
  const idleGoesOn = await idle.ask()
  const idleAsks = asks
  interaction = clock
  const wokenGoesOn = await idle.ask()
  check('after an hour without a key it asks nothing and stops, and the next key lets it ask again', idleGoesOn === false && idleAsks === 0 && wokenGoesOn === true && asks === 1, JSON.stringify({ idleGoesOn, idleAsks, wokenGoesOn, asks }))

  asks = 0
  const moved = world()
  let told = 0
  moved.follow(() => told++)
  await moved.arrive()
  await moved.ask()
  const onAlpha = moved.status().number
  clock += 5_000
  place = 'one\nrefs/heads/beta'
  await moved.arrive()
  const atBeta = { shown: moved.status().number, wait: moved.wait(), told }
  await moved.ask()
  const onBeta = moved.status().number
  clock += 5_000
  place = 'two\nrefs/heads/beta'
  await moved.arrive()
  const atTwo = { shown: moved.status().number, wait: moved.wait() }
  await moved.ask()
  const inTwo = moved.status().number
  check(
    'a footer that comes back on another branch, or on the same branch of another repository, is shown nothing and told so, asks at once and is given the answer of that place',
    onAlpha === 7 && atBeta.shown === null && atBeta.wait === 0 && atBeta.told === 2 && onBeta === 8 && atTwo.shown === null && atTwo.wait === 0 && inTwo === 9 && asks === 3,
    JSON.stringify({ onAlpha, atBeta, onBeta, atTwo, inTwo, asks }),
  )

  clock += 5_000
  place = 'one\nrefs/heads/alpha'
  whileAsked = () => {
    place = 'one\nrefs/heads/beta'
  }
  await moved.ask()
  whileAsked = () => {}
  const late = { shown: moved.status().number, wait: moved.wait() }
  await moved.ask()
  check(
    'an answer that comes back after the branch changed is not shown, and the branch it changed to is asked at once',
    late.shown === null && late.wait === 0 && moved.status().number === 8 && asks === 5,
    JSON.stringify({ late, shownAfter: moved.status().number, asks }),
  )

  asks = 0
  clock += PR_STATUS_POLL_MS
  place = 'one\nrefs/heads/alpha'
  const busy = world()
  let wake = 0
  busy.follow(() => wake++)
  let answer = (): void => {}
  whileAsked = () => (asks === 1 ? new Promise<void>(resolve => (answer = resolve)) : undefined)
  await busy.arrive()
  const first = busy.ask()
  const waits: Array<number | null> = []
  for (let arrival = 0; arrival < 10; arrival++) {
    place = `one\nrefs/heads/branch-${arrival}`
    pulls[place] = 100 + arrival
    await busy.arrive()
    waits.push(busy.wait())
    await busy.ask()
  }
  const whileOneFlew = { asks, shown: busy.status().number }
  whileAsked = () => {}
  const wokenBefore = wake
  answer()
  await first
  const landed = { shown: busy.status().number, wait: busy.wait(), woken: wake - wokenBefore }
  await busy.ask()
  check(
    'ten arrivals on ten branches while one gh is in flight start no second one; when it returns its answer is not shown and the footers are woken, and one gh is started for the branch arrived at last, none for the nine left before',
    whileOneFlew.asks === 1 && whileOneFlew.shown === null && waits.every(wait => wait !== null && wait > 0) && landed.shown === null && landed.wait === 0 && landed.woken === 1 && asks === 2 && busy.status().number === 109,
    JSON.stringify({ whileOneFlew, waits, landed, asks, shownAfter: busy.status().number }),
  )
} finally {
  process.chdir(tmpdir())
  removeScratch(scratch)
}

process.exit(fail)
