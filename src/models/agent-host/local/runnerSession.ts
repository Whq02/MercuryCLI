import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { nextReconnect, openReconnectLadder, outageCauseWords, type ReconnectLadder } from '../../../engine/requests/reconnectLadder.js'
import { sleep } from '../../../platform/async/sleep.js'
import { shQuote as q } from '../../hosting/boxExecution.js'
import { cloudChildEnv, execute, remote, runnerSshArgs, stripTerminalControls } from '../../hosting/compute/transport.js'
import { publishRunnerPid } from '../../hosting/compute/workspace.js'
import { sshArguments, sshProgram, type SshTarget } from '../../hosting/ssh.js'
import { openRelayMux, type RunnerRuntime } from './relayMux.js'
import type { RelayDoor } from './relayServer.js'

const execSsh = promisify(execFile)
export type RunnerPlace = { readonly id: string; readonly target: SshTarget; readonly workdir: string; readonly worktree: string; readonly runtime?: RunnerRuntime }

type RunnerLaunch = { readonly node: string; readonly libraries?: string; readonly entry: string; readonly model: string; readonly seconds: number; readonly capabilityFile: string; readonly promptFile: string }

const STEADY_MS = 15_000
const CAPABILITY_WAIT_SECONDS = 30
const FOLDER_GONE = 'runner-folder-gone'
const SUPERSEDED = 'runner-follow-superseded'
export class RunnerLost extends Error {}

const relaySocketOf = (workdir: string): string => `${workdir}/relay.sock`

const ALLOWED_SSH_KEYS = new Set([
  'hostname', 'port', 'user', 'identityfile', 'identitiesonly', 'certificatefile',
  'proxyjump', 'proxycommand', 'checkhostip', 'addressfamily', 'connecttimeout',
  'serveraliveinterval', 'serveralivecountmax', 'batchmode', 'identityagent',
  'securitykeyprovider', 'pkcs11provider', 'preferredauthentications', 'pubkeyauthentication',
  'passwordauthentication', 'kbdinteractiveauthentication', 'gssapiauthentication',
  'hostkeyalgorithms', 'pubkeyacceptedalgorithms', 'ciphers', 'macs', 'kexalgorithms',
  'hashknownhosts', 'verifyhostkeydns', 'tcpkeepalive', 'compression',
  'hostkeyalias', 'globalknownhostsfile', 'revokedhostkeys', 'casignaturealgorithms',
  'knownhostscommand',
])

const RAW_VALUE_SSH_KEYS = new Set(['proxycommand', 'knownhostscommand', 'globalknownhostsfile'])
const NONE_LITERAL_SSH_KEYS = new Set(['proxyjump', 'identityagent', 'revokedhostkeys', 'pkcs11provider'])

function quoteSshConfigValue(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return /[\s"\\]/.test(value) ? `"${escaped}"` : escaped
}

function filterRelaySshConfig(resolved: string): string {
  const lines: string[] = []
  for (const raw of resolved.split(/\r?\n/)) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const space = trimmed.search(/\s/)
    if (space < 0) continue
    const key = trimmed.slice(0, space).toLowerCase()
    const value = trimmed.slice(space + 1).trim()
    if (!value || !ALLOWED_SSH_KEYS.has(key)) continue
    if (RAW_VALUE_SSH_KEYS.has(key)) {
      lines.push(`${key} ${value}`)
      continue
    }
    if (NONE_LITERAL_SSH_KEYS.has(key) && value.toLowerCase() === 'none') {
      lines.push(`${key} none`)
      continue
    }
    lines.push(`${key} ${quoteSshConfigValue(value)}`)
  }
  return lines.join('\n') + '\n'
}

async function resolveRelaySshConfig(target: SshTarget, signal: AbortSignal): Promise<string> {
  const { stdout } = await execSsh(sshProgram('ssh'), ['-G', ...runnerSshArgs(target)], {
    signal,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
    env: { ...cloudChildEnv(), LC_ALL: 'C' },
  })
  return filterRelaySshConfig(stdout)
}

function relaySshArgs(target: SshTarget, configFile: string, socket: string, relay: string): string[] {
  const base = sshArguments(target)
  const knownHostsOpts: string[] = []
  for (let i = 0; i < base.length - 1; i++) {
    if (base[i] === '-o' && /^UserKnownHostsFile=/.test(base[i + 1] ?? '')) {
      knownHostsOpts.push('-o', base[i + 1]!)
      i++
    }
  }
  return ['-T', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', ...(target.key ? ['-o', 'IdentitiesOnly=yes'] : []), '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'GSSAPIDelegateCredentials=no', '-o', 'ControlPath=none', '-o', 'PermitLocalCommand=no', '-o', 'ExitOnForwardFailure=yes', '-o', 'Tunnel=no', '-o', 'StrictHostKeyChecking=yes', ...knownHostsOpts, '-R', `${socket}:${relay}`, '-F', configFile, target.host]
}

export async function launchRunner(place: RunnerPlace, launch: RunnerLaunch, signal: AbortSignal): Promise<void> {
  const d = place.workdir
  const publishGroup = `pg=$(sed 's/.*) //' /proc/self/stat | cut -d' ' -f3); echo "$pg" > ${q(d + '/.group-agent-run.part')} && mv -f ${q(d + '/.group-agent-run.part')} ${q(d + '/group-agent-run')} || exit 1`
  const inner = `${publishGroup}; unset MERCURY_RUNNER_ID; export MERCURY_CONFIG_DIR=${q(d + '/config')} MERCURY_TMPDIR=${q(d + '/tmp')} TMPDIR=${q(d + '/tmp')} XDG_CACHE_HOME=${q(d + '/cache')} MERCURY_CLOUD_RELAY_SOCKET=${q(relaySocketOf(d))} MERCURY_CLOUD_RELAY_FD=3; ${launch.libraries === undefined ? '' : `export LD_LIBRARY_PATH="\${LD_LIBRARY_PATH:+$LD_LIBRARY_PATH:}"${q(launch.libraries)} MERCURY_NODE_LIBRARIES=${q(launch.libraries)}; `}exec ${q(launch.node)} ${q(launch.entry)} run --format rows --mode sovereign --model ${q(launch.model)} --max-time ${Math.max(1, launch.seconds - 20)} - <${q(d + '/prompt')} >>${q(d + '/agent.rows')} 2>>${q(d + '/agent.err')} 3<${q(d + '/capability')}`
  const leader = `${publishRunnerPid(d, 'group-agent')}; cd ${q(place.worktree)}; code=0; timeout -k 5 ${launch.seconds} sh -ec ${q(inner)} || code=$?; echo "$code" > ${q(d + '/agent.exit.part')}; mv ${q(d + '/agent.exit.part')} ${q(d + '/agent.exit')}`
  await remote(place.target, `set -eu; umask 077; cat > ${q(d + '/prompt')}`, { signal, inputFile: launch.promptFile })
  await remote(place.target, `set -eu; login=$(umask); umask 077; d=${q(d)}
git -C ${q(place.worktree)} config user.name 'Mercury cloud runner'; git -C ${q(place.worktree)} config user.email ${q(place.id + '@cloud-runner.invalid')}
mkdir -p "$d/tmp" "$d/cache"; mkfifo "$d/capability"; : > "$d/agent.rows"
export MERCURY_RUNNER_ID=${place.id}
umask "$login"
nohup setsid sh -ec ${q(leader)} </dev/null >/dev/null 2>&1 &
timeout ${CAPABILITY_WAIT_SECONDS} sh -c 'cat > "$0"' "$d/capability"
rm -f "$d/capability"`, { signal, inputFile: launch.capabilityFile })
}

function followScript(id: string, workdir: string, offset: number): string {
  const inner = `set -eu; cd ${q(workdir)} 2>/dev/null || { echo ${FOLDER_GONE} >&2; exit 3; }
${publishRunnerPid(workdir, 'group-follow')}
off=${offset}
emit() { size=$(wc -c < agent.rows); if [ "$size" -gt "$off" ]; then tail -c +$((off + 1)) agent.rows | head -c $((size - off)); off=$size; fi; }
while [ -f agent.rows ] && [ ! -f agent.exit ] && [ "$(cat group-follow 2>/dev/null)" = "$$" ]; do emit; sleep 1; done
[ -f agent.rows ] || { echo ${FOLDER_GONE} >&2; exit 3; }
if [ ! -f agent.exit ] && [ "$(cat group-follow 2>/dev/null)" != "$$" ]; then echo ${SUPERSEDED} >&2; exit 4; fi
emit
[ -f agent.exit ] && echo "runner-exit $(cat agent.exit)" >&2`
  return `MERCURY_RUNNER_ID=${id} sh -ec ${q(`(setsid sh -ec ${q(inner)})`)}`
}

type FollowHooks = { offset(): number; rows(lines: string[], bytes: number): void; waiting(words: string, waitMs: number): void; active?: () => boolean }

export async function followRunner(place: RunnerPlace, door: RelayDoor, hooks: FollowHooks, signal: AbortSignal): Promise<number> {
  const socket = relaySocketOf(place.workdir)
  const strictTarget: SshTarget = { ...place.target, strictHostKey: true }
  const down = { code: 'SSH_DOWN', words: 'the runner cannot be reached over SSH' }
  const runtime = place.runtime
  if ('accept' in door && runtime === undefined) throw new Error(`Runner ${place.id} was started by a Mercury that kept no record of the Node it runs on, so this computer cannot carry its model calls. Stop it: mercury cloud down ${place.id}.`)
  const sshDir = mkdtempSync(join(tmpdir(), 'runner-ssh-'))
  const configFile = join(sshDir, 'config')
  let ladder: ReconnectLadder | undefined
  try {
    for (;;) {
      signal.throwIfAborted()
      if (hooks.active && !hooks.active()) throw new Error(`Runner ${place.id} was taken down.`)
      const started = Date.now()
      let partial = ''
      let notes = ''
      let exit: number | undefined
      let said = ''
      try {
        await remote(strictTarget, `test -d ${q(place.workdir)} || { echo ${FOLDER_GONE} >&2; exit 3; }; rm -f ${q(socket)}`, { signal })
        let mux: { close(): void } | undefined
        let sshArgs: string[]
        if ('socket' in door) {
          writeFileSync(configFile, await resolveRelaySshConfig(strictTarget, signal), { mode: 0o600 })
          sshArgs = relaySshArgs(strictTarget, configFile, socket, door.socket)
        } else {
          mux = openRelayMux(strictTarget, socket, runtime!, door.accept)
          sshArgs = runnerSshArgs(strictTarget)
        }
        const session = await execute('ssh', [...sshArgs, followScript(place.id, place.workdir, hooks.offset())], {
          signal,
          log: (stream, text) => {
            if (stream === 'stderr') {
              notes += text
              const ended = /^runner-exit (\d+)$/m.exec(notes)
              if (ended) exit = Number(ended[1])
              return
            }
            const lines = (partial + text).split('\n')
            partial = lines.pop() ?? ''
            if (lines.length > 0) hooks.rows(lines, lines.reduce((bytes, line) => bytes + Buffer.byteLength(line) + 1, 0))
          },
        }).finally(() => mux?.close())
        if (exit !== undefined) return exit
        said = session.stderr.trim()
      } catch (error) {
        signal.throwIfAborted()
        said = error instanceof Error ? error.message : String(error)
      }
      if (hooks.active && !hooks.active()) throw new Error(`Runner ${place.id} was taken down.`)
      if (/host key verification failed|remote host identification has changed/i.test(said + notes)) throw new Error(`SSH refused the runner’s host key (not saved or changed): ${stripTerminalControls((said || notes).split('\n').at(-1) ?? 'Host key verification failed')}`)
      if (/remote port forwarding failed|administratively prohibited/i.test(said + notes)) throw new Error('The runner’s SSH server refused the model relay’s socket forward. Allow it there (AllowStreamLocalForwarding yes in sshd_config), or use another machine.')
      if ((said + notes).includes(SUPERSEDED)) throw new Error(`Another terminal is following runner ${place.id} now, so this one stopped following. The agent goes on there: mercury cloud ls shows it, mercury cloud down ${place.id} stops it.`)
      if ((said + notes).includes(FOLDER_GONE)) throw new Error(`The runner’s folder ${place.workdir} is gone: its time limit passed or it was taken down.`)
      if (Date.now() - started > STEADY_MS) ladder = undefined
      ladder ??= openReconnectLadder(Date.now(), down)
      const wait = nextReconnect(ladder, down, Date.now())
      if (wait.waitMs <= 0) throw new RunnerLost(`${outageCauseWords(down)} after ${ladder.reconnects} reconnects (${said.split('\n').at(-1) ?? 'no words from ssh'})`)
      hooks.waiting(said.split('\n').at(-1) ?? '', wait.waitMs)
      await sleep(wait.waitMs, signal)
    }
  } finally {
    rmSync(sshDir, { recursive: true, force: true })
  }
}
