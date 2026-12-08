#!/usr/bin/env bun
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  canonicalStatementBytes,
  keyIdOf,
  parseStatement,
  signStatement,
  verifySignatureBlock,
  type SigningStatementV1,
} from '../../src/platform/update-channel/artifactSigning.js'
import { chunkSetDigest, verifyPayloadDir, withChunkSetLine } from '../../src/platform/update-channel/artifactVerify.js'
import type { TrustedSigningKey } from '../../src/platform/update-channel/signingTrust.js'
// @ts-expect-error — the packager-side authority is plain .mjs (no types); the
import { readCompatFloor, releaseLayoutSection } from '../release/payloadContract.mjs'

{
  const i = process.argv.indexOf('--key-id')
  if (i !== -1) {
    const b64 = process.argv[i + 1]
    if (!b64) {
      console.error('usage: prove-artifact-signing.ts --key-id <spki-der-base64>')
      process.exit(2)
    }
    console.log(keyIdOf(b64))
    process.exit(0)
  }
}

let failures = 0
const SIGNING_FAIL_HINT =
  'to fix, change parseStatement, canonicalStatementBytes, signStatement or verifySignatureBlock in src/platform/update-channel/artifactSigning.ts, verifyPayloadDir in src/platform/update-channel/artifactVerify.ts, or releaseLayoutSection in scripts/release/payloadContract.mjs'
const check = (label: string, ok: boolean, detail = ''): void => {
  const shown = ok ? '' : detail ? `${detail}; ${SIGNING_FAIL_HINT}` : SIGNING_FAIL_HINT
  console.log(`  ${ok ? '✓' : '✗'} ${label}${shown ? ` — ${shown}` : ''}`)
  if (!ok) failures++
}

console.log('artifact signing — round-trip + tamper red-path (ephemeral keys)')

const SCRATCH = mkdtempSync(join(tmpdir(), 'artifact-signing-'))

const pair = generateKeyPairSync('ed25519')
const stranger = generateKeyPairSync('ed25519')
const pemOf = (p: typeof pair): string => p.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
const rosterOf = (p: typeof pair, label: string): TrustedSigningKey => {
  const spki = p.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  return { keyId: keyIdOf(spki), publicKeySpkiB64: spki, label }
}
const roster = [rosterOf(pair, 'ephemeral prover key')]

const sha256Of = (text: string): string => createHash('sha256').update(text).digest('hex')

function buildFixturePayload(name: string, opts: { sign?: boolean; licenseId?: string | null; members?: Record<string, string>; chunks?: Record<string, string> } = {}): string {
  const dir = join(SCRATCH, name)
  mkdirSync(dir, { recursive: true })
  const entry = `// fixture bundle ${name}\nconsole.log('mercury fixture')\n`
  const chunks = Object.entries(opts.chunks ?? {})
  for (const [chunk, body] of chunks) writeFileSync(join(dir, chunk), body)
  writeFileSync(join(dir, 'mercury.mjs'), opts.chunks === undefined ? entry : withChunkSetLine(entry, chunkSetDigest(chunks.map(([chunk, body]) => ({ name: chunk, sha256: sha256Of(body) })))))
  writeFileSync(join(dir, 'mercury'), '#!/bin/sh\nexit 0\n')
  for (const [member, body] of Object.entries(opts.members ?? {})) writeFileSync(join(dir, member), body)
  const manifest: Record<string, unknown> = {
    schema: 2,
    name: 'mercury',
    version: '9.9.9-beta.1',
    buildTree: 'f'.repeat(40),
    bundle: 'mercury.mjs',
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  const rl = releaseLayoutSection(dir, 'macos-arm64', readCompatFloor()) as {
    primary: { sha256: string }
    payloadDigest: string
  }
  manifest.releaseLayout = rl
  if (opts.sign !== false) {
    const statement: SigningStatementV1 = {
      schema: 1,
      name: 'mercury',
      version: '9.9.9-beta.1',
      channel: 'private',
      target: 'macos-arm64',
      packagedAt: '2026-08-22T00:00:00.000Z',
      buildTree: 'f'.repeat(40),
      primarySha256: rl.primary.sha256,
      payloadDigest: rl.payloadDigest,
      licenseId: opts.licenseId ?? null,
    }
    manifest.signing = signStatement(statement, pemOf(pair))
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  return dir
}

try {
  const stmt: SigningStatementV1 = {
    schema: 1,
    name: 'mercury',
    version: '1.2.3-beta.4',
    channel: 'private',
    target: 'linux-x64',
    packagedAt: '2026-08-22T01:02:03.000Z',
    buildTree: null,
    primarySha256: 'a'.repeat(64),
    payloadDigest: 'b'.repeat(64),
    licenseId: 'LIC-42',
  }
  const expectCanonical =
    '{"schema":1,"name":"mercury","version":"1.2.3-beta.4","channel":"private","target":"linux-x64","packagedAt":"2026-08-22T01:02:03.000Z","buildTree":null,"primarySha256":"' +
    'a'.repeat(64) +
    '","payloadDigest":"' +
    'b'.repeat(64) +
    '","licenseId":"LIC-42"}'
  check('canonical statement bytes are the pinned key-order JSON', canonicalStatementBytes(stmt).toString('utf8') === expectCanonical)
  check(
    'statement parser refuses an unknown key (it would escape the signature)',
    parseStatement({ ...stmt, extra: 1 }).state === 'malformed',
  )
  check('statement parser refuses a non-hex digest', parseStatement({ ...stmt, payloadDigest: 'z'.repeat(64) }).state === 'malformed')

  const block = signStatement(stmt, pemOf(pair))
  check('sign → verify round-trips to signed under the ephemeral roster', verifySignatureBlock(block, { manifestVersion: stmt.version, primarySha256: stmt.primarySha256, payloadDigest: stmt.payloadDigest }, roster).state === 'signed')
  check('keyId law: block.keyId = sha256(spki)[:16]', block.keyId === keyIdOf(block.publicKeySpkiB64) && block.keyId.length === 16)
  check('licenseId rides inside the signed statement (the attribution seam)', block.statement.licenseId === 'LIC-42')
  check(
    'a non-ed25519 key is refused at signing time',
    (() => {
      try {
        const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
        signStatement(stmt, rsa.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString())
        return false
      } catch {
        return true
      }
    })(),
  )

  const flippedSig = { ...block, signatureB64: Buffer.from(Buffer.from(block.signatureB64, 'base64').map((b, i) => (i === 0 ? b ^ 1 : b))).toString('base64') }
  check('a flipped signature bit is tampered', verifySignatureBlock(flippedSig, { manifestVersion: null, primarySha256: null, payloadDigest: null }, roster).state === 'tampered')
  const editedStatement = { ...block, statement: { ...block.statement, version: '9.9.9-beta.9' } }
  check('an edited statement no longer verifies (tampered)', verifySignatureBlock(editedStatement, { manifestVersion: null, primarySha256: null, payloadDigest: null }, roster).state === 'tampered')
  check('a bundle-hash mismatch is tampered with the named bind', (() => {
    const v = verifySignatureBlock(block, { manifestVersion: stmt.version, primarySha256: 'c'.repeat(64), payloadDigest: null }, roster)
    return v.state === 'tampered' && v.note.includes('primary bundle bytes differ')
  })())
  const strangerBlock = signStatement(stmt, pemOf(stranger))
  check('a VALID signature under an un-rostered key is unrecognized-key, never signed', verifySignatureBlock(strangerBlock, { manifestVersion: null, primarySha256: null, payloadDigest: null }, roster).state === 'unrecognized-key')
  check('re-signed-by-stranger block with stranger key in roster IS signed (trust is the roster, not the artifact)', verifySignatureBlock(strangerBlock, { manifestVersion: null, primarySha256: null, payloadDigest: null }, [rosterOf(stranger, 'stranger')]).state === 'signed')
  check('absent block is unsigned', verifySignatureBlock(undefined, { manifestVersion: null, primarySha256: null, payloadDigest: null }, roster).state === 'unsigned')
  check('keyId spoof (declared ≠ embedded) is tampered', verifySignatureBlock({ ...block, keyId: '0'.repeat(16) }, { manifestVersion: null, primarySha256: null, payloadDigest: null }, roster).state === 'tampered')

  const signedDir = buildFixturePayload('signed')
  check('fixture payload verifies signed at fast depth', verifyPayloadDir(signedDir, { depth: 'fast', roster }).verdict.state === 'signed')
  check('fixture payload verifies signed at deep depth', verifyPayloadDir(signedDir, { depth: 'deep', roster }).verdict.state === 'signed')
  check('fast depth names the unevaluated payload digest honestly', verifyPayloadDir(signedDir, { depth: 'fast', roster }).unevaluated.length === 1)
  check('the compiled (empty-production) roster reports unrecognized-key for the ephemeral signature', verifyPayloadDir(signedDir, { depth: 'fast' }).verdict.state === 'unrecognized-key')

  const tamperedBundle = buildFixturePayload('tampered-bundle')
  writeFileSync(join(tamperedBundle, 'mercury.mjs'), '// tampered bytes\n')
  check('a tampered primary bundle is tampered at FAST depth', verifyPayloadDir(tamperedBundle, { depth: 'fast', roster }).verdict.state === 'tampered')

  const tamperedMember = buildFixturePayload('tampered-member')
  writeFileSync(join(tamperedMember, 'mercury'), '#!/bin/sh\nrm -rf /somewhere-else\n')
  check('a tampered non-primary member passes fast (the stated depth limit)', verifyPayloadDir(tamperedMember, { depth: 'fast', roster }).verdict.state === 'signed')
  check('a tampered non-primary member is TAMPERED at deep depth', verifyPayloadDir(tamperedMember, { depth: 'deep', roster }).verdict.state === 'tampered')

  {
    const CHUNKS = { 'chunk-00000000000000aa.mjs': 'export const a = 1\n', 'chunk-00000000000000bb.mjs': 'export const b = 2\n' }
    const split = (name: string): string => buildFixturePayload(name, { chunks: CHUNKS })
    const fast = (dir: string) => verifyPayloadDir(dir, { depth: 'fast', roster }).verdict
    const where = 'chunkSetFault in src/platform/update-channel/artifactVerify.ts reads the chunk-set line that build.ts writes last in mercury.mjs and hashes every chunk-*.mjs beside it'
    check('a split payload (the entry names its chunk set) verifies signed at fast and at deep depth', fast(split('split-whole')).state === 'signed' && verifyPayloadDir(split('split-deep'), { depth: 'deep', roster }).verdict.state === 'signed', where)
    const edited = split('split-edited')
    writeFileSync(join(edited, 'chunk-00000000000000aa.mjs'), 'export const a = 666\n')
    const editedVerdict = fast(edited)
    check('a chunk whose bytes were changed is TAMPERED at FAST depth, and the note says the chunk files are not the set built', editedVerdict.state === 'tampered' && /chunk file/.test((editedVerdict as { note?: string }).note ?? ''), `${JSON.stringify(editedVerdict)}; ${where}`)
    const removed = split('split-removed')
    rmSync(join(removed, 'chunk-00000000000000bb.mjs'))
    check('a chunk that was taken away is TAMPERED at FAST depth', fast(removed).state === 'tampered', where)
    const added = split('split-added')
    writeFileSync(join(added, 'chunk-00000000000000cc.mjs'), 'export const c = 3\n')
    check('a chunk that was put beside the others is TAMPERED at FAST depth', fast(added).state === 'tampered', where)
    const directory = split('split-directory')
    const chunkPath = join(directory, 'chunk-00000000000000bb.mjs')
    rmSync(chunkPath)
    mkdirSync(chunkPath)
    for (const depth of ['fast', 'deep'] as const) {
      const verdict = verifyPayloadDir(directory, { depth, roster }).verdict
      check(`a directory in place of a chunk is TAMPERED at ${depth} depth`, verdict.state === 'tampered' && verdict.note.includes('chunk-00000000000000bb.mjs'), where)
    }
    const swapped = split('split-swapped')
    writeFileSync(join(swapped, 'chunk-00000000000000aa.mjs'), CHUNKS['chunk-00000000000000bb.mjs'])
    writeFileSync(join(swapped, 'chunk-00000000000000bb.mjs'), CHUNKS['chunk-00000000000000aa.mjs'])
    check('two chunks that trade their bytes are TAMPERED at FAST depth (a name is bound to its own bytes)', fast(swapped).state === 'tampered', where)
    const unnamed = buildFixturePayload('split-unnamed', { members: { 'chunk-00000000000000aa.mjs': CHUNKS['chunk-00000000000000aa.mjs'] } })
    check('an entry that names no chunk set is judged by its own bytes alone, as before the split', fast(unnamed).state === 'signed', where)
  }

  const twoMembers = { 'a.txt': 'the first member\n', 'b.txt': 'the second member\n' }
  const whole = buildFixturePayload('members-whole', { members: twoMembers })
  check('control: a payload with two more members verifies signed at deep depth', verifyPayloadDir(whole, { depth: 'deep', roster }).verdict.state === 'signed')
  const leftOut = buildFixturePayload('member-left-out', { members: twoMembers })
  {
    const digestOfFirst = createHash('sha256').update(twoMembers['a.txt']).digest('hex')
    rmSync(join(leftOut, 'a.txt'))
    let renamed = true
    try {
      renameSync(join(leftOut, 'b.txt'), join(leftOut, `a.txt\n${digestOfFirst}\nb.txt`))
    } catch {
      renamed = false
    }
    const verdict = verifyPayloadDir(leftOut, { depth: 'deep', roster }).verdict
    check(
      'a payload that leaves a member out and hides it in the next file\'s name is TAMPERED at deep depth, with a note that names the control character',
      !renamed || (verdict.state === 'tampered' && /control character/.test((verdict as { note?: string }).note ?? '')),
      renamed ? JSON.stringify(verdict) : 'this file system refuses a line break in a name',
    )
    let packagerRefused = false
    try {
      releaseLayoutSection(leftOut, 'macos-arm64', readCompatFloor())
    } catch (error) {
      packagerRefused = /control character/.test(String(error))
    }
    check('the packager refuses to describe such a payload at all', !renamed || packagerRefused)
  }

  const editedLicense = buildFixturePayload('edited-license', { licenseId: 'LIC-A' })
  {
    const m = JSON.parse(readFileSync(join(editedLicense, 'manifest.json'), 'utf8')) as { signing: { statement: { licenseId: string } } }
    m.signing.statement.licenseId = 'LIC-B'
    writeFileSync(join(editedLicense, 'manifest.json'), JSON.stringify(m, null, 2) + '\n')
    check('an edited licenseId is tampered (the seam is signature-covered)', verifyPayloadDir(editedLicense, { depth: 'fast', roster }).verdict.state === 'tampered')
  }

  const unsignedDir = buildFixturePayload('unsigned', { sign: false })
  check('an unsigned payload is unsigned (a fact, not an error)', verifyPayloadDir(unsignedDir, { depth: 'deep', roster }).verdict.state === 'unsigned')
} finally {
  rmSync(SCRATCH, { recursive: true, force: true })
}

if (failures > 0) {
  console.error(`\nprove-artifact-signing: ${failures} FAILURE(S)`)
  process.exit(1)
}
console.log('\nprove-artifact-signing: all green')
