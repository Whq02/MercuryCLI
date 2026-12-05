import { spawnSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

if (!process.env.MERCURY_CONFIG_DIR) throw new Error('A scratch MERCURY_CONFIG_DIR is required')
mkdirSync(process.env.MERCURY_CONFIG_DIR, { recursive: true })
const { TENSORFOLD_RELEASE, TENSORFOLD_RELEASE_BASE } = await import('../../src/models/tensorfold/starting.ts')
const { tensorFoldInstallPlan } = await import('../../src/models/tensorfold/install.ts')
const { TENSORFOLD_CARDS, TENSORFOLD_HOST_VERSION, TENSORFOLD_RELEASE_ARCHIVES, TENSORFOLD_RELEASE_PUBLIC_KEY, TENSORFOLD_RELEASE_SIGNED_PREFIX, tensorFoldEngineScript, tensorFoldHostRecipes } = await import('../../src/models/hosting/tensorfoldRelease.ts')

let checks = 0
let failures = 0
const check = (name: string, truth: boolean, detail = ''): void => {
  checks++
  if (!truth) failures++
  console.log((truth ? 'PASS ' : 'FAIL ') + name + (!truth && detail ? ' — ' + detail.slice(0, 400) : ''))
}
const fixtures = join(import.meta.dir, 'fixtures')
const scratch = mkdtempSync(join(process.env.MERCURY_CONFIG_DIR, 'tensorfold-pin-'))
const key = createPublicKey('-----BEGIN PUBLIC KEY-----\n' + TENSORFOLD_RELEASE_PUBLIC_KEY + '\n-----END PUBLIC KEY-----\n')
const signedBy = (sidecar: Buffer, signature: Buffer): boolean => signature.length === 64 && verify(null, Buffer.concat([Buffer.from(TENSORFOLD_RELEASE_SIGNED_PREFIX), sidecar]), key, signature)
const read = (name: string): Buffer | undefined => existsSync(join(fixtures, name)) ? readFileSync(join(fixtures, name)) : undefined
const archiveOf = (platform: string): string => 'tensorfold-' + TENSORFOLD_RELEASE + '-' + platform + '.tar.gz'
const arches = [{ name: 'x86_64', uname: 'x86_64', node: 'x64' }, { name: 'aarch64', uname: 'aarch64', node: 'arm64' }] as const
const machineCodeName = 'tensorfold-' + TENSORFOLD_RELEASE + '-machine-code.json'
const archivesAt = process.argv.indexOf('--archives')
const archivesDir = archivesAt >= 0 && process.argv[archivesAt + 1] ? resolve(process.argv[archivesAt + 1]!) : undefined

type Listing = { archive: string; bytes: number; sha256: string; containers: Record<string, number> }
const listed = (() => {
  try {
    return JSON.parse(read(machineCodeName)?.toString('utf8') ?? 'null') as { release: string; archives: Record<string, Listing> } | null
  } catch {
    return null
  }
})()
const runsOn = (image: string, capability: string): boolean => {
  const [major, minor] = capability.split('.').map(Number) as [number, number]
  const elf = /^sm_(\d+)(a?)$/.exec(image)
  if (elf !== null) return elf[2] === 'a' ? Number(elf[1]) === major * 10 + minor : Math.floor(Number(elf[1]) / 10) === major && Number(elf[1]) % 10 <= minor
  const ptx = /^compute_(\d+)$/.exec(image)
  return ptx !== null && Number(ptx[1]) <= major * 10 + minor
}
const containersRunning = (containers: Record<string, number>, capability: string): number => Object.entries(containers).reduce((sum, [images, count]) => sum + (images.split(' ').some(image => runsOn(image, capability)) ? count : 0), 0)
const containerCount = (containers: Record<string, number>): number => Object.values(containers).reduce((sum, count) => sum + count, 0)
const imagesOf = (containers: Record<string, number>): string[] => [...new Set(Object.keys(containers).flatMap(images => images.split(' ')))]
const smsHeld = (containers: Record<string, number>): number[] => [...new Set(imagesOf(containers).flatMap(image => /^sm_(\d+)a?$/.exec(image)?.[1] ?? []).map(Number))].sort((a, b) => a - b)
const listWords = (items: readonly string[]): string => items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1]
const sorted = (containers: Record<string, number>): string => JSON.stringify(Object.entries(containers).sort(([a], [b]) => a.localeCompare(b)))

const MAGIC = Buffer.from([0x50, 0xed, 0x55, 0xba])
function fatbinContainers(bytes: Buffer): Record<string, number> {
  const found: Record<string, number> = {}
  let at = bytes.indexOf(MAGIC)
  while (at >= 0) {
    const header = at + 16 <= bytes.length ? bytes.readUInt16LE(at + 6) : 0
    const end = header >= 16 ? at + header + Number(bytes.readBigUInt64LE(at + 8)) : -1
    const images: string[] = []
    let entry = at + header
    let whole = header >= 16 && end <= bytes.length
    while (whole && entry < end) {
      if (end - entry < 32) {
        whole = false
        break
      }
      const entryHeader = bytes.readUInt32LE(entry + 4)
      const next = entry + entryHeader + Number(bytes.readBigUInt64LE(entry + 8))
      if (entryHeader < 32 || next > end) {
        whole = false
        break
      }
      const kind = bytes.readUInt16LE(entry)
      const sm = bytes.readUInt32LE(entry + 28)
      const specific = entryHeader >= 44 && (bytes.readUInt32LE(entry + 40) & (1 << 20)) !== 0
      images.push(kind === 2 ? 'sm_' + sm + (specific ? 'a' : '') : kind === 1 ? 'compute_' + sm : 'kind' + kind + '_' + sm)
      entry = next
    }
    if (whole && images.length > 0) {
      found[images.join(' ')] = (found[images.join(' ')] ?? 0) + 1
      at = bytes.indexOf(MAGIC, end)
    } else at = bytes.indexOf(MAGIC, at + 4)
  }
  return found
}

try {
  check('the release has one owner: the pod table reads the pin, a dotted number, and both roads fetch from its tag', TENSORFOLD_HOST_VERSION === TENSORFOLD_RELEASE && /^\d+\.\d+\.\d+$/.test(TENSORFOLD_RELEASE) && TENSORFOLD_RELEASE_BASE === 'https://github.com/ashhart/TensorFold/releases/download/v' + TENSORFOLD_RELEASE, 'make TENSORFOLD_HOST_VERSION in src/models/hosting/tensorfoldRelease.ts equal TENSORFOLD_RELEASE in src/models/tensorfold/starting.ts: ' + TENSORFOLD_HOST_VERSION + ' ' + TENSORFOLD_RELEASE + ' ' + TENSORFOLD_RELEASE_BASE)
  const expected = [...arches.flatMap(arch => [archiveOf(TENSORFOLD_RELEASE_ARCHIVES[arch.name].platform) + '.sha256', archiveOf(TENSORFOLD_RELEASE_ARCHIVES[arch.name].platform) + '.sha256.sig']), machineCodeName].sort()
  const held = readdirSync(fixtures).filter(name => name.startsWith('tensorfold-')).sort()
  check('the fixtures folder holds the signed checksums and the machine-code listing of the pinned release and of no other: ' + expected.join(' '), held.join(' ') === expected.join(' '), 'replace the tensorfold-* files in scripts/host/fixtures with the signed checksums of the pinned release and its machine-code listing; holds ' + held.join(' '))

  const script = tensorFoldEngineScript(tensorFoldHostRecipes()[0]!, '/workspace/mercury-host/pin')
  const lines = script.split('\n').map(line => line.trim())
  const from = lines.findIndex(line => line.startsWith('case "$(uname -m)" in'))
  const to = lines.findIndex(line => line.startsWith('archive="tensorfold-'))
  const verifier = ['> release-key.pem', '> signed-checksum', 'openssl pkeyutl -verify', '"$expected  $archive"'].map(needle => lines.find(line => line.includes(needle)))
  check('the pod script still carries its four verifier lines after the lines that choose the archive and its digest by CPU', from >= 0 && to > from && verifier.every(line => line !== undefined) && script.includes("base='" + TENSORFOLD_RELEASE_BASE + "/'\"$archive\""), JSON.stringify({ from, to, verifier: verifier.map(line => line !== undefined) }) + ' | restore the archive and verifier lines in tensorFoldEngineScript, src/models/hosting/tensorfoldRelease.ts')
  const bin = join(scratch, 'bin'); mkdirSync(bin)
  writeFileSync(join(bin, 'uname'), '#!/bin/bash\necho "$FIXTURE_UNAME"\n', { mode: 0o755 })
  const product = (work: string, uname: string): { status: number | null; out: string } => {
    writeFileSync(join(work, 'verify.sh'), ['set -e', ...lines.slice(from, to + 1), ...verifier.map(line => line ?? 'exit 97'), 'echo "VERIFIED $archive $expected"', ''].join('\n'))
    const run = spawnSync('bash', ['verify.sh'], { cwd: work, encoding: 'utf8', env: { ...process.env, PATH: bin + ':' + process.env.PATH, FIXTURE_UNAME: uname }, timeout: 60_000 })
    return { status: run.status, out: (run.stdout + run.stderr).trim() }
  }

  for (const arch of arches) {
    const pinned = TENSORFOLD_RELEASE_ARCHIVES[arch.name]
    const archive = archiveOf(pinned.platform)
    const sidecar = read(archive + '.sha256')
    const signature = read(archive + '.sha256.sig')
    const text = sidecar?.toString('utf8') ?? ''
    check(arch.name + ': the fixture is the release\'s own line, the pinned digest and the pinned archive name and nothing else', text === pinned.sha256 + '  ' + archive + '\n' && /^[a-f0-9]{64}$/.test(pinned.sha256) && pinned.platform === 'linux-' + arch.name, 'align TENSORFOLD_RELEASE_ARCHIVES in src/models/hosting/tensorfoldRelease.ts with the sha256 fixture in scripts/host/fixtures: ' + JSON.stringify(text))
    check(arch.name + ': its signature verifies under the pinned key over the signed prefix (Node Ed25519)', sidecar !== undefined && signature !== undefined && signedBy(sidecar, signature), 'the fixture signature must verify under TENSORFOLD_RELEASE_PUBLIC_KEY in src/models/hosting/tensorfoldRelease.ts: sidecar ' + (sidecar?.length ?? 'absent') + ' B, signature ' + (signature?.length ?? 'absent') + ' B')
    const other = sidecar === undefined ? undefined : Buffer.from(text.replace(/^./, first => first === '0' ? '1' : '0'))
    check(arch.name + ': the same signature does not cover a line whose digest differs in one character, nor the line without the prefix', sidecar !== undefined && signature !== undefined && other !== undefined && !signedBy(other, signature) && !(signature.length === 64 && verify(null, sidecar, key, signature)), 'the signature must cover TENSORFOLD_RELEASE_SIGNED_PREFIX plus the line, as set in src/models/hosting/tensorfoldRelease.ts')
    const listing = listed?.archives[arch.name]
    check(arch.name + ': the machine-code listing is of the pinned release, its archive, the signed digest and the pinned size', listed?.release === TENSORFOLD_RELEASE && listing?.archive === archive && listing.sha256 === pinned.sha256 && listing.bytes === pinned.bytes && text.startsWith(listing.sha256 + '  '), 'align TENSORFOLD_RELEASE_ARCHIVES (sha256, bytes) in src/models/hosting/tensorfoldRelease.ts with scripts/host/fixtures/' + machineCodeName + ': ' + JSON.stringify({ release: listed?.release, archive: listing?.archive, sha256: listing?.sha256, bytes: listing?.bytes, pinned }))
    const local = tensorFoldInstallPlan({ platform: 'linux', gpu: { name: 'NVIDIA GeForce RTX 4090', memoryBytes: 24 * 1024 ** 3, driver: '580.95', cuda: '13' } }, { platform: 'linux', arch: arch.node, home: '/home/u' })
    check(arch.name + ': the local install road fetches the archive the signed line names, and its checksum file, from the pinned tag', local.kind === 'archive' && text.endsWith('  ' + local.archive + '\n') && local.commands.includes('curl -fLO ' + TENSORFOLD_RELEASE_BASE + '/' + archive) && local.commands.includes('curl -fLO ' + TENSORFOLD_RELEASE_BASE + '/' + archive + '.sha256') && local.commands.includes('sha256sum -c ' + archive + '.sha256'), 'tensorFoldInstallPlan in src/models/tensorfold/install.ts must fetch the pinned archive and checksum from TENSORFOLD_RELEASE_BASE: ' + JSON.stringify(local))
    const work = join(scratch, arch.name); mkdirSync(work)
    for (const name of held.filter(name => name.startsWith(archive))) writeFileSync(join(work, name), readFileSync(join(fixtures, name)))
    const good = product(work, arch.uname)
    check(arch.name + ': the pod script\'s own lines choose this archive and digest for the CPU and verify the fixture under the pinned key (real openssl)', good.status === 0 && good.out.endsWith('VERIFIED ' + archive + ' ' + pinned.sha256), 'the archive-choice and verifier lines of tensorFoldEngineScript, src/models/hosting/tensorfoldRelease.ts, must verify the fixture: ' + good.status + ' ' + good.out)
    if (signature !== undefined) writeFileSync(join(work, archive + '.sha256.sig'), Buffer.from(signature.map((byte, index) => index === 7 ? byte ^ 0xff : byte)))
    const tampered = product(work, arch.uname)
    check(arch.name + ': the same lines stop on a signature with one byte changed', signature !== undefined && tampered.status === 1 && tampered.out.includes('Release signature verification failed') && !tampered.out.includes('VERIFIED'), 'the verifier lines of tensorFoldEngineScript, src/models/hosting/tensorfoldRelease.ts, must exit 1 and print Release signature verification failed: ' + tampered.status + ' ' + tampered.out)
    if (archivesDir !== undefined && listing !== undefined) {
      const file = join(archivesDir, archive)
      const bytes = existsSync(file) ? readFileSync(file) : Buffer.alloc(0)
      check(arch.name + ': the archive in ' + archivesDir + ' is the pinned size and digest', bytes.length === pinned.bytes && createHash('sha256').update(bytes).digest('hex') === pinned.sha256, 'fetch ' + TENSORFOLD_RELEASE_BASE + '/' + archive + ' into ' + archivesDir + '; holds ' + bytes.length + ' B')
      const unpacked = join(scratch, 'unpacked-' + arch.name); mkdirSync(unpacked)
      const top = archive.replace(/\.tar\.gz$/, '')
      const tar = spawnSync('tar', ['-xzf', file, '-C', unpacked, top + '/bin/tensorfold-native'], { encoding: 'utf8', timeout: 300_000 })
      const walked = tar.status === 0 ? fatbinContainers(readFileSync(join(unpacked, top, 'bin', 'tensorfold-native'))) : {}
      check(arch.name + ': the CUDA fatbins of bin/tensorfold-native in the archive are the listing, container by container', tar.status === 0 && sorted(walked) === sorted(listing.containers), 'write what the archive holds into scripts/host/fixtures/' + machineCodeName + ': ' + sorted(walked) + ' ' + (tar.stderr ?? '').trim())
    }
  }

  const listings = arches.flatMap(arch => listed?.archives[arch.name] ?? [])
  check('both archives list CUDA machine code in every container and no PTX', listings.length === arches.length && listings.every(listing => containerCount(listing.containers) > 0 && imagesOf(listing.containers).every(image => /^sm_\d+a?$/.test(image))), 'scripts/host/fixtures/' + machineCodeName + ' must list each archive\'s fatbin containers: ' + JSON.stringify(listings.map(listing => listing.containers)))
  for (const card of TENSORFOLD_CARDS) {
    const running = listings.map(listing => containersRunning(listing.containers, card.capability))
    const runs = listings.length > 0 && listings.every((listing, index) => running[index] === containerCount(listing.containers))
    const none = listings.length > 0 && running.every(count => count === 0)
    const sm = 'sm_' + card.capability.replace('.', '')
    const named = /^sm_(\d+) kernels /.exec(card.evidence)?.[1]
    const evidence = card.class === 'refused'
      ? none && card.evidence === 'the ' + TENSORFOLD_RELEASE + ' archive holds no ' + sm + ' machine code and no PTX'
      : runs && (named === undefined || (listings.every(listing => smsHeld(listing.containers).includes(Number(named))) && runsOn('sm_' + named, card.capability)))
    check(card.gpu + ' (' + card.capability + ', ' + card.class + '): ' + (card.class === 'refused' ? 'no container holds machine code it runs, and its evidence says so' : 'every container holds machine code it runs, and an SM its evidence names is one the archive holds for it'), (card.class === 'refused' ? none : runs) && evidence, 'set the class and evidence of ' + card.gpu + ' in TENSORFOLD_CARDS, src/models/hosting/tensorfoldRelease.ts, by what scripts/host/fixtures/' + machineCodeName + ' holds (NVIDIA: an sm_XY image runs on X.Z for Z >= Y, an sm_XYa image on X.Y alone): containers running it ' + JSON.stringify(running) + ' · evidence ' + JSON.stringify(card.evidence))
  }
  const gate = lines.find(line => line.startsWith('case "$capability" in ')) ?? ''
  const gated = /^case "\$capability" in ([^)]*)\)/.exec(gate)?.[1]?.split('|') ?? []
  const offered = [...new Set(TENSORFOLD_CARDS.filter(card => card.class !== 'refused').map(card => card.capability))]
  const heldWords = listWords(listings.length > 0 ? smsHeld(listings[0]!.containers).map(held => 'sm_' + held) : [])
  check('the pod script admits exactly the capabilities of the offered cards and names the machine code the archive holds: ' + heldWords, gated.length === offered.length && offered.every(capability => gated.includes(capability)) && listings.every(listing => listWords(smsHeld(listing.containers).map(held => 'sm_' + held)) === heldWords) && gate.includes('(its archive holds ' + heldWords + ' machine code and no PTX)'), 'the capability gate of tensorFoldEngineScript, src/models/hosting/tensorfoldRelease.ts, must list ' + offered.join('|') + ' and name ' + heldWords + ': ' + gate)
  console.log('TENSORFOLD RELEASE PIN ' + (failures === 0 ? 'GREEN' : 'RED') + ' · ' + checks + ' checks · ' + failures + ' failed · the pin ' + TENSORFOLD_RELEASE + ', its two digests and sizes, its two signed fixtures, the archive names of both install roads and the card table against ' + (archivesDir !== undefined ? 'the archives in ' + archivesDir : 'the machine-code listing'))
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
process.exit(failures === 0 ? 0 : 1)
