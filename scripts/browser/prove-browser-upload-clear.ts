#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type http from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { BrowserTool, ROOT, check, finish, requireBrowser, section, serve, validate } from './harness.ts'

await requireBrowser()

const DIST = process.env.PROVE_DIST ?? join(ROOT, 'dist')
const RELEASE_NODE = join(DIST, 'vendor', 'node', process.platform === 'win32' ? 'node.exe' : join('bin', 'node'))
let nodeMissing = ''
const NODE = existsSync(RELEASE_NODE)
  ? RELEASE_NODE
  : (() => {
      try {
        return nodeBinPath()
      } catch (error) {
        nodeMissing = (error as Error).message
        return ''
      }
    })()
const { repairToolInput } = (await import(join(ROOT, 'src/models/roads/toolCallGate.ts'))) as { repairToolInput: (tool: unknown, input: Record<string, unknown>) => Record<string, unknown> }

const FETCHED = Buffer.from('the bytes of a file that a deep project downloads')
const DEEP_PROJECT = 140
const A = await serve(0, (req: http.IncomingMessage, res: http.ServerResponse) => {
  if ((req.url ?? '').startsWith('/dl')) {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="fetched.bin"', 'content-length': String(FETCHED.length) })
    res.end(FETCHED)
    return
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(`<!doctype html><title>form</title><input id="one" type="file"><p id="facts"></p><p id="marks"></p>
<script>const one = document.getElementById('one'); const say = () => { document.getElementById('facts').textContent = 'the input holds ' + one.files.length }; one.addEventListener('change', say); say(); const wd = Object.getOwnPropertyDescriptor(Navigator.prototype, 'webdriver')?.get; const lang = Object.getOwnPropertyDescriptor(Navigator.prototype, 'language')?.get; document.getElementById('marks').textContent = JSON.stringify({ webdriver: navigator.webdriver, wdName: wd?.name ?? null, wdText: wd ? Function.prototype.toString.call(wd) : null, langName: lang?.name ?? null, langText: lang ? Function.prototype.toString.call(lang) : null, toStringText: Function.prototype.toString.call(Function.prototype.toString) })</script>`)
})

type Call = Record<string, unknown> & { op: string }
async function throughTheBundle(calls: Call[], deep = false): Promise<{ code: number | null; answers: string[]; sent: string[]; noise: string; project: string }> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'uc-')))
  const home = join(root, 'h')
  const config = join(home, '.mercury')
  let project = join(root, 'p')
  while (deep && project.length < DEEP_PROJECT) project = join(project, 'd'.repeat(Math.max(1, Math.min(30, DEEP_PROJECT - project.length - 1))))
  for (const folder of [join(root, 't'), project]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(project, 'a.txt'), 'alpha file')
  process.env.ANTHROPIC_API_KEY = 'fixture-key-000'
  seedFirstRun(config, [project])
  const fixture = await startFixtureApi([...calls.map(input => ({ kind: 'tool_use' as const, name: 'Browser', input })), { kind: 'text' as const, text: 'Done.' }])
  try {
    const env = {
      PATH: [dirname(NODE), ...(process.platform === 'win32' ? [] : ['/usr/bin', '/bin'])].join(delimiter),
      HOME: home,
      USERPROFILE: home,
      TERM: 'dumb',
      MERCURY_CONFIG_DIR: config,
      MERCURY_TMPDIR: join(root, 't'),
      MERCURY_DAEMON_DIR: join(root, 'd'),
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_BROWSER_CACHE_DIR: process.env.MERCURY_BROWSER_CACHE_DIR ?? '',
      MERCURY_BROWSER_NO_DISCOVERY: '1',
      ANTHROPIC_API_KEY: 'fixture-key-000',
      ANTHROPIC_BASE_URL: fixture.url,
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      ...(process.env.WINDIR ? { WINDIR: process.env.WINDIR } : {}),
    }
    const child = spawn(NODE, [join(DIST, 'mercury.mjs'), '--sovereign', 'run', '--model', 'claude-opus-4-8', '--format', 'json', 'Drive the browser.'], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let noise = ''
    child.stdout.on('data', chunk => {
      noise += String(chunk)
    })
    child.stderr.on('data', chunk => {
      noise += String(chunk)
    })
    const code = await new Promise<number | null>(settle => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 150_000)
      child.once('close', status => {
        clearTimeout(timer)
        settle(status)
      })
    })
    const requests = fixture.messageRequests() as Array<{ body: { messages?: Array<{ role: string; content: unknown }> } }>
    const textOf = (content: unknown): string =>
      typeof content === 'string' ? content : Array.isArray(content) ? content.map(block => (block !== null && typeof block === 'object' && 'text' in block ? String((block as { text: unknown }).text) : '')).join('') : ''
    const answers: string[] = []
    const sent: string[] = []
    for (const request of requests) {
      const messages = request.body.messages ?? []
      const last = messages.at(-1)
      const result = (Array.isArray(last?.content) ? (last!.content as Array<{ type?: string; content?: unknown }>) : []).find(block => block.type === 'tool_result')
      if (result === undefined) continue
      answers.push(textOf(result.content))
      const asked = messages.at(-2)
      const use = (Array.isArray(asked?.content) ? (asked!.content as Array<{ type?: string; input?: unknown }>) : []).find(block => block.type === 'tool_use')
      sent.push(JSON.stringify(use?.input ?? null))
    }
    return { code, answers, sent, noise, project }
  } finally {
    await fixture.close()
    rmSync(root, { recursive: true, force: true })
  }
}

section('S0 what the road to the tool keeps of a call')
{
  const kept = repairToolInput(BrowserTool, { op: 'upload', selector: '#one', files: [] })
  check('an empty files list reaches the Browser tool as the list it is', Array.isArray(kept.files) && (kept.files as unknown[]).length === 0, JSON.stringify(kept))
  const others = repairToolInput(BrowserTool, { op: 'press', key: 'Tab', modifiers: [], values: [], text: '', selector: '' })
  check('the other empty placeholders of a call are still taken out: modifiers, values, text, selector (holds on the parent too)', JSON.stringify(others) === '{"op":"press","key":"Tab"}', JSON.stringify(others))
  const stray = await validate({ op: 'click', selector: '#one', files: [] })
  check('an empty files list beside another operation refuses nothing (holds on the parent too)', stray.ok, stray.message)
  const absent = await validate({ op: 'upload', selector: '#one' })
  check('no files at all is refused in the tool’s own sentence (holds on the parent too)', !absent.ok && absent.message === 'upload requires selector and files (an empty list clears a file input)', absent.message)
}

section('S1 a model’s call through the bundle: a scripted provider, the tool loop, a real page')
if (!existsSync(join(DIST, 'mercury.mjs'))) {
  check('the built bundle is there to drive', false, `${join(DIST, 'mercury.mjs')} is missing — run bun run build.ts first`)
} else if (NODE === '') {
  console.log(`  [SKIP] a model’s call through the bundle (seven checks, and the three of S2 from a deep project) — this build holds no release Node (${RELEASE_NODE}) and no other Node runs the bundle here: ${nodeMissing}`)
} else {
  console.log(`  the bundle runs under ${NODE === RELEASE_NODE ? 'the build’s own Node' : `${NODE}, since this build holds no release Node`}`)
  const ran = await throughTheBundle([
    { op: 'open', url: `${A.origin}/` },
    { op: 'extract', selector: '#marks' },
    { op: 'upload', selector: '#one', files: ['a.txt'] },
    { op: 'upload', selector: '#one', files: [] },
    { op: 'extract', selector: '#facts' },
    { op: 'upload', selector: '#one', files: [] },
    { op: 'upload', selector: '#one' },
    { op: 'close' },
  ])
  const [opened, marks, held, cleared, facts, again, absent, closed] = ran.answers
  check('the run ends with every call answered', ran.code === 0 && ran.answers.length === 8 && (closed ?? '').startsWith('session closed'), `exit ${ran.code}, ${ran.answers.length} answers ${ran.noise.slice(-600)}`)
  check('a page opened by the built bundle reads the stealth getters’ native names and toString', (marks ?? '').includes('"webdriver":false') && (marks ?? '').includes('"wdName":"get webdriver"') && (marks ?? '').includes('"wdText":"function get webdriver() { [native code] }"') && (marks ?? '').includes('"langName":"get language"') && (marks ?? '').includes('"langText":"function get language() { [native code] }"') && (marks ?? '').includes('"toStringText":"function toString() { [native code] }"'), String(marks))
  check('the provider sent the call with its empty list', ran.sent[3] === '{"op":"upload","selector":"#one","files":[]}', String(ran.sent[3]))
  check('control: a file is set on the input (holds on the parent too)', (opened ?? '').includes('[200]') && (held ?? '').startsWith(`upload: #one holds 1 file — a.txt (10 bytes, text/plain) at ${A.origin}/`), `the upload answered: ${held} | the open answered: ${opened}`)
  check('[M02] an empty list clears the input that held one file, and the answer says what it held', cleared === `upload: #one cleared at ${A.origin}/ (it held 1 file)`, String(cleared))
  check('the page’s input then holds nothing', (facts ?? '').includes('the input holds 0'), String(facts))
  check('an empty list on an input that holds nothing clears it too and says so', again === `upload: #one cleared at ${A.origin}/ (it held no file)`, String(again))
  check('a call with no files at all is still refused (holds on the parent too)', (absent ?? '').includes('upload requires selector and files (an empty list clears a file input)'), String(absent))
  section(`S2 an upload and a download from a project whose path is ${DEEP_PROJECT} characters long (on a Mac and on Linux these hold on the parent too; on Windows the parent’s upload ends in ENAMETOOLONG)`)
  const far = await throughTheBundle(
    [
      { op: 'open', url: `${A.origin}/` },
      { op: 'upload', selector: '#one', files: ['a.txt'] },
      { op: 'extract', selector: '#facts' },
      { op: 'download', url: `${A.origin}/dl` },
      { op: 'download', downloadId: 'd1', timeoutMs: 30_000 },
      { op: 'close' },
    ],
    true,
  )
  const [, set, shown, begun, saved, ended] = far.answers
  const savedAt = /^download: saved to (.+?) \(/.exec(saved ?? '')?.[1] ?? ''
  check('the run ends with every call answered', far.code === 0 && far.answers.length === 6 && (ended ?? '').startsWith('session closed'), `exit ${far.code}, ${far.answers.length} answers ${far.noise.slice(-600)}`)
  check('the file is set on the input from that project', (set ?? '').startsWith(`upload: #one holds 1 file — a.txt (10 bytes, text/plain) at ${A.origin}/`) && (shown ?? '').includes('the input holds 1'), `the upload answered: ${set} | the page said: ${shown}`)
  check('the download is saved whole in the session scratchpad', savedAt !== '' && (saved ?? '').includes(`sha256 ${createHash('sha256').update(FETCHED).digest('hex')}`), `the wait answered: ${saved} | the open answered: ${begun}`)
  console.log(`    the project’s path is ${far.project.length} characters; the download was saved at a path of ${savedAt.length}${process.platform === 'win32' ? ', where the project’s part of the temp path is bounded' : ''}`)

  section('S3 a selector that never comes, through the bundle, where the driver’s timeout class carries another name than in the source')
  const missed = await throughTheBundle([
    { op: 'open', url: `${A.origin}/` },
    { op: 'waitFor', selector: '#never-here', timeoutMs: 600 },
    { op: 'extract', selector: '#never-here', timeoutMs: 600 },
    { op: 'close' },
  ])
  const [, waited, read, over] = missed.answers
  const fix = 'isDriverTimeout in src/tools/browser/ops/failures.ts must know the driver’s wrapped waitForSelector timeout by its cause chain, not by a class name the bundle renames'
  check('the run ends with every call answered', missed.code === 0 && missed.answers.length === 4 && (over ?? '').startsWith('session closed'), `exit ${missed.code}, ${missed.answers.length} answers ${missed.noise.slice(-600)}`)
  check('waitFor answers in the tool’s own sentence, with the selector and the deadline', (waited ?? '').includes('#never-here') && (waited ?? '').includes('600ms') && !/Waiting for selector/.test(waited ?? ''), `${waited} — change: ${fix}`)
  check('extract answers in the tool’s own sentence, with the selector and the deadline', (read ?? '').includes('no element for selector #never-here within the 600ms deadline') && !/Waiting for selector/.test(read ?? ''), `${read} — change: ${fix}`)
}

await finish('prove-browser-upload-clear')
