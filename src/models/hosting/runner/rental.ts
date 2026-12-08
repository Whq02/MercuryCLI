import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { readStoredModalToken } from '../../sign-in/account-ledger/providerSecrets.js'
import { runnerComputeSeconds } from '../costs.js'
import { ensureHostKey, type HostRunner } from '../ssh.js'
import { hostDirectory } from '../store.js'
import { ModalClient } from '../vendors/modal.js'
import type { RunnerRecord, RunnerSpec } from './lease.js'

export const modalComputeRate = 3600 * (2 * 0.0000131 + 4 * 0.00000222)
export const modalSandboxAction = `import json,sys,modal
op,*args=sys.argv[1:]
if op == 'open':
    name,image,key,seconds,idle,volume=args
    setup='''set -eu
umask 077
install -d -m 700 /root/.ssh
printf '%s\\n' "$1" > /root/.ssh/authorized_keys
mkdir -p /run/sshd
ssh-keygen -q -t ed25519 -N '' -f /run/mercury_host
exec /usr/sbin/sshd -D -e -f /dev/null -h /run/mercury_host -o PermitRootLogin=prohibit-password -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o PermitUserEnvironment=no -o GatewayPorts=no'''
    box=modal.Sandbox.create('sh','-ec',setup,'sh',key,app=modal.App.lookup('mercury-cloud-runners',create_if_missing=True),name=name,image=modal.Image.from_id(image),cpu=(2,2),memory=(4096,4096),timeout=int(seconds),idle_timeout=int(idle),unencrypted_ports=[22],readiness_probe=modal.Probe.with_tcp(22),include_oidc_identity_token=False,volumes={'/mercury-cache':modal.Volume.from_name(volume,create_if_missing=False)} if volume else {})
    try:
        box.wait_until_ready(timeout=min(int(seconds),90))
        host,port=box.tunnels()[22].tcp_socket
        keyread=box.exec('cat','/run/mercury_host.pub')
        pub=keyread.stdout.read().strip(); keyread.wait()
        if keyread.returncode != 0: raise RuntimeError('Cannot pin sandbox host key')
        print(json.dumps(dict(id=box.object_id,host=host,port=port,pub=pub)))
    except BaseException:
        box.terminate(wait=True)
        raise
elif op == 'end':
    key,=args
    box=modal.Sandbox.from_id(key) if key.startswith('sb-') else modal.Sandbox.from_name('mercury-cloud-runners',key,include_terminated=True)
    if box.poll() is None: box.terminate(wait=True)
    if box.poll() is None: raise RuntimeError('Modal did not confirm sandbox termination')
else:
    raise ValueError('Unknown sandbox operation')`
const client = (runner: HostRunner) => {
  const token = readStoredModalToken()
  if (!token) throw new Error('Connect a Modal token in /llmhost before renting a sandbox.')
  return new ModalClient(token, {}, runner)
}
const reply = z.object({ id: z.string().regex(/^sb-[a-zA-Z0-9]+$/), host: z.string().regex(/^[A-Za-z0-9][a-zA-Z0-9.-]*$/), port: z.number().int().min(1).max(65535), pub: z.string().regex(/^ssh-ed25519 [A-Za-z0-9+/=]+(?: [^\r\n]+)?$/) })
export async function rent(spec: RunnerSpec, id: string, runner: HostRunner, signal: AbortSignal, beforeCreate: (price: number, seconds: number) => void) {
  if (!/^modal:im-[a-zA-Z0-9]+$/.test(spec.target)) throw new Error('Choose box:NAME or modal:im-ID (a prepared Linux image with git and sshd). Other rental APIs do not have a verified provider-side compute cutoff here; no machine was requested.')
  if (spec.cacheVolume && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(spec.cacheVolume)) throw new Error('Give an existing Modal cache volume name.')
  const seconds = runnerComputeSeconds(spec.capUsd, modalComputeRate, spec.maxMs ?? 3600_000)
  const api = client(runner), key = await ensureHostKey(runner, signal)
  beforeCreate(modalComputeRate, seconds)
  const text = await api.sandboxControl(modalSandboxAction, ['open', id, spec.target.slice(6), key.publicKey, String(seconds), String(Math.min(seconds, Math.ceil((spec.idleMs ?? 300_000) / 1000))), spec.cacheVolume ?? ''], signal)
  const row = reply.parse(JSON.parse(text.trim()))
  const dir = join(hostDirectory(), 'runner-keys'); mkdirSync(dir, { recursive: true, mode: 0o700 })
  const pinnedHostsFile = join(dir, id)
  writeFileSync(pinnedHostsFile, `${row.port === 22 ? row.host : '[' + row.host + ']:' + row.port} ${row.pub}\n`, { flag: 'wx', mode: 0o600 })
  return { vendor: 'modal', resourceId: row.id, target: { host: row.host, user: 'root', key: key.path, port: row.port, pinnedHostsFile }, pricePerHour: modalComputeRate, seconds }
}
export async function endRental(record: RunnerRecord, runner: HostRunner): Promise<void> {
  if (record.vendor !== 'modal') throw new Error('Unknown rental provider: ' + record.vendor)
  await client(runner).sandboxControl(modalSandboxAction, ['end', record.resourceId ?? record.id], AbortSignal.timeout(120_000))
}
