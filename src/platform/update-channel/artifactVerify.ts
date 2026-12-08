import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { PayloadNameError, payloadDigestOf } from './payloadDigest.js'
import {
  describeSignatureVerdict,
  verifySignatureBlock,
  type SignatureVerdict,
} from './artifactSigning.js'
import type { InstallProvenanceKind } from './installProvenance.js'
import { trustedSigningKeys, type TrustedSigningKey } from './signingTrust.js'
import { checkVendoredRuntime, readRuntimeRecord } from './vendoredRuntime.js'
import { checkVendoredPython, readPythonRecord } from './vendoredPython.js'

type VerifyDepth = 'fast' | 'deep'

export interface PayloadVerification {
  verdict: SignatureVerdict
  depth: VerifyDepth
  unevaluated: string[]
  manifestVersion: string | null
}

const CLI_CHUNK_NAME = /^chunk-[0-9a-f]{16}\.mjs$/

const CHUNK_SET_LINE = /\n\/\/# mercury-chunks sha256:([0-9a-f]{64})\n$/

export function chunkSetDigest(chunks: readonly { name: string; sha256: string }[]): string {
  const h = createHash('sha256')
  for (const chunk of [...chunks].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) h.update(`${chunk.name}\n${chunk.sha256}\n`)
  return h.digest('hex')
}

export function withChunkSetLine(entry: string, digest: string): string {
  return `${entry.endsWith('\n') ? entry : `${entry}\n`}//# mercury-chunks sha256:${digest}\n`
}

function chunkSetFault(dir: string, primary: string, primaryBytes: Buffer): string | null {
  const named = CHUNK_SET_LINE.exec(primaryBytes.subarray(-128).toString('latin1'))
  if (named === null) return null
  try {
    const chunks: { name: string; sha256: string }[] = []
    for (const name of readdirSync(dir).filter(name => CLI_CHUNK_NAME.test(name))) {
      const path = join(dir, name)
      if (!lstatSync(path).isFile()) return `the chunk ${name} beside ${primary} is not a regular file`
      chunks.push({ name, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') })
    }
    const actual = chunkSetDigest(chunks)
    if (actual === named[1]) return null
    return `the ${chunks.length} chunk file(s) beside ${primary} are not the set it was built with (it names ${named[1]!.slice(0, 12)}…, they hash to ${actual.slice(0, 12)}…)`
  } catch (error) {
    return `the chunk files beside ${primary} could not be checked: ${error instanceof Error ? error.message : String(error)}`
  }
}

function declaredPrimary(manifest: Record<string, unknown>): string | null {
  const rl = manifest.releaseLayout
  if (typeof rl === 'object' && rl !== null) {
    const primary = (rl as { primary?: { path?: unknown } }).primary
    if (typeof primary?.path === 'string') return primary.path
  }
  return typeof manifest.bundle === 'string' ? manifest.bundle : null
}

export function verifyPayloadDir(
  dir: string,
  opts: { depth?: VerifyDepth; roster?: TrustedSigningKey[] } = {},
): PayloadVerification {
  const depth: VerifyDepth = opts.depth ?? 'fast'
  const roster = opts.roster ?? trustedSigningKeys()
  const unevaluated = depth === 'fast' ? ['whole-payload digest (deep verification evaluates it)'] : []

  const manifestPath = join(dir, 'manifest.json')
  if (!existsSync(manifestPath)) {
    return {
      verdict: { state: 'malformed', note: `no manifest.json in ${dir} — not a release payload` },
      depth,
      unevaluated,
      manifestVersion: null,
    }
  }
  let manifest: Record<string, unknown>
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
  } catch (e) {
    return {
      verdict: { state: 'malformed', note: `manifest.json unreadable: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}` },
      depth,
      unevaluated,
      manifestVersion: null,
    }
  }
  const manifestVersion = typeof manifest.version === 'string' ? manifest.version : null

  const runtime = readRuntimeRecord(manifest)
  if (runtime?.vendored) {
    const carried = checkVendoredRuntime(dir, runtime, { digest: depth === 'deep' })
    if (carried.state !== 'ok') {
      return { verdict: { state: 'tampered', note: carried.note }, depth, unevaluated, manifestVersion }
    }
    if (depth === 'fast') unevaluated.push('vendored runtime binary digest (deep verification evaluates it)')
  }
  const python = readPythonRecord(manifest)
  if (python?.vendored) {
    const carried = checkVendoredPython(dir, python, { digest: depth === 'deep' })
    if (carried.state !== 'ok') {
      return { verdict: { state: 'tampered', note: carried.note }, depth, unevaluated, manifestVersion }
    }
    if (depth === 'fast') unevaluated.push('vendored python interpreter digest (deep verification evaluates it)')
  }

  if (manifest.signing === undefined || manifest.signing === null) {
    return { verdict: { state: 'unsigned' }, depth, unevaluated, manifestVersion }
  }

  const primary = declaredPrimary(manifest)
  let primarySha256: string | null = null
  if (primary !== null) {
    const primaryPath = join(dir, primary)
    if (!existsSync(primaryPath)) {
      return {
        verdict: { state: 'tampered', note: `declared primary ${primary} is absent from the payload` },
        depth,
        unevaluated,
        manifestVersion,
      }
    }
    const primaryBytes = readFileSync(primaryPath)
    primarySha256 = createHash('sha256').update(primaryBytes).digest('hex')
    const fault = chunkSetFault(dir, primary, primaryBytes)
    if (fault !== null) return { verdict: { state: 'tampered', note: fault }, depth, unevaluated, manifestVersion }
  }

  let payloadDigest: string | null = null
  if (depth === 'deep') {
    try {
      payloadDigest = payloadDigestOf(dir)
    } catch (e) {
      if (e instanceof PayloadNameError) {
        return { verdict: { state: 'tampered', note: e.message }, depth, unevaluated, manifestVersion }
      }
      return {
        verdict: { state: 'malformed', note: `payload tree unreadable for the digest walk: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}` },
        depth,
        unevaluated,
        manifestVersion,
      }
    }
  }

  const verdict = verifySignatureBlock(
    manifest.signing,
    { manifestVersion, primarySha256, payloadDigest },
    roster,
  )
  return { verdict, depth, unevaluated, manifestVersion }
}


interface SignatureCheckRow {
  status: 'ok' | 'warn' | 'fail' | 'info'
  evidence: string
  fix?: string
}

export function artifactSignatureCheck(
  provenance: { kind: InstallProvenanceKind; activeRoot: string },
  depth: VerifyDepth,
  roster?: TrustedSigningKey[],
): SignatureCheckRow {
  if (provenance.kind === 'development') {
    return {
      status: 'info',
      evidence:
        'development build — signatures are produced at packaging time (scripts/release/package.mjs); there is no release payload here to verify',
    }
  }
  if (provenance.kind === 'unknown') {
    return {
      status: 'info',
      evidence: 'installation shape unrecognized — no release payload manifest to verify a signature against',
    }
  }
  const result = verifyPayloadDir(provenance.activeRoot, { depth, roster })
  const depthNote =
    depth === 'fast'
      ? 'fast depth: primary bundle bytes bound; the deep probe evaluates the whole payload tree'
      : 'deep: whole payload tree bound to the signed digest'
  const evidence = `${describeSignatureVerdict(result.verdict)} · ${depthNote}`
  switch (result.verdict.state) {
    case 'signed':
      return { status: 'ok', evidence }
    case 'unsigned':
      return {
        status: 'warn',
        evidence,
        fix: 'Run `mercury update`, or download a signed release from github.com/Whq02/MercuryCLI/releases.',
      }
    case 'unrecognized-key':
      return {
        status: 'warn',
        evidence,
        fix: 'a trusted payload is signed by the Mercury release key compiled into this build (the roster in src/platform/update-channel/signingTrust.ts); one signed by another key is unattested — re-download from github.com/Whq02/MercuryCLI/releases',
      }
    case 'tampered':
      return {
        status: 'fail',
        evidence,
        fix: 're-download or reinstall the release archive — the payload does not match what was signed',
      }
    case 'malformed':
      return {
        status: 'fail',
        evidence,
        fix: 'the signing block is undecodable — re-download the release archive and report it if this repeats',
      }
  }
}
