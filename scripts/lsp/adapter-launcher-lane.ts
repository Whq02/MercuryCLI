import { LifePart } from '../../src/integrations/debugger/client/life.ts'

const command = process.argv[2] ?? ''
let data = ''
const session = { terminated: false, exitDetail: '' }
const life = new LifePart(session as never, {
  lifetime: () => new AbortController(),
  terminal: () => ({ reapTerminalProcesses: async () => {} }) as never,
  wire: () => ({ onData: (chunk: Buffer) => { data += String(chunk) }, pending: () => new Map() }) as never,
  child: () => null,
  wakeStateWaiters: () => {},
  pushOutput: () => {},
})
const transport = life.openTransport({ command, args: [] }, process.cwd(), undefined, 'spawn', undefined)
const frame = (body: object): string => {
  const text = JSON.stringify(body)
  return `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`
}
const answered = (): boolean => data.includes('"command":"initialize"')
transport.child?.stdin.write(frame({ seq: 1, type: 'request', command: 'initialize', arguments: { adapterID: 'lane' } }))
const started = Date.now()
while (Date.now() - started < 15_000 && !answered() && !session.terminated) await new Promise(resolve => setTimeout(resolve, 50))
console.log(JSON.stringify({ answered: answered(), exitDetail: session.exitDetail }))
const child = transport.child
if (child !== null && child.exitCode === null) {
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()))
  child.stdin.end(frame({ seq: 2, type: 'request', command: 'disconnect', arguments: {} }))
  await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5_000))])
  if (child.exitCode === null) child.kill('SIGKILL')
}
process.exit(0)
