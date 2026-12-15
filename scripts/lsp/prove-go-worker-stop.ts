import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLSPClient } from '../../src/integrations/lsp/LSPClient.ts'
import { createLSPServerInstance } from '../../src/integrations/lsp/LSPServerInstance.ts'
import { withSnapshotCommand } from '../../src/integrations/lsp/confinedCodeAction.ts'
import { GoSnapshot } from '../../src/integrations/lsp/goSnapshot.ts'
import { buildInitializeParams } from '../../src/integrations/lsp/server-instance/initializeParams.ts'
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'
import { getInMemoryErrors } from '../../src/platform/logs/errorLog.ts'
import { pidAlive } from '../../src/platform/processes/pidAlive.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { processesStandingIn } from '../lib/processFolder.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'

const node = nodeBinPath()
const root = mkdtempSync(join(tmpdir(), 'go-stop-'))
const worker = join(root, 'worker.cjs')
const shutdown = join(root, 'shutdown')
const name = 'catalogue:gopls'
const env = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, HOME: root, USERPROFILE: root, MERCURY_CONFIG_DIR: root }
const crashes = () => getInMemoryErrors().filter(entry => entry.error.includes(name)).map(entry => entry.error.split('\n')[0])

try {
  writeFileSync(worker, [
    'const rpc = require(' + JSON.stringify(require.resolve('vscode-jsonrpc/node')) + ')',
    'const server = rpc.createMessageConnection(new rpc.StreamMessageReader(process.stdin), new rpc.StreamMessageWriter(process.stdout))',
    "server.onRequest('initialize', () => ({ capabilities: {} }))",
    "server.onRequest('ping', () => ({ state: 'ready', pid: process.pid }))",
    "server.onRequest('child', () => require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { stdio: 'ignore' }).pid)",
    "server.onRequest('shutdown', () => { require('node:fs').writeFileSync(process.argv[2], 'shutdown'); return null })",
    "server.onNotification('exit', () => process.exit(0))",
    "server.onNotification('crash', () => process.exit(19))",
    'server.listen()',
  ].join('\n'))
  const source = { path: join(root, 'main.go'), text: 'package main\n' }
  writeFileSync(source.path, source.text)
  writeFileSync(join(root, 'go.mod'), 'module example.com/stop\n\ngo 1.22\n')
  const server = createLSPServerInstance(name, { command: node, args: [worker, shutdown], extensionToLanguage: { '.go': 'go' }, transport: 'stdio', scope: 'dynamic', source: 'proof' })
  await withFrozenEnv(env, async () => {
    const snapshot = await GoSnapshot.copy(source, () => undefined, 'off')
    try {
      const workers = await withSnapshotCommand(server, snapshot, undefined, async connection => {
        const reply = await connection.request<{ state: string; pid: number }>('ping', {})
        assert.equal(reply.state, 'ready')
        const pids = process.platform === 'linux'
          ? processesStandingIn(snapshot.root)?.filter(row => row.command.includes(worker)).map(row => row.pid) ?? []
          : [reply.pid]
        assert.ok(pids.length > 0 && pids.every(pid => pid > 1 && pidAlive(pid)), 'the host must see the running snapshot worker in the private folder')
        return pids
      })
      assert.deepEqual(workers.filter(pidAlive), [], 'the snapshot worker must exit before the private folder is removed')
      assert.deepEqual(crashes(), [])
      console.log('[PASS] the Go snapshot worker replies and stops without recording a server crash')
    } finally {
      assert.equal(await snapshot.dispose(), undefined)
    }

    const client = createLSPClient(name)
    const start = async () => {
      await client.start(node, [worker, shutdown], { cwd: root, env })
      await client.initialize(buildInitializeParams(root, undefined))
    }
    try {
      await start()
      const child = await client.sendRequest<number>('child', {})
      assert.ok(child > 1 && pidAlive(child))
      const stopped = await client.stop('killTree')
      assert.deepEqual(stopped?.survivors, [])
      assert.ok(await untilAsync(() => !pidAlive(child), 2000, 20))
      assert.equal(existsSync(shutdown), false)
      assert.deepEqual(crashes(), [])
      console.log('[PASS] the worker and its live child stop together without shutdown or a crash report')

      await start()
      await client.stop()
      assert.equal(existsSync(shutdown), true)
      assert.deepEqual(crashes(), [])
      console.log('[PASS] ordinary language servers still receive shutdown')

      await start()
      await client.sendNotification('crash', {})
      assert.ok(await untilAsync(() => crashes().length > 0, 2000, 20))
      assert.equal(crashes().length, 1)
      assert.match(crashes()[0]!, /connection closed|crashed with exit code 19/)
      console.log('[PASS] an unexpected exit after restart still records one crash')
    } finally {
      await client.stop()
    }
  })
} finally {
  removeScratch(root)
}
