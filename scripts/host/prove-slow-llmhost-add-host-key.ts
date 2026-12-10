import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { captureEngineEntry, posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { openCloudBox } from './cloudBox.ts'

const driver = posixCaptureDriverOrSkip('llmhost add host key')
const REPO = join(import.meta.dir, '..', '..')
const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[]) => void }
const DOWN = '\x1b[B'

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1800)}`}`)
}

type Grid = Array<Array<{ c: string }>>
type Send = { requireAwait: true; awaitText: string; awaitPattern?: string; awaitSettleTicks: number; data: string; mark?: string }
const when = (awaitText: string, data: string, mark?: string): Send => ({ requireAwait: true, awaitText, awaitSettleTicks: 3, data, ...(mark === undefined ? {} : { mark }) })
const squeeze = (text: string): string => text.replace(/[│╭╮╰╯─]/g, '').replace(/\s+/g, '')

const box = openCloudBox('llmhost add host key', {}, { view: { reducedMotion: true }, activity: { tips: { enabled: false } } })
try {
  const config = join(box.work, 'config'), known = join(config, 'host', 'known_hosts')
  const { port, key } = (JSON.parse(readFileSync(join(config, 'host', 'boxes', 'proof.json'), 'utf8')) as { target: { port: number; key: string } }).target
  const env = { PATH: process.env.PATH, HOME: join(box.work, 'home'), TMPDIR: tmpdir(), MERCURY_CONFIG_DIR: config, MERCURY_DAEMON_DIR: join(config, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_BOOT_PREFLIGHT: '0', BROWSER: '/usr/bin/true', TERM: 'xterm-256color', ANTHROPIC_API_KEY: FIXTURE_API_KEY }
  const sent = async (): Promise<string> => `ED25519 ${/SHA256:\S+/.exec(await box.sh('ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub'))![0]}`
  const addInThePanel = (name: string, shows: string): { status: number | null; panel: string; err: string } => {
    const out = join(box.work, `${name}.json`), cfg = join(box.work, `${name}.cfg.json`)
    const sends: Send[] = [
      { ...when('↑↓', '\r'), awaitPattern: BOOT_FACE_READY },
      when('Type a prompt', '/llmhost\r'),
      when('MY COMPUTERS', '\x1b[<0;{X};{Y}M\x1b[<0;{X};{Y}m'),
      when('❯ This computer or another over SSH', '\r'),
      when('Add a box over SSH', DOWN.repeat(2 + readdirSync(join(config, 'host', 'boxes')).length)),
      when('› Add a box over SSH', '\r'),
      when('Name this computer', `${name}\r`),
      when('SSH host or config alias', '127.0.0.1\r'),
      when('SSH user', 'ci\r'),
      when('SSH port', `${port}\r`),
      when('Private key path', `${key}\r`),
      when('Operating system', DOWN + DOWN),
      when('› Linux', '\r'),
      when(shows, '', 'shown'),
    ]
    writeFileSync(cfg, JSON.stringify({ argv: [nodeBinPath(), builtDist()], cwd: join(box.work, 'repo'), cols: 150, rows: 90, total: 420, sends: sends.map((send, at) => at === 2 ? { ...send, targetText: 'This computer or another over SSH' } : send), readyText: shows, readySettleTicks: 3, stableTicks: 3, out }))
    const ran = spawnSync(driver.python, [captureEngineEntry(driver, REPO), cfg], { env, encoding: 'utf8', timeout: vshotBudgetMs(240_000) })
    reapDaemonFoldersSync([config])
    const marks = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { marks?: Array<{ label: string; grid: Grid }> }).marks ?? [] : []
    const shown = marks.find(mark => mark.label === 'shown')
    return { status: ran.status, panel: shown === undefined ? '' : shown.grid.map(row => row.map(cell => cell.c).join('').trimEnd()).filter(line => line.trim() !== '').join('\n'), err: ran.stderr.slice(-500) }
  }

  rmSync(known)
  const first = await sent()
  const added = addInThePanel('second', 'Computer · second')
  check('/llmhost, a computer added over SSH at an address Mercury has no key for: the panel shows the first-connection line with the type and fingerprint of the key it saved, as mercury host add prints it', added.status === 0 && squeeze(added.panel).includes(squeeze(`First connection to 127.0.0.1 port ${port} · its host key is saved · ${first}`)) && existsSync(join(config, 'host', 'boxes', 'second.json')), { ...added, first })

  execFileSync('docker', ['exec', box.container, 'sh', '-c', 'rm -f /etc/ssh/ssh_host_* && ssh-keygen -A >/dev/null && kill -HUP 1'])
  execFileSync('docker', ['exec', box.container, 'timeout', '20', 'sh', '-c', 'until ssh-keyscan -T 1 -t ed25519 localhost >/dev/null 2>&1; do sleep 0.1; done'])
  const second = await sent()
  const refused = addInThePanel('third', 'something may sit between')
  const words = `third · its host key has changed · it now sends ${second} · nothing was saved If you rebuilt the machine, that is why: forget its old key with ssh-keygen -R '[127.0.0.1]:${port}' -f '${known}' and start again. If you did not, something may sit between this computer and it.`
  check('after the machine\'s host key changes, adding it in the panel shows those two sentences and nothing of ssh\'s own block, and saves no computer', refused.status === 0 && second !== first && squeeze(refused.panel).includes(squeeze(words)) && !refused.panel.includes('Error:') && !refused.panel.includes('@@@') && !refused.panel.includes('REMOTE HOST IDENTIFICATION') && !existsSync(join(config, 'host', 'boxes', 'third.json')), { ...refused, words })
} finally {
  await box.close()
}

console.log(failures === 0 ? '✅ llmhost add host key: a computer added in the panel shows the host key Mercury saved at its first connection, and a changed key is told in Mercury\'s words' : `❌ llmhost add host key: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
