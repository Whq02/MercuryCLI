
import { Readable, Writable } from 'node:stream'
import { agent, ndJsonStream } from '@agentclientprotocol/sdk'
import { makeAcpServerState } from './server/state.js'
import { sessionRequests } from './server/sessionRequests.js'
import { mercuryRequests } from './server/mercuryRequests.js'
import { registerBootDoors } from '../../boot/doors/registerDoors.js'

export async function runAcpServer(): Promise<void> {
  registerBootDoors()
  const server = makeAcpServerState()
  const { sessions } = server
  const app = mercuryRequests(sessionRequests(agent({ name: 'mercury' }), server))

  const input = Writable.toWeb(process.stdout) as WritableStream<Uint8Array>
  const output = Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>
  const connection = app.connect(ndJsonStream(input, output))
  await connection.closed
  server.transportClosed = true
  const closes: Promise<void>[] = []
  for (const state of new Set(sessions.values())) {
    if (state.turnResolve) {
      const resolveTurn = state.turnResolve
      state.turnResolve = null
      resolveTurn('cancelled')
    }
    closes.push(state.child.close())
  }
  await Promise.all(closes)
}
