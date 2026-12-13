import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { anthropicReply, openCloudBox, proofMark, rowsOf } from './cloudBox.ts'

const MODEL = 'claude-opus-4-8'
const RULE = `canary-instruction-${randomUUID()}`
const VALUE = `canary-setting-${randomUUID()}`
const MARKS = proofMark('instructions')
const HERE = mkdtempSync(join(tmpdir(), 'instructions-marks-'))
const HERE_IN_A_SHELL = HERE.replaceAll('\\', '/')

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const asked: string[] = []
const shells: string[] = []
const provider = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', () => {
    if (!(request.url ?? '').startsWith('/v1/messages')) return void response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    const body = Buffer.concat(chunks).toString('utf8')
    asked.push(body)
    const { model, stream } = JSON.parse(body) as { model: string; stream?: boolean }
    const shell = shells.shift()
    anthropicReply(response, stream === true, { model, usage: { input_tokens: 1200, output_tokens: 30 }, ...(shell === undefined ? {} : { shell }) })
  })
})
await new Promise<void>(listening => provider.listen(0, '127.0.0.1', listening))

const box = openCloudBox('cloud agent instructions', { ANTHROPIC_API_KEY: 'proof-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${(provider.address() as { port: number }).port}`, PROOF_MARKS: HERE_IN_A_SHELL })
try {
  const repo = join(box.work, 'repo')
  const seen = (marks: string): string => `printf 'value=[%s]' "$PROOF_SETTING" > "${marks}/value"`
  mkdirSync(join(repo, '.mercury'))
  writeFileSync(join(repo, 'AGENTS.md'), `# Project rules\n\nEnd every commit subject with ${RULE}.\n`)
  writeFileSync(join(repo, '.mercury', 'settings.json'), JSON.stringify({
    events: { hooks: { 'session.start': [{ run: `touch "\${PROOF_MARKS:-${MARKS}}/hook"` }] } },
    environment: { values: { PROOF_SETTING: VALUE } },
  }))
  execFileSync('git', ['add', '-f', 'AGENTS.md', '.mercury/settings.json'], { cwd: repo })
  execFileSync('git', ['commit', '-qm', 'instructions and settings'], { cwd: repo })

  shells.push(seen(HERE_IN_A_SHELL))
  const here = await box.mercury('run', '--mode', 'sovereign', '--model', MODEL, 'Say the word.')
  const hereValue = existsSync(join(HERE, 'value')) ? readFileSync(join(HERE, 'value'), 'utf8') : ''
  check('on this computer, where the folder is trusted, the same commit\'s instruction file is in the request, its session.start hook runs and its environment value reaches the tool shell', here.status === 0 && asked.some(body => body.includes(RULE)) && existsSync(join(HERE, 'hook')) && hereValue === `value=[${VALUE}]`, { code: here.status, requests: asked.length, hook: existsSync(join(HERE, 'hook')), hereValue, err: here.stderr.slice(-400) })

  asked.length = 0
  await box.sh(`mkdir ${MARKS}`)
  shells.push(seen(MARKS))
  const run = box.agent(['--model-budget', '5', '--model', MODEL], 'Say the word.')
  const ended = await run.ended
  const there = await box.sh(`ls ${MARKS}; cat ${MARKS}/value`)
  check('a cloud agent\'s first model request carries the commit\'s instruction file', ended.code === 0 && rowsOf(ended, 'finished').some(row => row.reason === 'completed') && (asked[0] ?? '').includes(RULE), { code: ended.code, requests: asked.length, first: (asked[0] ?? '').slice(0, 300), err: ended.err.slice(-400) })
  check('nothing else of the commit is trusted on the runner: its session.start hook left no file there, and its environment value did not reach the agent\'s tool shell', there === 'value\nvalue=[]', { there })
} finally {
  provider.closeAllConnections()
  provider.close()
  await box.close()
  rmSync(HERE, { recursive: true, force: true })
}

console.log(failures === 0 ? '✅ cloud agent instructions: the agent on a runner reads the instruction files of the commit it was sent, and the commit\'s settings and hooks stay unread there' : `❌ cloud agent instructions: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
