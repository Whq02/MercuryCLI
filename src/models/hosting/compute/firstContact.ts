import { shQuote } from '../boxExecution.js'
import type { SshTarget } from '../ssh.js'
import { execute, runnerSshArgs, stripTerminalControls } from './transport.js'

const testIt = (target: SshTarget): string => `Test it: ssh${target.key ? ` -i ${shQuote(target.key)}` : ''}${target.port ? ` -p ${target.port}` : ''} ${target.user ? `${target.user}@` : ''}${target.host} true`

export async function reachBox(label: string, target: SshTarget, signal: AbortSignal): Promise<void> {
  const probe = await execute('ssh', [...runnerSshArgs(target), 'true'], { signal })
  if (probe.code === 0) return
  const said = probe.stderr.split('\n').map(stripTerminalControls).filter(Boolean)
  const last = said.at(-1) ?? `ssh exited ${probe.code}`
  const denied = said.find(line => line.includes('Permission denied'))
  if (denied !== undefined) throw new Error(`${label} · could not sign in · ${denied.replace(/^[^:]*: /, '').replace(/\.$/, '')} · nothing was started\nThe machine refused the key saved for ${label}. ${testIt(target)}`)
  if (probe.code !== 255) throw new Error(`${label} · signed in, and the machine ran no command for this account · ${last} · nothing was started\n${testIt(target)}`)
  throw new Error(`${label} · no answer from ${target.host} port ${target.port ?? 22} · ${last.replace(/^ssh: /, '').replace(/^connect to host \S+ port \d+: /, '')} · nothing was started\nIs the machine on, and is that still its address? A rented machine can change both when it restarts. ${testIt(target)}`)
}
