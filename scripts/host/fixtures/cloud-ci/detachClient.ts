import assert from 'node:assert/strict'
import { openRunnerLease, readRunnerRecord, runnerSpec } from '../../../../src/models/hosting/compute/lease.js'
import { hostRunner } from '../../../../src/models/hosting/ssh.js'

const owner = new AbortController()
const lease = await openRunnerLease(runnerSpec('box:proof', { maxMs: 60_000, idleMs: 30_000 }), hostRunner, owner.signal)
await lease.active(async () => {
  lease.detach(); lease.detach(); owner.abort()
  await lease.release('failed')
  assert.equal(lease.signal.aborted, false)
})
await lease.release('completed')
assert.equal(readRunnerRecord(lease.id).status, 'running'); process.stdout.write(lease.id)
