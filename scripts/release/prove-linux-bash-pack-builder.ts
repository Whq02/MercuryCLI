#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..', '..')
let failures = 0
const FIX_HINT = 'to fix: refuse non-Docker Linux bash packs in bundledVendorPacks / checkBundledVendorPacks in scripts/release/payloadContract.mjs'
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}${!cond ? ` | ${FIX_HINT}` : ''}`)
}

type Pack = { name: string; version: string; platform: string; binary: string; dir: string; files: string[] }
type Verdict = { ok: boolean; findings: string[]; packs: Pack[] }
type Tree = { fileCount: number; treeDigest: string }
const contract = (await import('./payloadContract.mjs')) as {
  bundledVendorPacks: (target: string) => Pack[]
  checkBundledVendorPacks: (payloadDir: string, target: string) => Verdict
  vendorPackTreeDigest: (dir: string) => Tree
}
const lock = JSON.parse(readFileSync(join(ROOT, 'vendor', 'bash.lock.json'), 'utf8')) as {
  version: string
  linuxBuilder: { image: string }
}
const sha = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex')
const own = (verdict: Verdict, pack: Pack): string[] => verdict.findings.filter(f => f.startsWith(`${pack.dir}/`) || f.startsWith(`${pack.dir} `))

function layLinuxPack(root: string, pack: Pack, recordFields: Record<string, unknown>): string {
  const dir = join(root, ...pack.dir.split('/'))
  for (const file of pack.files) {
    const full = join(dir, ...file.split('/'))
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, `fixture ${file}\n`)
  }
  const binarySha256 = sha(readFileSync(join(dir, pack.binary)))
  writeFileSync(join(dir, '.vendor-manifest.json'), '{}')
  const tree = contract.vendorPackTreeDigest(dir)
  writeFileSync(
    join(dir, '.vendor-manifest.json'),
    JSON.stringify({
      name: pack.name,
      source: 'gnu-tarball',
      platform: pack.platform,
      version: pack.version,
      binary: pack.binary,
      binarySha256,
      ...tree,
      ...recordFields,
    }),
  )
  return dir
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'linux-bash-builder-')))
try {
  for (const target of ['linux-x64', 'linux-arm64'] as const) {
    const pack = contract.bundledVendorPacks(target).find(p => p.name === 'bash')
    if (pack === undefined) {
      check(`${target}: payload contract declares bash pack`, false)
      continue
    }
    const nativePayload = join(scratch, `${target}-native`)
    layLinuxPack(nativePayload, pack, {
      builder: 'native',
      toolchain: 'native (gcc 13.3.0); musl 1.2.6 (built from pinned musl-1.2.6.tar.gz)',
    })
    const nativeFindings = own(contract.checkBundledVendorPacks(nativePayload, target), pack)
    check(
      `${target}: a natively built bash pack is refused for release packaging with Docker instructions`,
      nativeFindings.some(f => /Docker/i.test(f) && f.includes(lock.linuxBuilder.image)),
      nativeFindings.join('; ') || 'no finding raised for native bash pack',
    )

    const dockerPayload = join(scratch, `${target}-docker`)
    layLinuxPack(dockerPayload, pack, {
      builder: lock.linuxBuilder.image,
      toolchain: `gcc (Alpine 15.2.0) 15.2.0; musl-dev-1.2.6-r3; ${lock.linuxBuilder.image}`,
    })
    const dockerFindings = own(contract.checkBundledVendorPacks(dockerPayload, target), pack)
    check(
      `${target}: a bash pack built with the pinned Docker image is accepted`,
      dockerFindings.length === 0,
      dockerFindings.join('; '),
    )

    const legacyDockerPayload = join(scratch, `${target}-legacy-docker`)
    layLinuxPack(legacyDockerPayload, pack, {
      toolchain: `gcc (Alpine 15.2.0) 15.2.0; musl-dev-1.2.6-r3; ${lock.linuxBuilder.image}`,
    })
    const legacyFindings = own(contract.checkBundledVendorPacks(legacyDockerPayload, target), pack)
    check(
      `${target}: an existing Docker-built bash pack naming the pinned image in toolchain is accepted`,
      legacyFindings.length === 0,
      legacyFindings.join('; '),
    )
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nprove-linux-bash-pack-builder: green' : `\nprove-linux-bash-pack-builder: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
