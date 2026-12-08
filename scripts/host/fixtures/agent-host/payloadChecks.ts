import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import nodeLock from '../../../../vendor/node.lock.json' with { type: 'json' }

const root = mkdtempSync(join(tmpdir(), 'agent-host-payload-'))
process.env.MERCURY_CONFIG_DIR = join(root, 'config')
const { runnerNodeArchive, stageRunnerPayload } = await import('../../../../src/models/agent-host/local/payload.ts')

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
  } else {
    console.log(`[SKIP] the accept and reuse legs: ${pin.archive} is not in vendor/node/archive (bun run setup fetches it)`)
  }

  const source = await said(stageRunnerPayload({ host: '127.0.0.1' }, signal))
  check('a process running from source sends nothing and says what to run instead', /runs from source/.test(source) && /Nothing was sent/.test(source), source, 'runningBuild() refuses before any SSH when there is no built bundle beside the entry')
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log(`${failures === 0 ? 'PASS' : 'FAIL'} agent-host payload: ${checks - failures}/${checks}`)
process.exit(failures === 0 ? 0 : 1)
