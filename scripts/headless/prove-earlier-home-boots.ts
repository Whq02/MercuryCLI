#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'
import { RETIRED_ENGINE_ENV, RETIRED_ENGINE_FLAG, RETIRED_ENGINE_MODEL, RETIRED_ENGINE_PROBE_KIND, earlierHomeFiles, earlierPodRecord } from '../identity/forbidden-retired-engine.ts'

const REPO = join(import.meta.dir, '..', '..')
const argAfter = (flag: string): string | undefined => {
  const at = process.argv.indexOf(flag)
  return at < 0 ? undefined : process.argv[at + 1]
}
const DIST = resolve(argAfter('--dist') ?? join(REPO, 'dist', 'mercury.mjs'))
if (!existsSync(DIST)) {
  console.log(`  [SKIP] ${DIST} absent — build first`)
  process.exit(0)
}
console.log(`build under proof: ${DIST}`)
const VENDORED_NODE = vendoredNodeIn(join(DIST, '..'))
const NODE = existsSync(VENDORED_NODE) ? VENDORED_NODE : (Bun.which('node') ?? 'node')
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'earlier-home-boots-')))
process.env.MERCURY_CONFIG_DIR = join(ROOT, 'proof-home')

const { startLocalEngineFixture } = await import('../provider-compat/localEngineFixture.ts')
const { hostRunner } = await import('../lib/runnerHost.ts')
const { seedFirstRun } = await import('../lib/firstRunSeed.ts')

let failures = 0
const FIX = 'a home an earlier release wrote takes the road any unknown input takes: the settings are read by getSettingsWithErrors in src/platform/settings/settings.ts, a local model nobody serves is answered by localModelNotServedNote in src/daemon/concourse-workers/admitModel.ts, a probe target by localProbeTargets in src/models/roads/local/localDiscovery.ts, and nothing reads the files it left'
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${detail.slice(0, 1400)} — ${FIX}` : ''}`)
}
function section(title: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + title)
}
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const SERVED = 'qwen3.5-4b'
const POD = 'earlier-pod'

type Ran = { booted: boolean; rows: Array<Record<string, unknown>>; stderr: string }
async function session(name: string, settingsModel: string, argv: string[], say: string | null): Promise<Ran> {
  const fixture = startLocalEngineFixture({ model: SERVED })
  const world = join(ROOT, name)
  const home = join(world, 'home')
  const cwd = join(world, 'project')
  const cfg = join(home, '.mercury')
  mkdirSync(join(cfg, 'tmp'), { recursive: true })
  mkdirSync(cwd, { recursive: true })
  writeFileSync(join(cwd, 'README.md'), '# a project\n')
  spawnSync('git', ['init', '-q', cwd])
  seedFirstRun(cfg, [cwd])
  const files = { ...earlierHomeFiles(POD), ['host/pods/' + POD + '.json']: JSON.stringify(earlierPodRecord(POD, '2026-12-01T09:00:00.000Z', 0.89)) + '\n' }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cfg, path)), { recursive: true })
    writeFileSync(join(cfg, path), text, { mode: 0o600 })
  }
  writeFileSync(join(cfg, 'settings.json'), JSON.stringify({ engine: { model: settingsModel, backups: [settingsModel] }, environment: { values: RETIRED_ENGINE_ENV } }, null, 2) + '\n')
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    TERM: 'dumb',
    MERCURY_CONFIG_DIR: cfg,
    MERCURY_TMPDIR: join(cfg, 'tmp'),
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_LOCAL_PROBE_TARGETS: `${RETIRED_ENGINE_PROBE_KIND}=http://127.0.0.1:9,mercury=${fixture.root}`,
    MERCURY_CREDENTIAL_STORE: 'file',
    ...RETIRED_ENGINE_ENV,
  }
  const host = hostRunner({ dist: DIST, node: NODE, cwd, home, env, argv, report: () => {} })
  host.onAsk(() => ({ outcome: 'deny', message: 'no tools in this proof' }) as never)
  const killer = setTimeout(() => host.child.kill('SIGKILL'), 120_000)
  const ran: Ran = { booted: false, rows: [], stderr: '' }
  try {
    await host.initialize()
    ran.booted = true
    if (say !== null) {
      fixture.reply({ reasoning: 'Five words about the sea.', text: say })
      await host.prompt('Reply with exactly five words about the sea.')
      await host.waitFor('the first turn', (row: { type?: unknown; turn?: unknown }) => row.type === 'outcome' && row.turn === 1, 60_000).catch(() => undefined)
    }
  } catch (error) {
    ran.stderr = String(error)
  } finally {
    ran.rows = host.rows as never
    ran.stderr += host.stderr()
    host.end()
    await Promise.race([host.exited, sleep(8_000)])
    clearTimeout(killer)
    host.child.kill('SIGKILL')
    host.peer.close('the proof ended the runner')
    fixture.stop()
  }
  const untouched = Object.entries(earlierHomeFiles(POD)).filter(([path, text]) => !existsSync(join(cfg, path)) || readFileSync(join(cfg, path), 'utf8') !== text).map(([path]) => path)
  if (untouched.length > 0) ran.stderr += ` · rewritten or gone: ${untouched.join(', ')}`
  return ran
}

type Outcome = { status?: string; error?: { message?: string; class?: string } }
const outcomeOf = (ran: Ran): Outcome | undefined => ran.rows.find(row => row.type === 'outcome' && row.turn === 1) as Outcome | undefined
const said = (ran: Ran): string => JSON.stringify(ran.rows.filter(row => row.type !== 'init' && row.type !== 'system'))
const NEVER = 'local/nemotron-lightning'

section('1 · a home whose settings name the removed model, a name Mercury\'s engine serves today: the session boots, and its turn is answered as any model of the engine that nothing serves')
{
  const removed = await session('removed', RETIRED_ENGINE_MODEL, [], 'Deep blue waves crash endlessly.')
  const never = await session('never', NEVER, [], 'Deep blue waves crash endlessly.')
  const out = outcomeOf(removed)
  check('the session boots: the runner answers initialize and takes the turn on the model the settings name', removed.booted && removed.rows.some(row => row.type === 'turn' && row.state === 'started' && row.model === RETIRED_ENGINE_MODEL), removed.stderr + said(removed))
  check('the turn fails as a model failure that names /model, with no word of what the model once was', out?.status === 'failed' && out.error?.class === 'model' && out.error.message?.includes('/model') === true && out.error.message.includes(`'${RETIRED_ENGINE_MODEL}' cannot run`) && !/retired|removed|renamed|no longer/i.test(out.error.message), JSON.stringify(out))
  check('it is the sentence another model of Mercury\'s engine gets when nothing serves it, none of its own', out?.error?.message?.replaceAll(RETIRED_ENGINE_MODEL, '<id>') === outcomeOf(never)?.error?.message?.replaceAll(NEVER, '<id>') && outcomeOf(never)?.status === 'failed', JSON.stringify([out, outcomeOf(never)]))
  check('what the earlier release left in the home is as it was written', !removed.stderr.includes('rewritten or gone'), removed.stderr)
}

section("2 · the same home on a model that is served: the retired flags in its environment and a probe target of the retired kind stop nothing, and the turn answers")
{
  const served = await session('served', RETIRED_ENGINE_MODEL, ['--model', `local/${SERVED}`], 'Deep blue waves crash endlessly.')
  const out = outcomeOf(served)
  check(`a turn on local/${SERVED} completes with the model's words`, served.booted && out?.status === 'completed' && said(served).includes('Deep blue waves crash endlessly.'), served.stderr + JSON.stringify(out) + said(served).slice(0, 600))
  check('what the earlier release left in the home is as it was written', !served.stderr.includes('rewritten or gone'), served.stderr)
}

section('3 · the retired flag of the launcher is an unknown option')
{
  const flag = (name: string): { status: number | null; words: string } => {
    const ran = spawnSync(NODE, [DIST, name, '--version'], { encoding: 'utf8', env: { ...process.env, MERCURY_CONFIG_DIR: join(ROOT, 'flag-home'), HOME: join(ROOT, 'flag-home') }, timeout: 60_000 })
    return { status: ran.status, words: `${ran.stdout}${ran.stderr}`.trim() }
  }
  const retired = flag(RETIRED_ENGINE_FLAG)
  const never = flag('--frobnicate-adapter')
  check('it exits and answers as a flag Mercury never had', retired.status === never.status && retired.words.replaceAll(RETIRED_ENGINE_FLAG, '<flag>') === never.words.replaceAll('--frobnicate-adapter', '<flag>') && !/retired|removed|renamed|no longer/i.test(retired.words), JSON.stringify([retired, never]))
  console.log(`  both: exit ${retired.status} · ${retired.words.split('\n')[0]?.replaceAll(RETIRED_ENGINE_FLAG, '<flag>')}`)
}

rmSync(ROOT, { recursive: true, force: true })
console.log(failures === 0 ? '\nprove-earlier-home-boots: ALL GREEN' : `\nprove-earlier-home-boots: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
