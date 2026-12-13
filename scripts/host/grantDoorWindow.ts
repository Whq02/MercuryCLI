import { createInterface } from 'node:readline'
import { ciGrantOf, grantCi } from '../../src/commands/cloud/grant.ts'
import { daemonControlRpc } from '../../src/daemon/control/controlSocket.ts'
import { loadSavedCiProfile, prepareProjectCiSkill } from '../../src/integrations/skills/cloudCiSkill.ts'

const [repo, session, daemonSock, logDir, runs] = process.argv.slice(2) as [string, string, string, string, string]
const host = (await daemonControlRpc({ op: 'ping' }, { path: daemonSock, knowHost: true, timeoutMs: 10_000 })).answeredBy
if (host === undefined) throw new Error(`the system did not name the stand-in daemon at ${daemonSock}`)
await prepareProjectCiSkill(repo, { save: true })
const saved = loadSavedCiProfile(repo)
if (saved === undefined) throw new Error(`no CI profile was saved in ${repo}`)
let starts = 0
await grantCi({ host, session, repo, logDir, digest: saved.digest, target: 'box:proof', maxSeconds: saved.profile.limits.maxSeconds, maxShards: 1, runs: Number(runs), runsLeft: Number(runs) }, async (_args, io) => {
  starts += 1
  io.write(JSON.stringify({ type: 'lease', runner: `run-${starts}`, vendor: 'box', expiresAt: new Date().toISOString() }))
  return 0
})
process.stdout.write('ready\n')
for await (const _asked of createInterface({ input: process.stdin })) process.stdout.write(`${JSON.stringify({ starts, runsLeft: ciGrantOf(session)?.runsLeft ?? null })}\n`)
process.exit(0)
