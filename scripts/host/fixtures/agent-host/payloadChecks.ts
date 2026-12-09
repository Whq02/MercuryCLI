import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import nodeLock from '../../../../vendor/node.lock.json' with { type: 'json' }

const root = mkdtempSync(join(tmpdir(), 'agent-host-payload-'))
process.env.MERCURY_CONFIG_DIR = join(root, 'config')
const { declaredRunnerFiles, runnerNodeArchive, stageRunnerPayload, tarMemberSha256 } = await import('../../../../src/models/agent-host/local/payload.ts')

let failures = 0
let checks = 0
const check = (name: string, ok: boolean, details: unknown = '', hint = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — ${JSON.stringify(details)?.slice(0, 900)}${hint ? ` — ${hint}` : ''}`}`)
}

const pin = nodeLock.platforms['linux-arm64']
const held = join(process.env.MERCURY_CONFIG_DIR, 'host', 'runner-runtime')
const signal = new AbortController().signal
const asked: string[] = []
const serving = (body: Uint8Array, status = 200): typeof fetch => (async (url: unknown) => {
  asked.push(String(url))
  return new Response(body, { status })
}) as typeof fetch
const said = async (run: Promise<unknown>): Promise<string> => run.then(() => '', error => String(error))

try {
  const packed = 'vendor/bundled-assets/mercury-docs-0123456789abcdef.json.zst'
  const body = Buffer.from('fixture')
  const member = { name: packed, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') }
  mkdirSync(join(root, 'vendor', 'bundled-assets'), { recursive: true })
  writeFileSync(join(root, packed), body)
  writeFileSync(join(root, 'extra.mjs'), 'not a build member')
  writeFileSync(join(root, 'manifest.json'), JSON.stringify({ runnerFiles: [member] }))
  check('only declared build members are staged', declaredRunnerFiles(root).map(row => row.name).join() === `manifest.json,${packed}`)
  writeFileSync(join(root, packed), 'changed')
  check('a damaged packed asset is refused locally', /differs from its manifest/.test(await said(Promise.resolve().then(() => declaredRunnerFiles(root)))))
  rmSync(join(root, packed))
  check('a missing packed asset is refused locally', (await said(Promise.resolve().then(() => declaredRunnerFiles(root)))).includes(packed))

  const wrong = await said(runnerNodeArchive('linux-arm64', signal, serving(Buffer.from('not the archive'))))
  check('a download that does not match the pinned digest is refused and leaves nothing behind', /does not match the digest this build pins/.test(wrong) && asked[0] === pin.url && (!existsSync(held) || readdirSync(held).length === 0), { wrong, asked, held: existsSync(held) ? readdirSync(held) : [] }, 'runnerNodeArchive() in src/models/agent-host/local/payload.ts must compare the sha256 before it publishes the file')
  const refusedStatus = await said(runnerNodeArchive('linux-arm64', signal, serving(new Uint8Array(), 503)))
  check('a failed download is named with its status', /HTTP 503/.test(refusedStatus) && (!existsSync(held) || readdirSync(held).length === 0), refusedStatus)

  const vendored = join(fileURLToPath(new URL('../../../..', import.meta.url)), 'vendor', 'node', 'archive', pin.archive)
  if (existsSync(vendored)) {
    const bytes = readFileSync(vendored)
    const before = asked.length
    const path = await runnerNodeArchive('linux-arm64', signal, serving(bytes))
    check('the pinned archive is taken from the lock’s address and kept', asked.length === before + 1 && asked.at(-1) === pin.url && createHash('sha256').update(readFileSync(path)).digest('hex') === pin.sha256 && JSON.stringify(readdirSync(held)) === JSON.stringify([pin.archive]), { path, held: readdirSync(held) })
    const again = await runnerNodeArchive('linux-arm64', signal, serving(Buffer.from('must not be asked')))
    check('a kept archive that still matches is not downloaded again', again === path && asked.length === before + 1, { asked: asked.length - before })
    const member = `${pin.archive.replace(/\.tar\.gz$/, '')}/bin/node`
    const extractedSha = createHash('sha256').update(execFileSync('tar', ['-xzOf', path, member], { maxBuffer: 256 * 1024 * 1024 })).digest('hex')
    const streamedSha = await tarMemberSha256(path, member, pin.sha256)
    check('tarMemberSha256 matches tar -xzOf for the pinned Linux node binary', streamedSha === extractedSha, { streamedSha, extractedSha })
  } else {
    console.log(`[SKIP] the accept and reuse legs: ${pin.archive} is not in vendor/node/archive (bun run setup fetches it)`)
  }

  const source = await said(stageRunnerPayload({ host: '127.0.0.1' }, signal))
  check('a process running from source sends nothing and says what to run instead', /runs from source/.test(source) && /Nothing was sent/.test(source), source, 'runningBuild() refuses before any SSH when there is no built bundle beside the entry')

  const { filterRelaySshConfig, relaySshArgs } = await import('../../../../src/models/agent-host/local/runnerSession.ts')
  const { runnerSshArgs, stripTerminalControls } = await import('../../../../src/models/hosting/compute/transport.ts')
  const { sshArguments } = await import('../../../../src/models/hosting/ssh.ts')
  const cleaned = stripTerminalControls('\x1b]0;TITLE\x07\x1b[2Jreal\rerror\u202ehere')
  check('transport strips OSC, CSI, C0 and bidi control sequences from remote errors', cleaned === 'real error here', cleaned)
  const rawCfg = join(root, 'raw-ssh-config')
  writeFileSync(rawCfg, `Host *\n  GSSAPIDelegateCredentials yes\nHost p1box\n  HostName 127.0.0.1\n  Port 2222\n  User ci\n  IdentityFile "/tmp/path with spaces/id_ed25519"\n  HostKeyAlias rtalias\n  GlobalKnownHostsFile /tmp/kh1 /tmp/kh2\n  RevokedHostKeys /tmp/revoked\n  CASignatureAlgorithms ssh-ed25519\n  KnownHostsCommand /usr/bin/true %H\n  PKCS11Provider /usr/lib/pkcs11.so\n  GSSAPIAuthentication yes\n  RemoteForward 23750 127.0.0.1:47911\n  LocalForward 15432 127.0.0.1:5432\n  DynamicForward 11080\n  Tunnel point-to-point\n  ForwardAgent yes\n`, { mode: 0o600 })
  const resolved = execFileSync('ssh', ['-G', '-F', rawCfg, 'p1box'], { encoding: 'utf8' })
  const filteredCfg = join(root, 'filtered-ssh-config')
  writeFileSync(filteredCfg, filterRelaySshConfig(resolved + '\nidentityagent \\\\.\\pipe\\openssh-ssh-agent\nobscurekeystroketiming 15\ncanonicalizepermittedcnames none\n'), { mode: 0o600 })
  const filteredText = readFileSync(filteredCfg, 'utf8')
  check('P1 filter quotes spaces/named pipes, carries host-key/auth settings, and drops forwards/broken Win32 keys', filteredText.includes('identityfile "/tmp/path with spaces/id_ed25519"') && filteredText.includes('identityagent "\\\\\\\\.\\\\pipe\\\\openssh-ssh-agent"') && filteredText.includes('hostkeyalias rtalias') && filteredText.includes('globalknownhostsfile /tmp/kh1 /tmp/kh2') && filteredText.includes('revokedhostkeys /tmp/revoked') && filteredText.includes('casignaturealgorithms ssh-ed25519') && filteredText.includes('knownhostscommand /usr/bin/true %H') && filteredText.includes('pkcs11provider /usr/lib/pkcs11.so') && filteredText.includes('gssapiauthentication yes') && !/(?:remote|local|dynamic)forward|tunnel|obscurekeystroketiming|canonicalizepermittedcnames|forwardagent|gssapidelegatecredentials/i.test(filteredText), filteredText)
  const finalCfg = join(root, 'roundtrip-ssh-config')
  writeFileSync(finalCfg, filterRelaySshConfig(resolved), { mode: 0o600 })
  const roundtrip = execFileSync('ssh', ['-G', ...relaySshArgs({ host: 'p1box' }, finalCfg, '/tmp/r.sock', 9999)], { encoding: 'utf8' })
  const rfwds = roundtrip.split('\n').filter(l => l.startsWith('remoteforward '))
  const lfwds = roundtrip.split('\n').filter(l => l.startsWith('localforward ') || l.startsWith('dynamicforward '))
  check('P1 ssh -G round-trip keeps only Mercury’s -R forward, forces StrictHostKeyChecking=yes and GSSAPIDelegateCredentials=no, and preserves host-key/auth settings', rfwds.length === 1 && rfwds[0]!.includes('/tmp/r.sock') && lfwds.length === 0 && roundtrip.includes('\ntunnel false\n') && roundtrip.includes('\nforwardagent no\n') && roundtrip.includes('\nstricthostkeychecking true\n') && roundtrip.includes('\ngssapidelegatecredentials no\n') && roundtrip.includes('\nhostkeyalias rtalias\n') && roundtrip.includes('\ngssapiauthentication yes\n') && roundtrip.includes('\nport 2222\n') && roundtrip.includes('\nuser ci\n'), { rfwds, lfwds })
  const runnerResolved = execFileSync('ssh', ['-G', '-F', rawCfg, ...runnerSshArgs({ host: 'p1box' })], { encoding: 'utf8' })
  check('#2616 runnerSshArgs forces GSSAPIDelegateCredentials=no even when Host * sets yes', runnerResolved.includes('\ngssapidelegatecredentials no\n') && runnerResolved.includes('\nforwardagent no\n'), runnerResolved.split('\n').filter(l => l.includes('gssapi')))
  const p2Args = sshArguments({ host: '127.0.0.1', port: 2222, user: 'ci', extraKnownHostsFile: join(root, 'user known_hosts') })
  const khArg = p2Args.find(arg => arg.startsWith('UserKnownHostsFile=')) ?? ''
  check('P2 sshArguments reads Mercury known_hosts first and the user known_hosts second', khArg.includes('known_hosts') && khArg.includes('user known_hosts'), khArg)
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log(`${failures === 0 ? 'PASS' : 'FAIL'} agent-host payload: ${checks - failures}/${checks}`)
process.exit(failures === 0 ? 0 : 1)
