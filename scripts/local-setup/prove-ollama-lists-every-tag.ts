#!/usr/bin/env bun
import './fixtures/loopbackFetch.ts'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { searchPath } from '../lib/platformPath.ts'
import { createFakeOllama, serveFakeOllama, type FakeOllamaRequest } from './fixtures/fake-ollama.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const at = process.argv.indexOf('--dist')
const dist = resolve(at >= 0 ? process.argv[at + 1]! : join(ROOT, 'dist', 'mercury.mjs'))
const node = join(dirname(dist), 'vendor', 'node', ...(process.platform === 'win32' ? ['node.exe'] : ['bin', 'node']))
if (!existsSync(dist) || !existsSync(node)) {
  console.error(`x built bundle absent: ${dist}; run bun run build.ts first`)
  process.exit(2)
}
const RULE = 'probeOllama in src/models/roads/local/localDiscovery.ts lists every tag and bounds only its POST /api/show reads'
const SHOW_BOUND = 32
const TAGS = Array.from({ length: 40 }, (_, n) => `fixture-${String(n + 1).padStart(2, '0')}:latest`)
const LOADED = TAGS[39]!
const UNLOADED = TAGS[38]!
let failures = 0
const check = (label: string, ok: boolean, detail: string): void => {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${RULE}`}`)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'ollama-tags-')))
const config = join(scratch, 'config')
const cwd = join(scratch, 'work')
mkdirSync(cwd, { recursive: true })
seedFirstRun(config, [cwd])
const ollama = createFakeOllama({ pulled: TAGS })
ollama.state.loaded.set(LOADED, { contextLength: 32_768, expiresAt: new Date(Date.now() + 3_600_000).toISOString() })
const served = await serveFakeOllama(ollama, 0)

async function turn(model: string): Promise<{ answer: string; asked: FakeOllamaRequest[] }> {
  const before = ollama.state.requests.length
  const child = spawn(node, [dist, 'run', '--model', model, 'say ready'], { cwd, env: { HOME: join(scratch, 'home'), PATH: searchPath('/usr/bin', '/bin', dirname(node)), MERCURY_CONFIG_DIR: config, MERCURY_LOCAL_PROBE_TARGETS: `ollama=${served.root}`, HF_HUB_CACHE: join(scratch, 'hub'), MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1', MERCURY_CREDENTIAL_STORE: 'file', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' } })
  let answer = ''
  child.stdout.on('data', chunk => (answer += chunk))
  child.stderr.on('data', chunk => (answer += chunk))
  child.stdin.end()
  const ceiling = setTimeout(() => child.kill('SIGKILL'), 120_000)
  await new Promise(done => child.on('close', done))
  clearTimeout(ceiling)
  return { answer: answer.trim(), asked: ollama.state.requests.slice(before) }
}

const shownOf = (asked: FakeOllamaRequest[]): string[] => asked.filter(entry => entry.path === '/api/show').map(entry => String((entry.body as { model?: unknown } | undefined)?.model))
const at0 = (asked: FakeOllamaRequest[], path: string, tag: string): number => asked.findIndex(entry => entry.path === path && (entry.body as { model?: unknown } | undefined)?.model === tag)

console.log(`Ollama tags — bundle ${dist} · ${TAGS.length} tags pulled, ${LOADED} loaded`)
try {
  const none = await turn('local/no-such-model')
  check(`one read of the tag list asks no more than ${SHOW_BOUND} model details`, shownOf(none.asked).length > 0 && shownOf(none.asked).length <= SHOW_BOUND * none.asked.filter(entry => entry.path === '/api/tags').length, `${shownOf(none.asked).length} POST /api/show for ${none.asked.filter(entry => entry.path === '/api/tags').length} GET /api/tags`)
  check('the loaded tag past the bound is among the details read', shownOf(none.asked).includes(LOADED), `details were read for ${shownOf(none.asked).length} tags, the last ${shownOf(none.asked).at(-1)}`)

  const loaded = await turn(`local/${LOADED}`)
  check('the loaded tag past the bound answers a turn', loaded.answer.includes('ready') && at0(loaded.asked, '/api/chat', LOADED) >= 0, `answer: ${loaded.answer.slice(0, 300)}`)

  const unloaded = await turn(`local/${UNLOADED}`)
  const showAt = at0(unloaded.asked, '/api/show', UNLOADED)
  const chatAt = at0(unloaded.asked, '/api/chat', UNLOADED)
  check('a tag past the bound that is not loaded answers a turn', unloaded.answer.includes('ready') && chatAt >= 0, `answer: ${unloaded.answer.slice(0, 300)}`)
  check('its details are read before its first chat is sent', showAt >= 0 && showAt < chatAt, `POST /api/show at request ${showAt}, POST /api/chat at request ${chatAt}`)
} finally {
  served.server.close()
  rmSync(scratch, { recursive: true, force: true })
}

console.log(`ollama lists every tag: ${failures} failed`)
process.exit(failures ? 1 : 0)
