import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import nodeLock from '../../../../vendor/node.lock.json' with { type: 'json' }
import { runningBuildTree } from '../../../platform/product/artifactIdentity.js'
import { runningBundlePayloadDir } from '../../../platform/update-channel/vendoredRuntime.js'
import { shQuote as q } from '../../hosting/boxExecution.js'
import { execute, remote, runnerSshArgs, stripTerminalControls } from '../../hosting/compute/transport.js'
import type { SshTarget } from '../../hosting/ssh.js'
import { hostDirectory } from '../../hosting/store.js'

type LinuxNode = 'linux-x64' | 'linux-arm64'

type RunnerPayload = { readonly node: string; readonly entry: string; readonly uploaded: readonly ('node' | 'build')[]; readonly uploadedBytes: number }

type PayloadOptions = { readonly cacheRoot?: string; readonly fetchImpl?: typeof fetch }

const TAR_BLOCK = 512

function linuxNodeOf(machine: string): LinuxNode {
  if (machine === 'x86_64') return 'linux-x64'
  if (machine === 'aarch64' || machine === 'arm64') return 'linux-arm64'
  throw new Error(`The runner is ${machine}; Mercury pins a Linux Node for x86_64 and aarch64 only. Nothing was sent.`)
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

export async function runnerNodeArchive(platform: LinuxNode, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<string> {
  const pin = nodeLock.platforms[platform]
  const dir = join(hostDirectory(), 'runner-runtime')
  const path = join(dir, pin.archive)
  if (existsSync(path) && await sha256Of(path) === pin.sha256) return path
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const part = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.part`
  try {
    const response = await fetchImpl(pin.url, { signal, redirect: 'follow' })
    if (!response.ok || response.body === null) throw new Error(`The download of ${pin.archive} failed: HTTP ${response.status}.`)
    const hash = createHash('sha256')
    const out = createWriteStream(part, { mode: 0o600 })
    for await (const chunk of response.body) {
      hash.update(chunk)
      if (!out.write(chunk)) await new Promise<void>(resolve => out.once('drain', resolve))
    }
    await new Promise<void>((resolve, reject) => { out.once('error', reject); out.end(resolve) })
    const digest = hash.digest('hex')
    if (digest !== pin.sha256) throw new Error(`${pin.archive} from ${pin.url} does not match the digest this build pins (expected ${pin.sha256.slice(0, 12)}…, got ${digest.slice(0, 12)}…); nothing was sent to the runner.`)
    renameSync(part, path)
    return path
  } finally {
    rmSync(part, { force: true })
  }
}

const nodeBinaryCache = new Map<string, string>()

export async function tarMemberSha256(archivePath: string, member: string, cacheKey?: string): Promise<string> {
  if (cacheKey !== undefined) {
    const cached = nodeBinaryCache.get(cacheKey)
    if (cached !== undefined) return cached
  }
  const src = createReadStream(archivePath)
  const gunzip = createGunzip()
  src.pipe(gunzip)
  let buf: Buffer = Buffer.alloc(0)
  let remaining = 0
  let padding = 0
  let matching = false
  let hash: ReturnType<typeof createHash> | null = null
  let found: string | undefined
  for await (const chunk of gunzip) {
    buf = buf.length === 0 ? (chunk as Buffer) : Buffer.concat([buf, chunk as Buffer])
    while (buf.length > 0 && found === undefined) {
      if (remaining > 0) {
        const take = Math.min(remaining, buf.length)
        if (matching && hash) hash.update(buf.subarray(0, take))
        buf = buf.subarray(take)
        remaining -= take
        if (remaining === 0 && matching && hash) {
          found = hash.digest('hex')
          break
        }
        continue
      }
      if (padding > 0) {
        const skip = Math.min(padding, buf.length)
        buf = buf.subarray(skip)
        padding -= skip
        continue
      }
      if (buf.length < TAR_BLOCK) break
      const header = buf.subarray(0, TAR_BLOCK)
      buf = buf.subarray(TAR_BLOCK)
      if (header.every(b => b === 0)) break
      const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
      const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
      const fullName = prefix ? `${prefix}/${rawName}` : rawName
      const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim()
      const size = sizeText ? parseInt(sizeText, 8) : 0
      remaining = size
      padding = (TAR_BLOCK - (size % TAR_BLOCK)) % TAR_BLOCK
      if (fullName === member) {
        matching = true
        hash = createHash('sha256')
        if (size === 0) found = hash.digest('hex')
      } else {
        matching = false
      }
    }
    if (found !== undefined) {
      src.on('error', () => {})
      gunzip.on('error', () => {})
      src.destroy()
      gunzip.destroy()
      break
    }
  }
  if (found === undefined) throw new Error(`${member} was not found inside ${archivePath}.`)
  if (cacheKey !== undefined) nodeBinaryCache.set(cacheKey, found)
  return found
}

function tarHeader(name: string, size: number): Buffer {
  const header = Buffer.alloc(TAR_BLOCK)
  header.write(name, 0, 100, 'utf8')
  header.write('0000600\0', 100, 'ascii')
  header.write('0000000\0', 108, 'ascii')
  header.write('0000000\0', 116, 'ascii')
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii')
  header.write('00000000000\0', 136, 'ascii')
  header.fill(' ', 148, 156)
  header.write('0', 156, 'ascii')
  header.write('ustar\0' + '00', 257, 'ascii')
  const sum = header.reduce((total, byte) => total + byte, 0)
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii')
  return header
}

function tarOf(files: readonly { name: string; bytes: Buffer }[]): Buffer {
  const parts: Buffer[] = []
  for (const file of files) {
    if (Buffer.byteLength(file.name) > 99) throw new Error(`${file.name} is too long a name for the runner payload.`)
    parts.push(tarHeader(file.name, file.bytes.length), file.bytes, Buffer.alloc((TAR_BLOCK - (file.bytes.length % TAR_BLOCK)) % TAR_BLOCK))
  }
  parts.push(Buffer.alloc(TAR_BLOCK * 2))
  return Buffer.concat(parts)
}

const runnerName = /^(?:[a-z0-9-]+\.mjs|vendor\/bundled-assets\/(?:extensions\/)?[a-z0-9-]+-[a-f0-9]{16}\.(?:md|json)\.zst)$/u

export function declaredRunnerFiles(dir: string): { name: string; bytes: Buffer }[] {
  const root = realpathSync(dir)
  const read = (name: string): Buffer => {
    const path = join(root, name)
    if (realpathSync(path) !== path || !statSync(path).isFile()) throw new Error(`Runner payload member ${name} is not a regular build file. Nothing was sent.`)
    return readFileSync(path)
  }
  const manifest = read('manifest.json')
  const { runnerFiles } = JSON.parse(manifest.toString('utf8'))
  if (!Array.isArray(runnerFiles) || !runnerFiles.length) throw new Error('The manifest has no runner payload. Rebuild or reinstall Mercury. Nothing was sent.')
  const files = [{ name: 'manifest.json', bytes: manifest }]
  const seen = new Set<string>()
  for (const row of runnerFiles) {
    if (!row || typeof row.name !== 'string' || !runnerName.test(row.name) || /[\r\n]/u.test(row.name) || seen.has(row.name)) throw new Error('Invalid file name in the runner manifest. Rebuild or reinstall Mercury. Nothing was sent.')
    seen.add(row.name)
    const bytes = read(row.name)
    if (bytes.length !== row.bytes || createHash('sha256').update(bytes).digest('hex') !== row.sha256) throw new Error(`Runner payload member ${row.name} differs from its manifest. Rebuild or reinstall Mercury. Nothing was sent.`)
    files.push({ name: row.name, bytes })
  }
  return files
}

function runningBuild(): { name: string; bytes: Buffer }[] {
  const dir = runningBundlePayloadDir()
  if (dir === null || runningBuildTree() === null) {
    throw new Error('mercury cloud agent sends this computer’s built Mercury to the runner, and this process runs from source. Run it from an installed Mercury, or from dist/mercury.mjs after bun run build.ts. Nothing was sent.')
  }
  return declaredRunnerFiles(dir)
}

function nodeStartRefusal(output: string): string {
  if (/libatomic\.so\.1/i.test(output)) {
    return 'Mercury’s Node will not start on that machine: it lacks libatomic.so.1. Install it there (Debian, Ubuntu: apt-get install libatomic1 · Fedora, RHEL: dnf install libatomic) and start again. Nothing was started.'
  }
  const line = output.split(/\r?\n/).map(stripTerminalControls).find(Boolean) ?? 'exit non-zero'
  return `Mercury’s Node will not start on that machine: ${line}. Nothing was started.`
}

async function verifyRemoteNode(target: SshTarget, nodePath: string, signal: AbortSignal): Promise<void> {
  const probe = await execute('ssh', [...runnerSshArgs(target), `${q(nodePath)} --version`], { signal })
  if (probe.code !== 0 || !/^v\d+\./.test(probe.stdout.trim())) {
    throw new Error(nodeStartRefusal(probe.stderr || probe.stdout || `exit ${probe.code}`))
  }
}

export async function stageRunnerPayload(target: SshTarget, signal: AbortSignal, options: PayloadOptions = {}): Promise<RunnerPayload> {
  const files = runningBuild()
  const sums = files.map(file => `${createHash('sha256').update(file.bytes).digest('hex')}  ${file.name}`).join('\n')
  const build = `build-${createHash('sha256').update(sums).digest('hex').slice(0, 24)}`
  const rootOf = options.cacheRoot === undefined ? 'root="$HOME/.cache/mercury-runner"' : `root=${q(options.cacheRoot)}`
  const [machine, root] = (await remote(target, `set -eu; umask 077; ${rootOf}; mkdir -p "$root"; uname -m; echo "$root"`, { signal })).split('\n')
  const platform = linuxNodeOf(machine ?? '')
  if (root === undefined || !root.startsWith('/')) throw new Error('The runner did not name its cache folder.')
  const pin = nodeLock.platforms[platform]
  const node = pin.archive.replace(/\.tar\.gz$/, '')
  const archive = await runnerNodeArchive(platform, signal, options.fetchImpl)
  const nodeBinSha = await tarMemberSha256(archive, `${node}/bin/node`, pin.sha256)
  const verifyNode = `[ -d "$root/${node}" ] && [ ! -L "$root/${node}" ] && [ -f "$root/${node}/bin/node" ] && [ ! -L "$root/${node}/bin/node" ] && printf '%s  %s\\n' ${nodeBinSha} "$root/${node}/bin/node" | sha256sum -c - >/dev/null 2>&1`
  const verifyBuild = `[ -d "$root/${build}" ] && [ ! -L "$root/${build}" ] && [ -z "$(find "$root/${build}" -type l 2>/dev/null)" ] && [ "$(find "$root/${build}" -type f 2>/dev/null | wc -l)" -eq ${files.length} ] && (cd "$root/${build}" && sha256sum -c - >/dev/null 2>&1 <<'SUMS'\n${sums}\nSUMS\n)`
  const [nodeState, buildState] = (await remote(target, `set -eu; umask 077; root=${q(root)}
if ${verifyNode}; then echo node-ok; else echo node-bad; fi
if ${verifyBuild}; then echo build-ok; else echo build-bad; fi`, { signal })).split('\n')
  const stage = `set -eu; umask 077; root=${q(root)}; t=$(mktemp -d "$root/.stage.XXXXXX"); trap 'rm -rf "$t"' EXIT`
  const uploaded: ('node' | 'build')[] = []
  let uploadedBytes = 0
  if (nodeState !== 'node-ok') {
    await remote(target, `${stage}
cat > "$t/node.tar.gz"
printf '%s  %s\\n' ${pin.sha256} "$t/node.tar.gz" | sha256sum -c - >/dev/null
mkdir "$t/node"; tar -xzf "$t/node.tar.gz" -C "$t/node" --strip-components=1 ${q(node + '/bin/node')} ${q(node + '/LICENSE')}
printf '%s  %s\\n' ${nodeBinSha} "$t/node/bin/node" | sha256sum -c - >/dev/null
rm -rf -- "$root/${node}"
mv -T "$t/node" "$root/${node}" 2>/dev/null || (${verifyNode})`, { signal, inputFile: archive })
    uploaded.push('node')
    uploadedBytes += statSync(archive).size
  }
  const nodePath = `${root}/${node}/bin/node`
  await verifyRemoteNode(target, nodePath, signal)
  if (buildState !== 'build-ok') {
    const scratch = mkdtempSync(join(tmpdir(), 'runner-payload-'))
    try {
      const tar = join(scratch, 'build.tar')
      const bytes = tarOf(files)
      writeFileSync(tar, bytes, { mode: 0o600 })
      uploadedBytes += bytes.length
      await remote(target, `${stage}
mkdir "$t/build"; tar -xf - -C "$t/build"; cd "$t/build"
sha256sum -c - >/dev/null <<'SUMS'
${sums}
SUMS
test "$(find . -type f | wc -l)" -eq ${files.length}
test -z "$(find . -type l)"
rm -rf -- "$root/${build}"
mv -T "$t/build" "$root/${build}" 2>/dev/null || (${verifyBuild})`, { signal, inputFile: tar })
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
    uploaded.push('build')
  }
  return { node: nodePath, entry: `${root}/${build}/mercury.mjs`, uploaded, uploadedBytes }
}
