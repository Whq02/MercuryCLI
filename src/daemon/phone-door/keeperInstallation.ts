import { createHash } from 'node:crypto'
import { createReadStream, lstatSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { execFileNoThrow } from '../../platform/processes/execFileNoThrow.js'
import { firstProfileHome } from '../../platform/profiles/profiles.js'
import { parsePrivateVersion } from '../../platform/update-channel/channelCore.js'
import { readCurrentVersion, resolveLayoutRoots, shimStatusStrict } from '../../platform/update-channel/installLayout.js'
import { payloadBinaryPath, readRuntimeRecord, standsInsidePayload } from '../../platform/update-channel/vendoredRuntime.js'
import { releaseVersionsDir } from '../control/handover.js'

interface Build {
  readonly script: string
  readonly node: string
  readonly tree: string
  readonly version: string
}

type Installation = 'source' | 'release'

function managedRoot(root: string): Installation | null {
  const first = realpathSync(firstProfileHome())
  if (root === join(first, 'runtime', 'builds')) {
    const current = realpathSync(join(first, 'runtime', 'current'))
    return dirname(current) === root && realpathSync(join(first, 'bin', 'mercury')) === join(current, 'mercury') ? 'source' : null
  }
  const roots = { ...resolveLayoutRoots(), versionsDir: releaseVersionsDir(first) }
  if (realpathSync(roots.versionsDir) !== root || shimStatusStrict(roots) !== 'managed') return null
  const current = readCurrentVersion(roots)
  if (!current || parsePrivateVersion(current) === null) return null
  return realpathSync(join(root, current, 'mercury.mjs')) === join(root, current, 'mercury.mjs') ? 'release' : null
}

function fileStamp(path: string): string {
  const file = lstatSync(path, { bigint: true })
  if (!file.isFile()) throw new Error('an installed file is not a regular file')
  return `${path}:${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`
}

async function digest(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

const checked = new Map<string, { stamp: string; proof: Promise<boolean> }>()

async function installed(build: Build, layout: Installation, verifier: string): Promise<boolean> {
  const dir = dirname(build.script)
  const manifest = join(dir, 'manifest.json')
  const deployment = join(dir, 'runtime-manifest.json')
  const manifestStamp = fileStamp(manifest)
  const data = JSON.parse(await readFile(manifest, 'utf8'))
  if (data.name !== 'mercury' || data.bundle !== 'mercury.mjs' || data.version !== build.version || typeof data.buildTree !== 'string' || data.buildTree.slice(0, 12) !== build.tree) return false
  const runtime = readRuntimeRecord(data)
  if (!runtime?.vendored || payloadBinaryPath(dir, runtime) !== build.node || !standsInsidePayload(dir, build.node)) return false
  const chunks: { file: string; sha256: string }[] = data.chunks
  if (!Array.isArray(chunks) || chunks.some(chunk => !/^chunk-[0-9a-f]{16}\.mjs$/.test(chunk.file))) return false
  const files = [manifest, build.script, build.node, layout === 'source' ? deployment : verifier, ...chunks.map(chunk => join(dir, chunk.file))]
  const stamp = () => files.map(fileStamp).join('\n')
  const before = stamp()
  if (fileStamp(manifest) !== manifestStamp) return false
  const verify = async (): Promise<boolean> => {
    if (layout === 'source') {
      const source = JSON.parse(await readFile(deployment, 'utf8'))
      if (source.schema !== 1 || source.dirty !== false || source.sourceTree !== data.buildTree || source.bundleSha256 !== data.bundleSha256) return false
      if ((await digest(build.script)) !== data.bundleSha256) return false
      for (const chunk of chunks) if ((await digest(join(dir, chunk.file))) !== chunk.sha256) return false
    } else {
      if (basename(dir) !== build.version || parsePrivateVersion(build.version) === null) return false
      const verified = await execFileNoThrow(process.execPath, [verifier, '--dir', dir, '--json'], { useCwd: false, timeout: 3000, stdin: 'ignore' })
      if (verified.code !== 0) return false
      const answer = JSON.parse(verified.stdout)
      if (answer.verdict?.state !== 'signed' || answer.manifestVersion !== build.version) return false
    }
    return (await digest(build.node)) === runtime.binarySha256
  }
  let evidence = checked.get(dir)
  if (evidence?.stamp !== before) {
    evidence = { stamp: before, proof: verify() }
    checked.set(dir, evidence)
  }
  let valid = false
  try {
    valid = (await evidence.proof) && stamp() === before
    return valid
  } finally {
    if (!valid && checked.get(dir) === evidence) checked.delete(dir)
  }
}

export async function sameManagedInstallation(local: Build, peer: Build, entry: string): Promise<boolean> {
  if (basename(local.script) !== 'mercury.mjs' || basename(peer.script) !== 'mercury.mjs') return false
  const root = dirname(dirname(local.script))
  if (dirname(dirname(peer.script)) !== root) return false
  const layout = managedRoot(root)
  if (!layout) return false
  const launched = realpathSync(entry)
  if (launched !== peer.script) {
    const current = join(dirname(root), 'current')
    if (layout !== 'source' || entry !== join(current, 'mercury.mjs') || launched !== join(realpathSync(current), 'mercury.mjs')) return false
  }
  const verifier = join(dirname(local.script), 'verify-artifact.mjs')
  return (await installed(local, layout, verifier)) && (await installed(peer, layout, verifier)) && managedRoot(root) === layout
}
