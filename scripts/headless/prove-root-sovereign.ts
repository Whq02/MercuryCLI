#!/usr/bin/env bun
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureCli, withLiveRunner } from '../lib/builtProduct.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const notice = 'Running as root in sovereign mode: the agent can change any file on this machine without asking.'
const answer = 'The root turn answered.'
const scratch = mkdtempSync(join(tmpdir(), 'root-sovereign-'))
const asUid = (uid: number): string => {
  const preload = join(scratch, `uid-${uid}.cjs`)
  writeFileSync(preload, `process.getuid = () => ${uid}\n`)
  return `--require ${preload}`
}
let failures = 0
const check = (label: string, ok: boolean, detail: string): void => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : `: ${detail}`}`)
  if (!ok) failures++
}

try {
  const switches = ['flow', 'sovereign', 'default', 'sovereign'] as const
  const switching = withLiveRunner(
    async runner => {
      const landed = []
      for (const mode of switches) landed.push((await runner.request('session/set_mode', { mode })).mode)
      return { landed, stderr: runner.stderr() }
    },
    { argv: ['--sovereign'], env: { NODE_OPTIONS: asUid(0) } },
  )
  const runs = await Promise.all(
    ([
      [0, ['--sovereign'], 1],
      [1000, ['--sovereign'], 0],
      [0, [], 0],
    ] as const).map(async ([uid, flags, notices]) => ({ uid, flags, notices, ran: await fixtureCli([{ kind: 'text', text: answer }], ['run', ...flags, 'say it'], { env: { NODE_OPTIONS: asUid(uid) } }) })),
  )
  for (const { uid, flags, notices, ran } of runs) {
    const said = ran.stderr.split(notice).length - 1
    check(
      `a run as uid ${uid}${flags.length > 0 ? ' launched with --sovereign' : ' in the default mode'} answers and says the root notice ${notices === 1 ? 'once, on stderr' : 'nowhere'}`,
      ran.status === 0 && ran.stdout.includes(answer) && said === notices && !ran.stdout.includes(notice),
      `exit ${ran.status}, notice said ${said} time(s), stdout ${JSON.stringify(ran.stdout.slice(-200))}, stderr ${JSON.stringify(ran.stderr.slice(-300))} - noteRootSovereign in src/permissions/rules/rootNotice.ts prints the notice to stderr once, only for uid 0 in sovereign mode, and the run goes on`,
    )
  }
  const switched = await switching
  const said = switched.stderr.split(notice).length - 1
  check('a session as uid 0 that leaves sovereign mode and comes back to it twice says the root notice once', switched.landed.join() === switches.join() && said === 1, `modes landed ${switched.landed.join(', ')}, notice said ${said} time(s), stderr ${JSON.stringify(switched.stderr.slice(-300))}`)
} finally {
  removeScratch(scratch)
}
process.exit(failures === 0 ? 0 : 1)
