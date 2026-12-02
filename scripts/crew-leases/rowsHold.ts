import { Database } from 'bun:sqlite'

const [store, holdMs, lingerMs, leasedPath] = process.argv.slice(2)
const db = new Database(store!)
db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE')
console.log('holding')
await new Promise(resolve => setTimeout(resolve, Number(holdMs)))
if (leasedPath) {
  const record = { path: leasedPath, holder: { sessionId: '00000000-0000-4000-8000-0000000b0b0b', agentId: 'racer', pid: process.pid }, acquiredAt: new Date().toISOString(), epoch: 1 }
  db.prepare('INSERT OR REPLACE INTO leases (path, record) VALUES (?, ?)').run(leasedPath, JSON.stringify(record))
}
db.exec('COMMIT')
db.close()
await new Promise(resolve => setTimeout(resolve, Number(lingerMs)))
process.exit(0)
