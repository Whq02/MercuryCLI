import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openCloudBox } from './cloudBox.ts'

const MODEL = 'qwen3.8:27b-mtp-q4_K_M'
const UNIT = 'ai.mercury-cli.host.rig.service'
const BANNER = 'Welcome to the proof machine.\nIf authentication fails, try again after a few seconds.\n'
const LOG = 'engine: listening on 127.0.0.1:30000\nengine: model loaded\n'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 2200)}`}`)
}
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

const box = openCloudBox('host exact answers', {})
try {
  const config = join(box.work, 'config'), known = join(config, 'host', 'known_hosts')
  const { port, key } = (JSON.parse(readFileSync(join(config, 'host', 'boxes', 'proof.json'), 'utf8')) as { target: { port: number; key: string } }).target
  const config0 = '{"architecture":"arm64"}\n', layer = 'not the weights the manifest names\n'
  const layerDigest = sha256('the weights the manifest names\n')
  const manifest = JSON.stringify({ config: { digest: `sha256:${sha256(config0)}` }, layers: [{ digest: `sha256:${layerDigest}` }] })
  const at = 'manifests/registry.ollama.ai/library/qwen3.8/27b-mtp-q4_K_M'
  const sums = `${sha256(manifest)}  ${at}\n${sha256(config0)}  blobs/sha256-${sha256(config0)}\n${layerDigest}  blobs/sha256-${layerDigest}\n`
  await box.sh(`set -eu; bin="$HOME/.local/bin"; bank="$HOME/bank"; mkdir -p "$bin" "$bank/blobs" "$bank/$(dirname ${at})" "$HOME/.local/share/mercury-host/rig"
printf '%s\\n' '#!/bin/sh' 'echo "Proof GPU, 49152"' > "$bin/nvidia-smi"
cat > "$bin/systemctl" <<'SH'
#!/bin/sh
units="$HOME/.proof-units"; mkdir -p "$units"
[ "$1" = --user ] && shift
case "$1" in
  is-active) test -e "$units/$3" ;;
  restart) touch "$units/$2" ;;
  disable) rm -f "$units/$3" ;;
esac
SH
cat > "$bin/curl" <<'SH'
#!/bin/sh
for url; do :; done
ls "$HOME/.proof-units"/* >/dev/null 2>&1 || { echo 'curl: (7) Failed to connect to 127.0.0.1 port 30000' >&2; exit 7; }
case "$url" in */v1/models) echo '{"object":"list","data":[{"id":"${MODEL}"}]}' ;; *) exit 22 ;; esac
SH
chmod +x "$bin/nvidia-smi" "$bin/systemctl" "$bin/curl"
printf '%s' '${manifest}' > "$bank/${at}"
printf '%s' '${config0.trim()}' > "$bank/blobs/sha256-${sha256(config0)}"; echo >> "$bank/blobs/sha256-${sha256(config0)}"
printf '%s\\n' '${layer.trim()}' > "$bank/blobs/sha256-${layerDigest}"
printf '%s' '${sums.replaceAll('\n', '\\n')}' | sed 's/\\\\n/\\n/g' > "$bank/SHA256SUMS"
printf '%s' '${LOG.replaceAll('\n', '\\n')}' | sed 's/\\\\n/\\n/g' > "$HOME/.local/share/mercury-host/rig/engine.log"`)
  const added = await box.mercuryIn(box.work, 'host', 'add', 'rig', '--ssh', '127.0.0.1', '--port', String(port), '--user', 'ci', '--key', key, '--os', 'linux')
  if (added.status !== 0) throw new Error(`mercury host add rig failed: ${added.stdout}${added.stderr}`)

  const serviceRuns = async (): Promise<void> => {
    mkdirSync(join(config, 'host', 'services'), { recursive: true })
    writeFileSync(join(config, 'host', 'services', 'rig.json'), JSON.stringify({ name: 'rig', recipe: 'qwen38-27b', model: MODEL, engine: 'ollama', destination: '/home/ci/bank', bank: true, port: 30000, unit: `/home/ci/.config/systemd/user/${UNIT}`, script: '/home/ci/.local/share/mercury-host/rig/engine.sh', log: '/home/ci/.local/share/mercury-host/rig/engine.log', state: 'running' }))
    await box.sh(`mkdir -p "$HOME/.proof-units" && touch "$HOME/.proof-units/${UNIT}"`)
  }
  type Said = { code: number | null; said: string }
  const answers = async (before: () => void): Promise<Record<string, Said>> => {
    const host = async (...args: string[]): Promise<Said> => {
      before()
      const ran = await box.mercuryIn(box.work, 'host', ...args)
      return { code: ran.status, said: ran.stdout + ran.stderr }
    }
    const bank = await host('start', 'rig', 'qwen38-27b', '--bank', '/home/ci/bank', '--yes')
    await serviceRuns()
    const running = await host('status', 'rig')
    const logs = await host('logs', 'rig')
    const stop = await host('stop', 'rig')
    const stopped = await host('status', 'rig')
    const uninstall = await host('uninstall', 'rig')
    const gone = await host('status', 'rig')
    return { bank, running, logs, stop, stopped, uninstall, gone }
  }
  const expected: Record<string, Said> = {
    bank: { code: 1, said: `Use /home/ci/bank on this box · verify SHA256SUMS before starting; no weights download\nInstall/start ollama as a private loopback service; it runs while you are logged in on rig and returns at login after a reboot; loginctl enable-linger keeps it running without a login.\nrig · verifying the bank at /home/ci/bank\nBank checksum failed: blobs/sha256-${layerDigest}\n` },
    running: { code: 0, said: `box rig · Ollama · ${MODEL} · slots not reported by Ollama · tokens/s not reported yet\n` },
    logs: { code: 0, said: `${LOG}\n` },
    stop: { code: 0, said: 'Engine stopped.\n' },
    stopped: { code: 0, said: 'box rig · engine stopped — /llmhost starts it\n' },
    uninstall: { code: 0, said: 'Service uninstalled; weights kept.\n' },
    gone: { code: 0, said: 'box rig · no service installed\n' },
  }

  const quiet = await answers(() => {})
  check('on a machine whose SSH says nothing of its own, mercury host reads each exact answer: a bank whose manifest and first blob match and whose second does not is refused at that blob, the service is running with its model, its log is the two lines, stop and uninstall are confirmed stopped', JSON.stringify(quiet) === JSON.stringify(expected), { quiet, expected })

  execFileSync('docker', ['exec', box.container, 'sh', '-c', `printf '%s' '${BANNER.replaceAll('\n', '\\n')}' | sed 's/\\\\n/\\n/g' > /etc/ssh/proof-banner && echo 'Banner /etc/ssh/proof-banner' >> /etc/ssh/sshd_config && kill -HUP 1`])
  execFileSync('docker', ['exec', box.container, 'timeout', '20', 'sh', '-c', 'until ssh-keyscan -T 1 -t ed25519 localhost >/dev/null 2>&1; do sleep 0.1; done'])
  rmSync(known)
  const heard = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', `UserKnownHostsFile=${join(box.work, 'heard_hosts')}`, '-i', key, '-p', String(port), '-l', 'ci', '127.0.0.1', 'echo answer'], { encoding: 'utf8' })
  const loud = await answers(() => rmSync(known, { force: true }))
  check('the same machine with a banner in its sshd, reached each time with no saved host key, so ssh itself writes the banner and a warning beside every answer: each command answers exactly as before', heard.stdout === 'answer\n' && heard.stderr.includes('Welcome to the proof machine.') && heard.stderr.includes('Permanently added') && JSON.stringify(loud) === JSON.stringify(expected), { heard: { out: heard.stdout, err: heard.stderr }, loud })
} finally {
  await box.close()
}

console.log(failures === 0 ? '✅ host exact answers: what ssh itself writes beside a command\'s answer changes nothing mercury host reads from that answer' : `❌ host exact answers: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
