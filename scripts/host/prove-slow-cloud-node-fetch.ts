import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { anthropicReply, openCloudBox, rowsOf, WITH_FETCH_TOOLS } from './cloudBox.ts'

const MODEL = 'claude-opus-4-8'
const HELD = '"$HOME"/.cache/mercury-runner'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1800)}`}`)
}

const provider = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', () => {
    if (!(request.url ?? '').startsWith('/v1/messages')) return void response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    const asked = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; stream?: boolean }
    anthropicReply(response, asked.stream === true, { model: asked.model, usage: { input_tokens: 1200, output_tokens: 30 } })
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))

const box = openCloudBox('cloud node fetch', { ANTHROPIC_API_KEY: 'proof-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${(provider.address() as { port: number }).port}` }, {}, WITH_FETCH_TOOLS)
try {
  const asRoot = (script: string): string => execFileSync('docker', ['exec', box.container, 'sh', '-c', script], { encoding: 'utf8' }).trim()
  const runtime = join(box.work, 'config', 'host', 'runner-runtime')
  const archive = readdirSync(runtime).find(name => name.endsWith('.tar.gz'))!
  const nodeBytes = statSync(join(runtime, archive)).size
  const lock = JSON.parse(readFileSync(fileURLToPath(new URL('../../vendor/node.lock.json', import.meta.url)), 'utf8')) as { platforms: Record<string, { archive: string; url: string }> }
  const address = new URL(Object.values(lock.platforms).find(platform => platform.archive === archive)!.url)
  const served = `/srv/www${address.pathname}`
  if (address.hostname !== 'nodejs.org' || asRoot('getent ahosts nodejs.org | cut -d" " -f1 | sort -u') !== '127.0.0.1') throw new Error('the box would reach the real nodejs.org')

  asRoot(`set -eu; mkdir -p ${dirname(served)}
openssl req -x509 -newkey rsa:2048 -nodes -keyout /srv/key.pem -out /srv/cert.pem -days 2 -subj /CN=nodejs.org -addext subjectAltName=DNS:nodejs.org 2>/dev/null
cp /srv/cert.pem /usr/local/share/ca-certificates/proof.crt; update-ca-certificates >/dev/null 2>&1`)
  execFileSync('docker', ['cp', join(runtime, archive), `${box.container}:${served}`])
  const listen = (how: string): void => {
    execFileSync('docker', ['exec', '-d', '-w', '/srv/www', box.container, 'sh', '-c', `${how} -accept 443 -cert /srv/cert.pem -key /srv/key.pem >> /srv/served.log 2>&1`])
    asRoot('timeout 20 sh -c "until openssl s_client -connect 127.0.0.1:443 </dev/null >/dev/null 2>&1; do sleep 0.1; done"')
  }
  const downloads = (): number => Number(asRoot(`grep -c 'FILE:${address.pathname.slice(1)}' /srv/served.log || true`))
  const withoutNode = (): Promise<string> => box.sh(`rm -rf ${HELD}/node-*`)
  type Start = { code: number | null; completed: boolean; node: Record<string, unknown>[]; staged: Record<string, unknown>; inOrder: boolean; said: string }
  const start = async (): Promise<Start> => {
    const ended = await box.agent(['--model-budget', '5', '--model', MODEL], 'Say the word.').ended
    const strip = ({ runner: _runner, type: _type, ...rest }: Record<string, unknown>): Record<string, unknown> => rest
    const types = ended.rows.map(row => row.type)
    const logs = await box.atTerminal(join(box.work, 'repo'), '', 'cloud', 'logs', String(ended.rows[0]?.runner))
    return { code: ended.code, completed: rowsOf(ended, 'finished').some(row => row.reason === 'completed'), node: rowsOf(ended, 'node').map(strip), staged: strip(rowsOf(ended, 'staged')[0] ?? {}), inOrder: !types.includes('node') || types.indexOf('node') < types.indexOf('staged'), said: logs.stdout }
  }
  const same = (got: unknown, wanted: unknown): boolean => JSON.stringify(got) === JSON.stringify(wanted)
  const staged = (run: Start, uploaded: string[], node: Record<string, unknown>): boolean => same(run.staged.uploaded, uploaded) && same(run.staged.node, node)
  const from = address.href
  const sending = `sending Mercury’s Node from this computer (${Math.round(nodeBytes / 1_000_000)} MB)`

  listen('exec openssl s_server -WWW')
  const first = await start()
  check('a machine that has curl downloads the pinned Node from the address this build pins: a node row says so, this computer sends the build alone, a fraction of the Node archive\'s bytes, and the agent runs on that Node', first.code === 0 && first.completed && same(first.node, [{ road: 'fetched', tool: 'curl', from }]) && first.inOrder && staged(first, ['build'], { road: 'fetched', tool: 'curl', from }) && Number(first.staged.uploadedBytes) < nodeBytes / 4 && downloads() === 1 && first.said.includes(' · the machine downloaded Mercury’s Node from nodejs.org itself · it is the archive this build pins\r\n'), { ...first, nodeBytes, downloads: downloads() })

  const again = await start()
  check('a second start finds that Node as it was downloaded: no node row, nothing sent and nothing downloaded', again.code === 0 && again.completed && again.node.length === 0 && staged(again, [], { road: 'held' }) && again.staged.uploadedBytes === 0 && downloads() === 1, { ...again, downloads: downloads() })

  await box.sh(`rm -rf ${HELD}`)
  asRoot('mv /usr/bin/curl /usr/bin/curl.held')
  const byWget = await box.atTerminal(join(box.work, 'repo'), '', 'cloud', 'agent', '--target', 'box:proof', '--model-budget', '5', '--model', MODEL, '--max-seconds', '600', '--', 'Say the word.')
  check('with wget alone the machine downloads it too, and a person at the terminal reads the two lines as the start goes, after a card that says the machine downloads Node from nodejs.org', byWget.status === 0 && downloads() === 2 && /DOWNLOADS · a machine that does not hold Mercury’s Node yet gets it from nodejs\.org itself, if it has curl or wget · used only if it is the archive this build pins · this computer sends it otherwise\r\n[^]* · the machine downloaded Mercury’s Node from nodejs\.org itself · it is the archive this build pins\r\n[^]* · commit [0-9a-f]{7} sent · Mercury’s build sent \(\d+ MB\), kept on the machine for next time\r\n/.test(byWget.stdout), { code: byWget.status, out: byWget.stdout.slice(0, 2200), downloads: downloads() })
  asRoot('mv /usr/bin/curl.held /usr/bin/curl')

  await withoutNode()
  asRoot(`printf x >> ${served}`)
  const other = await start()
  check('when the address gives a file that is not the pinned archive, none of it is used and it is told at once: a node row before anything is sent, then this computer sends Node', other.code === 0 && other.completed && same(other.node, [{ road: 'sent', bytes: nodeBytes, why: 'digest', tool: 'curl', from }]) && other.inOrder && staged(other, ['node'], { road: 'sent', bytes: nodeBytes, why: 'digest', tool: 'curl', from }) && Number(other.staged.uploadedBytes) > nodeBytes && downloads() === 3 && other.said.includes(` · what the machine downloaded from nodejs.org is not the Node archive this build pins, so none of it is used · ${sending}\r\n`), { ...other, downloads: downloads() })

  await withoutNode()
  asRoot('pkill -x openssl')
  const refused = await start()
  check('when the machine has no route to the address, the node row carries the tool\'s exit code and this computer sends Node', refused.code === 0 && refused.completed && same(refused.node, [{ road: 'sent', bytes: nodeBytes, why: 'failed', tool: 'curl', from, exit: 7 }]) && refused.inOrder && staged(refused, ['node'], { road: 'sent', bytes: nodeBytes, why: 'failed', tool: 'curl', from, exit: 7 }) && refused.said.includes(` · the machine could not download Mercury’s Node from nodejs.org itself (curl exited 7) · ${sending}\r\n`), refused)

  await withoutNode()
  listen('sleep 600 | openssl s_server -quiet')
  const began = Date.now()
  const slow = await start()
  const waited = Date.now() - began
  asRoot('pkill -x openssl; pkill -x sleep; true')
  check('when the download does not finish in 60 seconds it is stopped there, the node row says so, and this computer sends Node', slow.code === 0 && slow.completed && same(slow.node, [{ road: 'sent', bytes: nodeBytes, why: 'timeout', tool: 'curl', from, seconds: 60 }]) && slow.inOrder && staged(slow, ['node'], { road: 'sent', bytes: nodeBytes, why: 'timeout', tool: 'curl', from, seconds: 60 }) && waited > 59_000 && waited < 180_000 && slow.said.includes(` · the machine’s own download of Mercury’s Node from nodejs.org did not finish in 60 s · ${sending}\r\n`), { ...slow, waited })

  await withoutNode()
  asRoot('mv /usr/bin/curl /usr/bin/curl.held; mv /usr/bin/wget /usr/bin/wget.held')
  const neither = await start()
  check('a machine with neither tool is sent Node, and the node row says that is why', neither.code === 0 && neither.completed && same(neither.node, [{ road: 'sent', bytes: nodeBytes, why: 'no-tool' }]) && neither.inOrder && staged(neither, ['node'], { road: 'sent', bytes: nodeBytes, why: 'no-tool' }) && neither.said.includes(` · ${sending} · the machine has neither curl nor wget to download it itself\r\n`), neither)
} finally {
  provider.closeAllConnections()
  provider.close()
  await box.close()
}

console.log(failures === 0 ? '✅ cloud node fetch: a machine that can downloads the pinned Node itself, only the pinned archive is used, and this computer sends it and says why when the machine cannot' : `❌ cloud node fetch: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
