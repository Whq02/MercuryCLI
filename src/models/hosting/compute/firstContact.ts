import { join } from 'node:path'
import { shQuote } from '../boxExecution.js'
import { SSH_SAID_NOTHING, sshSaidNothing, type SshTarget } from '../ssh.js'
import { hostDirectory } from '../store.js'
import { checked, execute, reach, runnerSshArgs, stripTerminalControls } from './transport.js'

export type HostKeySaved = { readonly host: string; readonly port: number; readonly key: string }

export const hostKeySavedWords = (saved: HostKeySaved): string => `First connection to ${saved.host} port ${saved.port} · its host key is saved · ${saved.key}`

const testIt = (target: SshTarget): string => `Test it: ssh${target.key ? ` -i ${shQuote(target.key)}` : ''}${target.port ? ` -p ${target.port}` : ''} ${target.user ? `${target.user}@` : ''}${target.host} true`

const knownHosts = (): string => join(hostDirectory(), 'known_hosts')

async function savedKey(name: string, signal: AbortSignal): Promise<string | undefined> {
  const found = await execute('ssh-keygen', ['-l', '-F', name, '-f', knownHosts()], { signal })
  const row = found.code === 0 ? /^(?!#)\S+ (\S+) (SHA256:\S+)\s*$/m.exec(found.stdout) : null
  return row === null ? undefined : `${row[1]} ${row[2]}`
}

export async function watchHostKey(target: SshTarget, signal: AbortSignal): Promise<() => Promise<HostKeySaved | undefined>> {
  const resolved = await checked('ssh', ['-G', ...runnerSshArgs(target)], { signal })
  const value = (key: string): string | undefined => new RegExp(`^${key} (.+)$`, 'm').exec(resolved)?.[1]?.trim()
  const host = value('hostname') ?? target.host, port = Number(value('port') ?? target.port ?? 22)
  const name = value('hostkeyalias') ?? (port === 22 ? host : `[${host}]:${port}`)
  const before = await savedKey(name, signal)
  return async () => {
    const key = before === undefined ? await savedKey(name, signal) : undefined
    return key === undefined ? undefined : { host, port, key }
  }
}

export function hostKeyChangedWords(label: string, said: string, nothing: string): string | undefined {
  if (!said.includes('REMOTE HOST IDENTIFICATION HAS CHANGED')) return undefined
  const sent = /fingerprint for the (\S+) key sent by the remote host is\s+(SHA256:\S+?)\.?\s/.exec(said)
  const kept = /Offending \S+ key in (.+):\d+/.exec(said)?.[1]?.trim() ?? knownHosts()
  const name = /Host key for (\S+) has changed/.exec(said)?.[1]
  const forget = name === undefined ? `remove its line from ${kept}` : `forget its old key with ssh-keygen -R ${shQuote(name)} -f ${shQuote(kept)}`
  return `${label} · its host key has changed${sent === null ? '' : ` · it now sends ${sent[1]} ${sent[2]}`} · ${nothing}\nIf you rebuilt the machine, that is why: ${forget} and start again. If you did not, something may sit between this computer and it.`
}

export async function reachBox(label: string, target: SshTarget, signal: AbortSignal): Promise<HostKeySaved | undefined> {
  const saved = await watchHostKey(target, signal)
  const probe = await reach(target, 'true', signal)
  if (probe.code === 0) return saved()
  const changed = hostKeyChangedWords(label, probe.stderr, 'nothing was started')
  if (changed !== undefined) throw new Error(changed)
  const said = probe.stderr.split('\n').map(stripTerminalControls).filter(Boolean)
  const last = said.at(-1) ?? (sshSaidNothing('ssh', probe.code, probe.stderr) ? SSH_SAID_NOTHING : `ssh exited ${probe.code}`)
  const denied = said.find(line => line.includes('Permission denied'))
  if (denied !== undefined) throw new Error(`${label} · could not sign in · ${denied.replace(/^[^:]*: /, '').replace(/\.$/, '')} · nothing was started\nThe machine refused the key saved for ${label}. ${testIt(target)}`)
  if (probe.code !== 255) throw new Error(`${label} · signed in, and the machine ran no command for this account · ${last} · nothing was started\n${testIt(target)}`)
  throw new Error(`${label} · no answer from ${target.host} port ${target.port ?? 22} · ${last.replace(/^ssh: /, '').replace(/^connect to host \S+ port \d+: /, '')} · nothing was started\nIs the machine on, and is that still its address? A rented machine can change both when it restarts. ${testIt(target)}`)
}
