import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { splashTierOf } from '../../assets/splash/splash-core.mjs'
import { builtDist } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { recordPty } from '../lib/ptyRecorder.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[]) => void }
const COLOR = /\x1b\[(?:[0-9;]*;)?(?:3[0-79]|38;[25];[0-9;]+|4[0-79]|48;[25];[0-9;]+|9[0-7]|10[0-7])m/
const FACE = /█▀▀▀█/
const shown = (bytes: string): string => bytes.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')

async function cockpit(env: Record<string, string>): Promise<{ painted: string; colored: boolean }> {
  const home = mkdtempSync(join(tmpdir(), 'force-color-off-'))
  seedFirstRun(home, [home])
  const pty = recordPty({
    argv: [nodeBinPath(), builtDist()],
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, MERCURY_CONFIG_DIR: home, MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_SPLASH: 'off', NODE_DISABLE_COMPILE_CACHE: '1', ANTHROPIC_API_KEY: 'fixture-key-000', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', TERM: 'xterm-256color', COLORTERM: 'truecolor', ...env },
    cols: 100,
    rows: 30,
    path: join(home, 'pty.bin'),
  })
  const painted = (): string => Buffer.concat(pty.records.filter(record => record.direction === 'output').map(record => record.bytes)).toString('utf8')
  let ended = false
  void pty.exited.then(() => { ended = true })
  try {
    while (!FACE.test(shown(painted())) && !ended) await new Promise(resume => setTimeout(resume, 50))
    await new Promise(resume => setTimeout(resume, 400))
    return { painted: painted(), colored: COLOR.test(painted()) }
  } finally {
    await pty.close()
    reapDaemonFoldersSync([home])
    removeScratch(home)
  }
}

const legs = ['0', 'false', '4', 'garbage'].flatMap((force): Array<Record<string, string>> => [{ FORCE_COLOR: force }, { FORCE_COLOR: force, NO_COLOR: '1' }])
const [control, ...stripped] = await Promise.all([cockpit({}), ...legs.map(env => cockpit(env))])
assert.ok(FACE.test(shown(control.painted)) && control.colored, `the control: with no FORCE_COLOR and COLORTERM=truecolor the cockpit must paint colour, or this proof cannot see colour at all. ${JSON.stringify(control.painted.slice(-300))}`)
for (const [index, env] of legs.entries()) {
  const leg = stripped[index]!
  assert.ok(FACE.test(shown(leg.painted)), `the cockpit drew no boot face with ${JSON.stringify(env)}: ${JSON.stringify(leg.painted.slice(-300))}`)
  assert.equal(leg.colored, false, `a disabled FORCE_COLOR must strip colour from the cockpit: change the FORCE_COLOR handling in src/screen/renderer/colorize.ts (colorStripped, colorize). ${JSON.stringify(env)} painted ${JSON.stringify(leg.painted.match(COLOR)?.[0])}`)
}
const plain = (env: Record<string, string>, platform = 'linux') => splashTierOf({ TERM: 'xterm-256color', ...env }, platform) === 'plain'
for (const force of ['0', 'false', '4', 'garbage']) {
  assert.equal(plain({ FORCE_COLOR: force }), true, `change splashTierOf in assets/splash/splash-core.mjs so FORCE_COLOR=${force} disables colour`)
  assert.equal(plain({ FORCE_COLOR: force, NO_COLOR: '1' }), true, `change splashTierOf in assets/splash/splash-core.mjs so FORCE_COLOR=${force} with NO_COLOR=1 disables colour`)
}
for (const force of ['', '1', '2', '3', 'true']) assert.equal(plain({ FORCE_COLOR: force, NO_COLOR: '1' }), false, `change splashTierOf in assets/splash/splash-core.mjs so FORCE_COLOR=${force} keeps colour on`)
assert.equal(plain({ NO_COLOR: '1' }), true, 'change splashTierOf in assets/splash/splash-core.mjs so NO_COLOR=1 alone disables colour')
assert.equal(plain({}), false, 'change splashTierOf in assets/splash/splash-core.mjs so an empty environment with TERM=xterm-256color keeps colour on')
assert.equal(splashTierOf({}, 'win32') === 'plain', false, 'change splashTierOf in assets/splash/splash-core.mjs so an empty win32 environment keeps colour on')
assert.equal(splashTierOf({ NO_COLOR: '1' }, 'win32') === 'plain', true, 'change splashTierOf in assets/splash/splash-core.mjs so NO_COLOR=1 disables colour on win32')
console.log('PASS tui-06 disabled FORCE_COLOR values strip cockpit and standalone splash colours')
