import '../lib/hermetic.ts'
import './loopbackOnly.ts'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { HostRunner } from '../../src/models/hosting/ssh.ts'

const RECORD = { read: '2026-12-04T23:30:16Z', published: 'sha256:cf145626ee790b61dd1bfc468a3e3573399a33d6fb82ba1284fd160aed331724', publishedRead: '2026-12-05T00:41:34Z' }
const root = resolve(import.meta.dir, '../..')
const scratch = mkdtempSync(join(process.env.MERCURY_CONFIG_DIR!, 'ollama-release-'))
const failureHint = " · the Ollama release Mercury installs and the sha256 of each archive it may fetch are OLLAMA_BOX_RELEASE in src/models/hosting/boxEngine.ts; when it moves, keep that release's own sha256sum.txt as scripts/host/fixtures/ollama-v<version>-sha256sum.txt and set RECORD in this proof to when it was read and the digest GitHub publishes for it"
let checks = 0
const check = (name: string, value: unknown, detail = '') => { assert.ok(value, name + (detail ? ' · ' + detail : '') + failureHint); checks++; console.log('PASS ' + name) }
const sha256 = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex')
const signal = new AbortController().signal

const { BOX_RECIPES } = await import('../../src/models/hosting/boxRecipes.ts')
const { startBoxEngine } = await import('../../src/models/hosting/boxEngine.ts')
const { hostRunner } = await import('../../src/models/hosting/ssh.ts')
const recipe = BOX_RECIPES.find(row => row.engine === 'ollama')!
const linuxHome = join(scratch, 'home')

async function installScript(os: 'linux' | 'windows', arch: string): Promise<{ script: string; failed: string }> {
  let script = ''
  const runner: HostRunner = {
    async run(_command, args) {
      const sent = os === 'windows' ? Buffer.from(args.at(-1)!, 'base64').toString('utf16le') : args.at(-1)!
      if (sent.includes('releases/download/')) { script = sent; throw new Error('install captured') }
      if (sent.includes('Test-Path') || sent.includes('if test -e')) return ''
      throw new Error('not answering')
    },
    tunnel() { throw new Error('the install never tunnels') },
  }
  const box = { name: os + '-' + arch.toLowerCase().replace('_', '-'), kind: 'this-computer' as const, os, arch, home: os === 'windows' ? 'C:\\Users\\proof' : linuxHome, memoryGb: 512, unifiedMemory: false, gpus: [], engines: [], bankPaths: [], discoveredAt: '2026-12-05T00:00:00.000Z' }
  const failed = await startBoxEngine(box, recipe, { destination: os === 'windows' ? 'C:\\Models' : join(scratch, 'models'), bank: false, confirmed: true, runner }).then(() => 'started', (error: unknown) => (error as Error).message)
  return { script, failed }
}

const platforms = [['linux', 'x86_64', 'ollama-linux-amd64.tar.zst'], ['linux', 'aarch64', 'ollama-linux-arm64.tar.zst'], ['windows', 'AMD64', 'ollama-windows-amd64.zip'], ['windows', 'ARM64', 'ollama-windows-arm64.zip']] as const
const installs = await Promise.all(platforms.map(async ([os, arch, name]) => ({ os, arch, name, ...(await installScript(os, arch)) })))
const version = /releases\/download\/v(\d+\.\d+\.\d+)\//.exec(installs[0]!.script)?.[1] ?? ''
const urlOf = (name: string): string => 'https://github.com/ollama/ollama/releases/download/v' + version + '/' + name
const fetched = (install: (typeof installs)[number]): string | undefined => (install.os === 'windows' ? /Invoke-WebRequest -UseBasicParsing -Uri '([^']+)' -OutFile \$archive;/ : /curl -fsSL '([^']+)' -o '[^']+';/).exec(install.script)?.[1]
check('the install on Linux and Windows, x64 and arm64, fetches one archive of one Ollama release, v' + version + ', and downloads nothing else; the runner\'s refusal reaches the user unchanged', version !== '' && installs.every(install => install.failed === 'install captured' && fetched(install) === urlOf(install.name) && install.script.split('releases/download/').length === 2), JSON.stringify(installs.map(install => ({ name: install.name, failed: install.failed, fetched: fetched(install) }))))

const recordPath = 'scripts/host/fixtures/ollama-v' + version + '-sha256sum.txt'
check('the release\'s own sha256sum.txt is kept in ' + recordPath + ', byte for byte the file GitHub publishes at ' + urlOf('sha256sum.txt') + ' (' + RECORD.published + ', read ' + RECORD.publishedRead + ')', existsSync(join(root, recordPath)) && 'sha256:' + sha256(readFileSync(join(root, recordPath))) === RECORD.published)
const listed = new Map(readFileSync(join(root, recordPath), 'utf8').split('\n').filter(line => line.trim() !== '').map(line => { const [digest, file] = line.trim().split(/\s+/); return [file!.replace(/^\.\//, ''), digest!] as const }))
const pinnedIn = (install: (typeof installs)[number]): string | undefined => (install.os === 'windows' ? /\(Get-FileHash -LiteralPath \$archive -Algorithm SHA256\)\.Hash -ne '([0-9a-f]{64})'/ : /printf "%s {2}%s\\n" '([0-9a-f]{64})' '[^']+' \| sha256sum -c -/).exec(install.script)?.[1]
check('each archive is checked against the sha256 its release lists for it in sha256sum.txt (recorded ' + RECORD.read + '), pinned in Mercury, before anything is unpacked', installs.every(install => pinnedIn(install) !== undefined && pinnedIn(install) === listed.get(install.name) && install.script.indexOf(pinnedIn(install)!) < install.script.indexOf(install.os === 'windows' ? 'Expand-Archive' : 'tar --zstd')), JSON.stringify(installs.map(install => ({ name: install.name, pinned: pinnedIn(install), listed: listed.get(install.name) }))))

const refusedWords = (name: string): string => name + ' does not match the sha256 Mercury pinned for Ollama v' + version + '; nothing was installed. Try again, or install Ollama and discover this computer again.'
const windowsRefusal = (install: (typeof installs)[number]): string => ".Hash -ne '" + pinnedIn(install) + "') { Remove-Item -LiteralPath $archive -Force; throw '" + refusedWords(install.name) + "' }; Expand-Archive"
check('on Windows an archive whose hash is not the pinned one is removed and the install throws that sentence before Expand-Archive', installs.filter(install => install.os === 'windows').every(install => install.script.includes(windowsRefusal(install))))

const stubs = join(scratch, 'stubs')
mkdirSync(stubs, { recursive: true })
const stub = (name: string, body: string): void => { writeFileSync(join(stubs, name), '#!/bin/sh\n' + body + '\n'); chmodSync(join(stubs, name), 0o755) }
stub('curl', 'out=; while [ $# -gt 0 ]; do if [ "$1" = -o ]; then out=$2; shift; fi; shift; done; [ -n "$out" ] || exit 7; printf %s "$FAKE_ARCHIVE_BYTES" > "$out"')
stub('zstd', 'exit 0')
stub('tar', 'printf "%s\\n" "$*" > "$TAR_MARKER"')
const linux = installs.find(install => install.name === 'ollama-linux-amd64.tar.zst')!
const runtime = join(linuxHome, '.local', 'share', 'mercury-host', 'runtime')
const marker = join(scratch, 'tar-ran')
const run = (script: string, bytes: string): Promise<string> => hostRunner.run('/bin/sh', ['-c', script], signal, 60_000, { PATH: stubs + ':' + process.env.PATH, FAKE_ARCHIVE_BYTES: bytes, TAR_MARKER: marker }).then(() => 'exit 0', (error: unknown) => (error as Error).message)
const tampered = await run(linux.script, 'tampered bytes')
check('on Linux a tampered archive is removed, nothing is unpacked, and the one message the user reads names the archive, the release and what to do', tampered === '/bin/sh exited 1. ' + refusedWords(linux.name) + '\n' && !existsSync(join(runtime, linux.name)) && !existsSync(marker), tampered)
const matching = await run(linux.script.replaceAll(pinnedIn(linux)!, sha256('archive bytes')), 'archive bytes')
check('the same line passes an archive whose sha256 is the one it names, and only then unpacks it', matching === 'exit 0' && existsSync(marker) && readFileSync(marker, 'utf8') === '--zstd -xf ' + linux.name + '\n', matching)
console.log('OLLAMA RELEASE PIN GREEN · ' + checks + ' checks; Ollama v' + version + ' on Linux and Windows, x64 and arm64, each archive held to the release\'s own sha256sum.txt; stand-in runner and stub curl, no network')
