import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { join } from 'node:path'
import { builtDist } from './builtProduct.ts'
import { nodeBinPath } from './nodeBin.ts'
import { scratchProfile } from './scratchProfile.ts'

const { reapDaemonFoldersSync, spawnScratchDaemon } = createRequire(import.meta.url)('./proofScratch.cjs') as {
  reapDaemonFoldersSync: (folders: string[]) => void
  spawnScratchDaemon: typeof spawn
}
export const NODE = nodeBinPath()
export const DIST = builtDist()
export const GATE_HINT = 'every daemon op and session-control action declares its caller (anyone, keyholder, operator, operator-or-own-runner, operator-or-own-session-report) on its SESSION_VERBS row in src/daemon/runner-wire/sessionVerbs.ts, and src/daemon/control/controlGate.ts refuses an operator verb to a process the kernel names as running inside a Mercury session of this home; rebuild with bun run build.ts'
export const SESSION = '00000000-0000-4000-8000-000000000000'

export type Reply = { ok?: boolean; ready?: boolean; pid?: number; code?: string; error?: string; outcome?: string; detail?: string; session?: unknown; sessionId?: string }
export type GateDaemon = { home: string; cwd: string; env: NodeJS.ProcessEnv; key: string; sock: string }

export function ask(sock: string, frame: Record<string, unknown>): Promise<Reply> {
  return new Promise(resolve => {
    const conn = net.connect(sock, () => conn.write(JSON.stringify(frame) + '\n'))
    let heard = ''
    conn.setEncoding('utf8').on('data', text => (heard += text)).on('error', error => (heard = JSON.stringify({ ok: false, code: 'ECONN', error: String(error) }))).on('close', () => resolve(JSON.parse(heard.trim() || '{}') as Reply))
  })
}

const ASKER = `
const net = require('node:net')
const [sock, frames] = process.argv.slice(1)
const one = frame => new Promise(done => {
  const conn = net.connect(sock, () => conn.write(JSON.stringify(frame) + '\\n'))
  let heard = ''
  conn.setEncoding('utf8').on('data', text => { heard += text }).on('close', () => done(JSON.parse(heard.trim() || '{}')))
})
;(async () => { const out = []; for (const frame of JSON.parse(frames)) out.push(await one(frame)); process.stdout.write(JSON.stringify(out)) })()
`

export type Holder = { readonly name: string; readonly words: readonly string[]; readonly env: Record<string, string> }

export async function runUnder(at: string, holder: Holder, code: string, args: readonly string[], placed: (pid: number) => void): Promise<string> {
  const script = join(at, holder.name)
  mkdirSync(at, { recursive: true })
  writeFileSync(script, `import { spawnSync } from 'node:child_process'
process.stdin.once('data', () => {
  const ran = spawnSync(process.execPath, ['-e', ${JSON.stringify(code)}, ...${JSON.stringify(args)}], { encoding: 'utf8' })
  process.stdout.write(ran.stdout)
  process.exit(0)
})
`)
  const child = spawn(NODE, [script, ...holder.words], { env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, ...holder.env }, stdio: ['pipe', 'pipe', 'ignore'] })
  placed(child.pid!)
  let heard = ''
  child.stdout.setEncoding('utf8').on('data', text => (heard += text))
  const closed = new Promise<void>(done => child.on('close', () => done()))
  child.stdin.end('go\n')
  await closed
  return heard
}

export async function askFromUnder(at: string, sock: string, frames: Array<Record<string, unknown>>, holder: Holder, placed: (pid: number) => void): Promise<Reply[]> {
  const heard = await runUnder(at, holder, ASKER, [sock, JSON.stringify(frames)], placed)
  return heard === '' ? frames.map(() => ({ ok: false, code: 'ECHILD', error: 'the holder said nothing' })) : (JSON.parse(heard) as Reply[])
}

export function askFromChild(sock: string, frames: Array<Record<string, unknown>>): Reply[] {
  const ran = spawnSync(NODE, ['-e', ASKER, sock, JSON.stringify(frames)], { encoding: 'utf8', timeout: 60_000 })
  return ran.status === 0 ? (JSON.parse(ran.stdout) as Reply[]) : frames.map(() => ({ ok: false, code: 'ECHILD', error: ran.stderr }))
}

export async function startGateDaemon(root: string, extra: Record<string, string> = {}, home: string = join(root, 'home'), node = NODE, bundle = DIST): Promise<GateDaemon> {
  const cwd = join(root, 'work')
  mkdirSync(home, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  const temp = join(root, 'tmp')
  mkdirSync(temp, { recursive: true })
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, ...scratchProfile(root, temp), MERCURY_TMPDIR: temp, MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', ...extra }
  const child = spawnScratchDaemon(node, [bundle, 'daemon', 'run', cwd], { cwd, env, stdio: 'ignore', detached: true })
  child.unref()
  try {
    const until = Date.now() + 60_000
    for (;;) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`the daemon in ${home} exited before it was ready (${child.exitCode ?? child.signalCode})`)
      const statePath = join(home, 'daemon', 'daemon.json')
      if (existsSync(statePath) && existsSync(join(home, 'daemon', 'control.key'))) {
        const { pid, controlSock: sock } = JSON.parse(readFileSync(statePath, 'utf8')) as { pid: number; controlSock: string }
        if (child.pid !== undefined && pid === child.pid) {
          const hello = await ask(sock, { op: 'hello' })
          if (hello.ready === true && hello.pid === pid) return { home, cwd, env, key: readFileSync(join(home, 'daemon', 'control.key'), 'utf8').trim(), sock }
        }
      }
      if (Date.now() > until) throw new Error(`the daemon in ${home} did not come up`)
      await Bun.sleep(100)
    }
  } catch (error) {
    reapDaemonFoldersSync([home])
    throw error
  }
}

export async function stopGateDaemon(daemon: GateDaemon): Promise<void> {
  await ask(daemon.sock, { op: 'shutdown', proto: 21, auth: daemon.key })
  reapDaemonFoldersSync([daemon.home])
}

export const frameOf = (daemon: GateDaemon, op: string, action?: string): Record<string, unknown> => ({
  op,
  proto: 21,
  auth: daemon.key,
  sessionId: SESSION,
  by: 'operator',
  pid: process.pid,
  clientPid: process.pid,
  peerPid: process.pid,
  ...(action === undefined ? {} : { action }),
  ...(op === 'processSweep' ? { action: 'end' } : {}),
  ...(op === 'screen-presence' ? { clientKind: 'screen' } : {}),
  ...(op === 'process-session' ? { startedAtMs: Date.now() } : {}),
})

export const passedTheGate = (reply: Reply): boolean => reply.code !== 'EOPERATOR' && reply.code !== 'EAUTH' && reply.code !== 'ECHILD' && reply.code !== 'ECONN'
