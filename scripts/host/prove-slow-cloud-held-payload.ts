import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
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

const box = openCloudBox('cloud held payload', { ANTHROPIC_API_KEY: 'proof-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${(provider.address() as { port: number }).port}` })
try {
  const repo = join(box.work, 'repo')
  writeFileSync(join(repo, 'pixel.png'), Buffer.from(PIXEL, 'base64'))
  execFileSync('git', ['add', 'pixel.png'], { cwd: repo })
  execFileSync('git', ['commit', '-qm', 'a picture'], { cwd: repo })

  await box.sh(`set -eu; held="$HOME/.cache/mercury-runner"
plant() { mkdir -p "$1"; printf '%s' '{"main":"index.js","exports":{".":"./index.js","./sharp.node":"./index.js"}}' > "$1/package.json"; printf '%s\\n' 'require("node:fs").appendFileSync("${MARK}", __filename + "\\n")' > "$1/index.js"; }
for root in "$held" "$HOME/.cache" "$HOME"; do for name in @img/sharp-linux-arm64 @img/sharp-linux-x64 proxy-agent cli-highlight kerberos yauzl; do plant "$root/node_modules/$name"; done; done
for arch in arm64 x64; do plant "$held/src/build/Release/sharp-linux-$arch-${SHARP}.node"; done`)

  const agent = async (image: boolean): Promise<{ code: number | null; uploaded: unknown; uploadedBytes: number; results: { tool?: unknown; status?: unknown }[]; err: string }> => {
    const run = box.agent(['--model-budget', '5', '--model', MODEL], 'Look at the picture.')
    if (image) reads = [`/tmp/mercury-${await run.runner()}/repo/pixel.png`]
    const ended = await run.ended
    const inner = rowsOf(ended, 'agent').map(row => row.row as { type?: string; tool?: unknown; status?: unknown } | undefined)
    return { code: ended.code, uploaded: rowsOf(ended, 'staged')[0]?.uploaded, uploadedBytes: Number(rowsOf(ended, 'staged')[0]?.uploadedBytes), results: inner.filter(row => row?.type === 'tool_result').map(row => ({ status: row!.status })), err: ended.err.slice(-400) }
  }

  const first = await agent(true)
  const ran = await box.sh(`cat ${MARK} 2>/dev/null || true`)
  check('with packages planted beside the held payload and above it, and a stand-in for the image library\'s native file in the folder beside the build, an agent that reads a picture finishes and none of them was loaded', first.code === 0 && first.results.length === 1 && first.results[0]!.status === 'ok' && ran.trim() === '', { first, ran })

  const manifest = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'dist', 'manifest.json'), 'utf8')) as { runnerFiles: { bytes: number }[] }
  const buildBytes = manifest.runnerFiles.reduce((sum, file) => sum + file.bytes, 0)
  const nodeBytes = statSync(join(box.work, 'config', 'host', 'runner-runtime', readdirSync(join(box.work, 'config', 'host', 'runner-runtime')).find(name => name.endsWith('.tar.gz'))!)).size
  check('that first start sent Node and the build, the build compressed: fewer bytes than the Node archive and half the build\'s files together', JSON.stringify(first.uploaded) === '["node","build"]' && first.uploadedBytes > nodeBytes && first.uploadedBytes < nodeBytes + buildBytes / 2, { uploaded: first.uploaded, uploadedBytes: first.uploadedBytes, nodeBytes, buildBytes })

  const second = await agent(false)
  check('a second start finds the held Node and build as they were sent and sends nothing', second.code === 0 && JSON.stringify(second.uploaded) === '[]', second)

  await box.sh('set -eu; cd "$HOME"/.cache/mercury-runner/node-*/; mv bin genuine; ln -s genuine bin')
  const linked = await agent(false)
  const afterLink = await box.sh('cd "$HOME"/.cache/mercury-runner/node-*/ && find . -type l | wc -l && ls')
  check('with the held Node\'s bin folder replaced by a link to a folder holding the genuine binary, the next start sends Node again and the folder holds no link', linked.code === 0 && JSON.stringify(linked.uploaded) === '["node"]' && afterLink.split('\n')[0]!.trim() === '0' && !afterLink.includes('genuine'), { linked, afterLink })

  await box.sh('set -eu; cd "$HOME"/.cache/mercury-runner/node-*/; mkdir -p lib; : > lib/libplanted.so.1')
  const extra = await agent(false)
  const afterExtra = await box.sh('cd "$HOME"/.cache/mercury-runner/node-*/ && find . -name "libplanted*" | wc -l')
  check('with one more file put beside the library the held Node carries, the next start sends Node again and the file is gone', extra.code === 0 && JSON.stringify(extra.uploaded) === '["node"]' && afterExtra.trim() === '0', { extra, afterExtra })
} finally {
  provider.closeAllConnections()
  provider.close()
  await box.close()
}

console.log(failures === 0 ? '✅ cloud held payload: an agent on a runner loads only the files Mercury sent, whatever sits beside them, and a held Node folder that is not exactly what was sent is sent again' : `❌ cloud held payload: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
