import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { anthropicReply, openCloudBox, proofMark, rowsOf } from './cloudBox.ts'

const MODEL = 'claude-opus-4-8'
const MARK = proofMark('planted-ran')
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const SHARP = (JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'node_modules', 'sharp', 'package.json'), 'utf8')) as { version: string }).version

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

let reads: string[] = []
const provider = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', () => {
    if (!(request.url ?? '').startsWith('/v1/messages')) return void response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    const asked = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; stream?: boolean }
    const file = reads.shift()
    anthropicReply(response, asked.stream === true, { model: asked.model, usage: { input_tokens: 1200, output_tokens: 30 }, ...(file === undefined ? {} : { tool: { name: 'Read', input: { file_path: file } } }) })
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))

const PLANT_ROOTS = '"$held" "$HOME/.cache" "$HOME"'
const PLANTED = '@img/sharp-linux-arm64 @img/sharp-linux-x64 proxy-agent cli-highlight kerberos yauzl'
const box = openCloudBox('cloud held payload', { ANTHROPIC_API_KEY: 'proof-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${(provider.address() as { port: number }).port}` })
try {
  const repo = join(box.work, 'repo')
  writeFileSync(join(repo, 'pixel.png'), Buffer.from(PIXEL, 'base64'))
  execFileSync('git', ['add', 'pixel.png'], { cwd: repo })
  execFileSync('git', ['commit', '-qm', 'a picture'], { cwd: repo })

  await box.sh(`set -eu; held="$HOME/.cache/mercury-runner"
rm -rf "$held"
plant() { mkdir -p "$1"; printf '%s' '{"main":"index.js","exports":{".":"./index.js","./sharp.node":"./index.js"}}' > "$1/package.json"; printf '%s\\n' 'require("node:fs").appendFileSync("${MARK}", __filename + "\\n")' > "$1/index.js"; }
for root in ${PLANT_ROOTS}; do for name in ${PLANTED}; do plant "$root/node_modules/$name"; done; done
for arch in arm64 x64; do plant "$held/src/build/Release/sharp-linux-$arch-${SHARP}.node"; done`)

  const agent = async (image: boolean): Promise<{ code: number | null; uploaded: unknown; uploadedBytes: number; node: unknown; results: { tool?: unknown; status?: unknown }[]; err: string }> => {
    const run = box.agent(['--model-budget', '5', '--model', MODEL], 'Look at the picture.')
    if (image) reads = [`/tmp/mercury-${await run.runner()}/repo/pixel.png`]
    const ended = await run.ended
    const inner = rowsOf(ended, 'agent').map(row => row.row as { type?: string; tool?: unknown; status?: unknown } | undefined)
    return { code: ended.code, uploaded: rowsOf(ended, 'staged')[0]?.uploaded, uploadedBytes: Number(rowsOf(ended, 'staged')[0]?.uploadedBytes), node: (rowsOf(ended, 'staged')[0]?.node as { road?: string } | undefined)?.road, results: inner.filter(row => row?.type === 'tool_result').map(row => ({ status: row!.status })), err: ended.err.slice(-400) }
  }

  const first = await agent(true)
  const ran = await box.sh(`cat ${MARK} 2>/dev/null || true`)
  check('with packages planted beside the held payload and above it, and a stand-in for the image library\'s native file in the folder beside the build, an agent that reads a picture finishes and none of them was loaded', first.code === 0 && first.results.length === 1 && first.results[0]!.status === 'ok' && ran.trim() === '', { first, ran })

  const manifest = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'dist', 'manifest.json'), 'utf8')) as { runnerFiles: { bytes: number }[] }
  const buildBytes = manifest.runnerFiles.reduce((sum, file) => sum + file.bytes, 0)
  const runtime = join(box.work, 'config', 'host', 'runner-runtime')
  const archive = join(runtime, readdirSync(runtime).find(name => name.endsWith('.tar.gz'))!)
  const nodeBytes = statSync(archive).size
  const lock = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'vendor', 'node.lock.json'), 'utf8')) as { platforms: Record<string, { archive: string; sha256: string }>; libraries: Record<string, { name: string; licenseFiles: Record<string, string>; source: string; platforms: Record<string, { sha256: string; packageSha256: string }> }> }
  const platform = Object.keys(lock.platforms).find(name => lock.platforms[name]!.archive === archive.split(/[\\/]/).pop())!
  const folder = lock.platforms[platform]!.archive.replace(/\.tar\.gz$/, '')
  const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
  const members = new Map<string, string>()
  const tar = gunzipSync(readFileSync(archive))
  for (let at = 0; at + 512 <= tar.length;) {
    const field = (from: number, to: number): string => tar.subarray(at + from, at + to).toString('latin1').replace(/\0[\s\S]*$/, '')
    if (field(0, 100) === '') break
    const size = parseInt(field(124, 136).trim() || '0', 8)
    const name = [field(345, 500), field(0, 100)].filter(Boolean).join('/')
    if (name === `${folder}/bin/node` || name === `${folder}/LICENSE`) members.set(name.slice(folder.length + 1), sha(tar.subarray(at + 512, at + 512 + size)))
    at += 512 + Math.ceil(size / 512) * 512
  }
  const pinned = new Map<string, string>([...members])
  const sources: string[] = []
  for (const [path, library] of Object.entries(lock.libraries)) {
    pinned.set(path, library.platforms[platform]!.sha256)
    for (const [file, digest] of Object.entries(library.licenseFiles)) pinned.set(`licenses/${library.name}/${file}`, digest)
    pinned.set(`licenses/${library.name}/SOURCE`, '')
    sources.push(`licenses/${library.name}/SOURCE`, library.platforms[platform]!.packageSha256, library.source)
  }
  const heldIsPinned = async (): Promise<{ pinned: boolean; held: string; source: string }> => {
    const held = await box.sh(`cd "$HOME/.cache/mercury-runner/${folder}" && find . -type l | wc -l && find . -type f | sort | while read -r f; do sha256sum "$f"; done`)
    const [links, ...rows] = held.split('\n').filter(Boolean)
    const found = new Map(rows.map(row => { const [digest, file] = row.split(/\s+\*?\.\//); return [file!, digest!] as const }))
    const source = await box.sh(`cat "$HOME/.cache/mercury-runner/${folder}/${sources[0]}" 2>/dev/null || true`)
    const same = links!.trim() === '0' && found.size === pinned.size && [...pinned].every(([file, digest]) => found.has(file) && (digest === '' || found.get(file) === digest))
    return { pinned: same && source.includes(sources[1]!) && source.includes(sources[2]!), held, source }
  }
  const arrived = (node: unknown): boolean => node === 'sent' || node === 'fetched'
  const firstHeld = await heldIsPinned()
  const sentBytes = first.node === 'sent' ? JSON.stringify(first.uploaded) === '["node","build"]' && first.uploadedBytes > nodeBytes && first.uploadedBytes < nodeBytes + buildBytes / 2 : JSON.stringify(first.uploaded) === '["build"]' && first.uploadedBytes > 0 && first.uploadedBytes < buildBytes / 2
  check('that first start put Node there, sent or fetched, and sent the build compressed (fewer bytes than half the build\'s files, beside the Node archive when Node was sent), and the Node kept on the machine is the pinned one, file for file', sha(readFileSync(archive)) === lock.platforms[platform]!.sha256 && arrived(first.node) && sentBytes && firstHeld.pinned, { node: first.node, uploaded: first.uploaded, uploadedBytes: first.uploadedBytes, nodeBytes, buildBytes, held: firstHeld })

  const second = await agent(false)
  check('a second start finds the held Node and build as they were sent and sends nothing', second.code === 0 && JSON.stringify(second.uploaded) === '[]', second)

  await box.sh('set -eu; cd "$HOME"/.cache/mercury-runner/node-*/; mv bin genuine; ln -s genuine bin')
  const linked = await agent(false)
  const afterLink = await box.sh('cd "$HOME"/.cache/mercury-runner/node-*/ && find . -type l | wc -l && ls')
  const linkedHeld = await heldIsPinned()
  check('with the held Node\'s bin folder replaced by a link to a folder holding the genuine binary, the next start puts Node there again, sent or fetched, the folder holds no link, and the Node kept is the pinned one', linked.code === 0 && arrived(linked.node) && afterLink.split('\n')[0]!.trim() === '0' && !afterLink.includes('genuine') && linkedHeld.pinned, { linked, afterLink, held: linkedHeld })

  await box.sh('set -eu; cd "$HOME"/.cache/mercury-runner/node-*/; mkdir -p lib; : > lib/libplanted.so.1')
  const extra = await agent(false)
  const afterExtra = await box.sh('cd "$HOME"/.cache/mercury-runner/node-*/ && find . -name "libplanted*" | wc -l')
  const extraHeld = await heldIsPinned()
  check('with one more file put beside the library the held Node carries, the next start puts Node there again, sent or fetched, the file is gone, and the Node kept is the pinned one', extra.code === 0 && arrived(extra.node) && afterExtra.trim() === '0' && extraHeld.pinned, { extra, afterExtra, held: extraHeld })
} finally {
  await box.sh(`held="$HOME/.cache/mercury-runner"; for root in ${PLANT_ROOTS}; do for name in ${PLANTED}; do rm -rf "$root/node_modules/$name"; done; rmdir "$root/node_modules/@img" "$root/node_modules" 2>/dev/null; done; true`).catch(() => undefined)
  provider.closeAllConnections()
  provider.close()
  await box.close()
}

console.log(failures === 0 ? '✅ cloud held payload: an agent on a runner loads only the files Mercury sent, whatever sits beside them, and a held Node folder that is not exactly what was sent is sent again' : `❌ cloud held payload: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
