import { createInterface } from 'node:readline'
import { CiBudget } from '../../src/models/hosting/compute/ciBudget.ts'
import { ciGrantOf, grantCi, grantCiBudget, withdrawCiBudget } from '../../src/commands/cloud/grant.ts'
import { daemonControlRpc } from '../../src/daemon/control/controlSocket.ts'
import { loadSavedCiProfile, prepareProjectCiSkill } from '../../src/integrations/skills/cloudCiSkill.ts'

const [repo, session, daemonSock, logDir, runs] = process.argv.slice(2) as [string, string, string, string, string]
const host = (await daemonControlRpc({ op: 'ping' }, { path: daemonSock, knowHost: true, timeoutMs: 10_000 })).answeredBy
if (host === undefined) throw new Error(`the system did not name the stand-in daemon at ${daemonSock}`)
await prepareProjectCiSkill(repo, { save: true })
const saved = loadSavedCiProfile(repo)
if (saved === undefined) throw new Error(`no CI profile was saved in ${repo}`)
let starts = 0
const grant = { host, session, repo, logDir }
const modal = new CiBudget('modal', 1)
let waiting: (() => void) | undefined
const start: Parameters<typeof grantCi>[1] = async (args, io) => {
  if (io.budget) {
    const hold = io.budget.reserve({ vendor: 'modal', pricePerHour: 0.75, seconds: 3600, networkUsd: 0 })
    starts++
    if (args.at(-1) === 'hold until stopped') {
      process.stdout.write('holding\n')
      await new Promise<void>(resolve => {
        waiting = resolve
        io.signal.addEventListener('abort', () => { io.print('cancelled'); resolve() }, { once: true })
      })
    }
    await hold.stopped(120_000)
    return io.signal.aborted ? 1 : 0
  }
  starts += 1
  io.write(JSON.stringify({ type: 'lease', runner: `run-${starts}`, vendor: 'box', expiresAt: new Date().toISOString() }))
  return 0
}
await grantCi({ ...grant, digest: saved.digest, target: 'box:proof', maxSeconds: saved.profile.limits.maxSeconds, maxShards: 1, runs: Number(runs), runsLeft: Number(runs) }, start)
process.stdout.write('ready\n')
for await (const asked of createInterface({ input: process.stdin })) {
  if (asked === 'budget') {
    await grantCiBudget(grant, modal, start)
    process.stdout.write('budget\n')
  } else if (asked === 'take') {
    await withdrawCiBudget(session, modal)
    process.stdout.write('taken\n')
  } else if (asked === 'finish') waiting?.()
  else process.stdout.write(`${JSON.stringify({ starts, runsLeft: ciGrantOf(session)?.runsLeft ?? null })}\n`)
}
process.exit(0)
