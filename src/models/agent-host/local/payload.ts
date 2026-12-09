import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip, gzipSync, zstdDecompressSync } from 'node:zlib'
import nodeLock from '../../../../vendor/node.lock.json' with { type: 'json' }
import { runningBuildTree } from '../../../platform/product/artifactIdentity.js'
import { RUNNER_LICENCES_PATH, runningBundlePayloadDir } from '../../../platform/update-channel/vendoredRuntime.js'
import { shQuote as q } from '../../hosting/boxExecution.js'
import { execute, remote, runnerSshArgs, stripTerminalControls } from '../../hosting/compute/transport.js'
import type { SshTarget } from '../../hosting/ssh.js'
import { hostDirectory } from '../../hosting/store.js'

type LinuxNode = 'linux-x64' | 'linux-arm64'

type RunnerPayload = { readonly node: string; readonly libraries?: string; readonly entry: string; readonly uploaded: readonly ('node' | 'build')[]; readonly uploadedBytes: number; readonly nodeArrival: { readonly road: 'held' } | NodeArrival }

type CarriedLibrary = { readonly path: string; readonly sha256: string; readonly files: readonly { name: string; bytes: Buffer }[] }

type FetchTool = 'curl' | 'wget'
type NotFetched = { readonly why: 'no-tool' } | { readonly tool: FetchTool; readonly from: string } & ({ readonly why: 'digest' } | { readonly why: 'timeout'; readonly seconds: number } | { readonly why: 'failed'; readonly exit: number })
type NodeArrival = { readonly road: 'fetched'; readonly tool: FetchTool; readonly from: string } | { readonly road: 'sent'; readonly bytes: number } & NotFetched

type PayloadOptions = { readonly cacheRoot?: string; readonly fetchImpl?: typeof fetch; readonly onNode?: (arrival: NodeArrival) => void }

const TAR_BLOCK = 512
const NODE_FETCH_SECONDS = 60

function linuxNodeOf(machine: string): LinuxNode {
  if (machine === 'x86_64') return 'linux-x64'
  if (machine === 'aarch64' || machine === 'arm64') return 'linux-arm64'
  throw new Error(`The runner is ${machine}; Mercury pins a Linux Node for x86_64 and aarch64 only. Nothing was sent.`)
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

async function runnerNodeArchive(platform: LinuxNode, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<string> {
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

async function tarMemberSha256(archivePath: string, member: string, cacheKey?: string): Promise<string> {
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
      const { name: fullName, size } = tarEntry(header)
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

function tarEntry(header: Buffer): { name: string; size: number } {
  const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
  const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
  const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim()
  return { name: prefix ? `${prefix}/${name}` : name, size: sizeText ? parseInt(sizeText, 8) : 0 }
}

function tarMember(tar: Buffer, member: string): Buffer | undefined {
  for (let at = 0; at + TAR_BLOCK <= tar.length;) {
    const header = tar.subarray(at, at + TAR_BLOCK)
    if (header.every(b => b === 0)) return undefined
    const { name, size } = tarEntry(header)
    if (name === member) return tar.subarray(at + TAR_BLOCK, at + TAR_BLOCK + size)
    at += TAR_BLOCK + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK
  }
  return undefined
}

function debMember(deb: Buffer, member: string): Buffer | undefined {
  if (deb.subarray(0, 8).toString('latin1') !== '!<arch>\n') return undefined
  for (let at = 8; at + 60 <= deb.length;) {
    const name = deb.subarray(at, at + 16).toString('latin1').trim().replace(/\/$/, '')
    const size = Number(deb.subarray(at + 48, at + 58).toString('latin1').trim())
    if (name === 'data.tar.zst') return tarMember(zstdDecompressSync(deb.subarray(at + 60, at + 60 + size)), member)
    at += 60 + size + (size % 2)
  }
  return undefined
}

async function carriedLibraryBytes(name: string, pin: { readonly urls: readonly string[]; readonly packageSha256: string; readonly member: string; readonly sha256: string }, platform: LinuxNode, signal: AbortSignal, fetchImpl: typeof fetch): Promise<Buffer> {
  const dir = join(hostDirectory(), 'runner-runtime')
  const path = join(dir, `${name}-${platform}-${pin.sha256.slice(0, 16)}`)
  if (existsSync(path)) {
    const held = readFileSync(path)
    if (sha256(held) === pin.sha256) return held
  }
  const refused: string[] = []
  for (const url of pin.urls) {
    let deb: Buffer
    try {
      const response = await fetchImpl(url, { signal, redirect: 'follow' })
      if (!response.ok) { refused.push(`${url}: HTTP ${response.status}`); continue }
      deb = Buffer.from(await response.arrayBuffer())
    } catch (error) {
      signal.throwIfAborted()
      refused.push(`${url}: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    if (sha256(deb) !== pin.packageSha256) { refused.push(`${url}: not the pinned package`); continue }
    const bytes = debMember(deb, pin.member)
    if (bytes === undefined || sha256(bytes) !== pin.sha256) throw new Error(`The pinned ${name} package holds no ${pin.member} with the digest this build pins; nothing was sent to the runner.`)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const part = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.part`
    writeFileSync(part, bytes, { mode: 0o600 })
    renameSync(part, path)
    return bytes
  }
  throw new Error(`No address gave the pinned ${name} package the runner's Node needs (${refused.join('; ')}); nothing was sent to the runner.`)
}

async function carriedLibraries(platform: LinuxNode, signal: AbortSignal, fetchImpl: typeof fetch): Promise<CarriedLibrary[]> {
  const dist = runningBundlePayloadDir()
  const carried: CarriedLibrary[] = []
  for (const [path, library] of Object.entries(nodeLock.libraries)) {
    const pin = library.platforms[platform]
    const licences = Object.entries(library.licenseFiles).map(([file, digest]) => {
      const at = dist === null ? undefined : join(dist, RUNNER_LICENCES_PATH, library.name, file)
      const bytes = at !== undefined && existsSync(at) ? readFileSync(at) : undefined
      if (bytes === undefined || sha256(bytes) !== digest) throw new Error(`This build carries no ${library.name} licence file ${file} for the runner. Rebuild or reinstall Mercury. Nothing was sent.`)
      return { name: `licenses/${library.name}/${file}`, bytes }
    })
    const source = `${path} is ${basename(pin.member)} from ${library.name} ${library.version} (${pin.urls[0]}, sha256 ${pin.packageSha256}), licensed ${library.license}.\nIts corresponding source is the source package ${library.source}.\n`
    carried.push({
      path,
      sha256: pin.sha256,
      files: [{ name: path, bytes: await carriedLibraryBytes(library.name, pin, platform, signal, fetchImpl) }, ...licences, { name: `licenses/${library.name}/SOURCE`, bytes: Buffer.from(source) }],
    })
  }
  return carried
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

function declaredRunnerFiles(dir: string): { name: string; bytes: Buffer }[] {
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

async function runnerNodeStarts(target: SshTarget, nodeDir: string, carried: boolean, signal: AbortSignal): Promise<{ libraries?: string }> {
  const node = q(`${nodeDir}/bin/node`), lib = q(`${nodeDir}/lib`)
  const fallback = carried ? `\nout=$(LD_LIBRARY_PATH="\${LD_LIBRARY_PATH:+$LD_LIBRARY_PATH:}"${lib} ${node} -p process.versions.node 2>&1) && { echo carried; exit 0; }` : ''
  const probe = await execute('ssh', [...runnerSshArgs(target), `out=$(${node} -p process.versions.node 2>&1) && { echo bare; exit 0; }${fallback}\nprintf '%s\\n' "$out"; exit 1`], { signal })
  const said = probe.stdout.trim()
  if (probe.code === 0 && said === 'bare') return {}
  if (probe.code === 0 && said === 'carried') return { libraries: `${nodeDir}/lib` }
  throw new Error(nodeStartRefusal(probe.stdout || probe.stderr || `exit ${probe.code}`))
}

const machineFetch = (tool: FetchTool, url: string): string => tool === 'curl'
  ? `timeout -k 5 ${NODE_FETCH_SECONDS} curl -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 10 -o "$t/node.tar.gz" ${q(url)}`
  : `timeout -k 5 ${NODE_FETCH_SECONDS} wget -q -T 10 -t 1 -O "$t/node.tar.gz" ${q(url)}`

function notFetched(said: string, tool: FetchTool, from: string): NotFetched {
  const exit = /^exit (\d{1,3})$/.exec(said)
  if (exit === null) return { why: 'digest', tool, from }
  return exit[1] === '124' || exit[1] === '137' ? { why: 'timeout', tool, from, seconds: NODE_FETCH_SECONDS } : { why: 'failed', tool, from, exit: Number(exit[1]) }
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
  const libraries = await carriedLibraries(platform, signal, options.fetchImpl ?? fetch)
  const heldFile = (path: string, digest: string): string => `[ -f "$root/${node}/${path}" ] && [ ! -L "$root/${node}/${path}" ] && printf '%s  %s\\n' ${digest} "$root/${node}/${path}" | sha256sum -c - >/dev/null 2>&1`
  const nodeFiles = 2 + libraries.reduce((count, library) => count + library.files.length, 0)
  const verifyNode = [`[ -d "$root/${node}" ] && [ ! -L "$root/${node}" ] && [ -z "$(find "$root/${node}" -type l 2>/dev/null)" ] && [ "$(find "$root/${node}" -type f 2>/dev/null | wc -l)" -eq ${nodeFiles} ]`, heldFile('bin/node', nodeBinSha), ...libraries.map(library => heldFile(library.path, library.sha256))].join(' && ')
  const verifyBuild = `[ -d "$root/${build}" ] && [ ! -L "$root/${build}" ] && [ -z "$(find "$root/${build}" -type l 2>/dev/null)" ] && [ "$(find "$root/${build}" -type f 2>/dev/null | wc -l)" -eq ${files.length} ] && (cd "$root/${build}" && sha256sum -c - >/dev/null 2>&1 <<'SUMS'\n${sums}\nSUMS\n)`
  const [nodeState, buildState, fetchTool] = (await remote(target, `set -eu; umask 077; root=${q(root)}
if ${verifyNode}; then echo node-ok; else echo node-bad; fi
if ${verifyBuild}; then echo build-ok; else echo build-bad; fi
if command -v curl >/dev/null 2>&1; then echo curl; elif command -v wget >/dev/null 2>&1; then echo wget; else echo none; fi`, { signal })).split('\n')
  const stage = `set -eu; umask 077; root=${q(root)}; t=$(mktemp -d "$root/.stage.XXXXXX"); trap 'rm -rf "$t"' EXIT`
  const uploaded: ('node' | 'build')[] = []
  let nodeArrival: RunnerPayload['nodeArrival'] = { road: 'held' }
  let uploadedBytes = 0
  if (nodeState !== 'node-ok') {
    const pinned = `printf '%s  %s\\n' ${pin.sha256} "$t/node.tar.gz" | sha256sum -c - >/dev/null`
    const install = async (members: readonly { name: string; bytes: Buffer }[], archiveArrives: string): Promise<string> => {
      const scratch = mkdtempSync(join(tmpdir(), 'runner-node-'))
      try {
        const upload = join(scratch, 'node.tar')
        const bytes = tarOf(members)
        writeFileSync(upload, bytes, { mode: 0o600 })
        const said = await remote(target, `${stage}
mkdir "$t/node"; tar -xf - -C "$t/node"
${archiveArrives}
tar -xzf "$t/node.tar.gz" -C "$t/node" --strip-components=1 ${q(node + '/bin/node')} ${q(node + '/LICENSE')}
printf '%s  %s\\n' ${nodeBinSha} "$t/node/bin/node" | sha256sum -c - >/dev/null
${libraries.map(library => `printf '%s  %s\\n' ${library.sha256} "$t/node/${library.path}" | sha256sum -c - >/dev/null`).join('\n')}
rm -rf -- "$root/${node}"
mv -T "$t/node" "$root/${node}" 2>/dev/null || (${verifyNode})`, { signal, inputFile: upload })
        uploadedBytes += bytes.length
        return said
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
    }
    const carried = libraries.flatMap(library => library.files)
    const send = async (why: NotFetched): Promise<void> => {
      const bytes = readFileSync(archive)
      const arrival: NodeArrival = { road: 'sent', bytes: bytes.length, ...why }
      options.onNode?.(arrival)
      await install([{ name: 'node.tar.gz', bytes }, ...carried], `mv "$t/node/node.tar.gz" "$t/node.tar.gz"\n${pinned}`)
      uploaded.push('node')
      nodeArrival = arrival
    }
    if (fetchTool !== 'curl' && fetchTool !== 'wget') await send({ why: 'no-tool' })
    else {
      const said = await install(carried, `code=0; ${machineFetch(fetchTool, pin.url)} >/dev/null 2>&1 || code=$?
[ "$code" -eq 0 ] || { echo "exit $code"; exit 0; }
${pinned} 2>&1 || { echo not-pinned; exit 0; }`)
      if (said === '') {
        const arrival: NodeArrival = { road: 'fetched', tool: fetchTool, from: pin.url }
        options.onNode?.(arrival)
        nodeArrival = arrival
      } else await send(notFetched(said, fetchTool, pin.url))
    }
  }
  const started = await runnerNodeStarts(target, `${root}/${node}`, libraries.length > 0, signal)
  if (buildState !== 'build-ok') {
    const scratch = mkdtempSync(join(tmpdir(), 'runner-payload-'))
    try {
      const tar = join(scratch, 'build.tar.gz')
      const bytes = gzipSync(tarOf(files))
      writeFileSync(tar, bytes, { mode: 0o600 })
      uploadedBytes += bytes.length
      await remote(target, `${stage}
mkdir "$t/build"; tar -xzf - -C "$t/build"; cd "$t/build"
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
  return { node: `${root}/${node}/bin/node`, ...started, entry: `${root}/${build}/mercury.mjs`, uploaded, uploadedBytes, nodeArrival }
}
