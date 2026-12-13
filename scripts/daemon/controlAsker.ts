import { createInterface } from 'node:readline'
import { daemonControlRpc } from '../../src/daemon/control/controlSocket.ts'

export type ControlAsk = { readonly path?: string; readonly timeoutMs: number; readonly knowHost?: true; readonly host?: { readonly pid: number; readonly startedAtMs: number } }

if (process.argv[2] === 'as-windows') Object.defineProperty(process, 'platform', { value: 'win32' })

for await (const line of createInterface({ input: process.stdin })) {
  const reply = await daemonControlRpc({ op: 'ping' }, JSON.parse(line) as ControlAsk)
  process.stdout.write(`${JSON.stringify(reply)}\n`)
}
