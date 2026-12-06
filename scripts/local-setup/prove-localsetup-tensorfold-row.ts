#!/usr/bin/env bun
import { loopbackFetch } from './fixtures/loopbackFetch.ts'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEY, mountOffscreen, pinScratchHome, releaseScratchHome, settle, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'

const framesAt = process.argv.indexOf('--frames')
const FRAMES = framesAt < 0 ? undefined : process.argv[framesAt + 1]
if (FRAMES !== undefined) mkdirSync(FRAMES, { recursive: true })
const home = pinScratchHome('localsetup-tensorfold-row')
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const { readSetupTensorFold, setupGroupsFor, SETUP_GROUP_NAMES } = await import('../../src/models/local-setup/setupList.ts')
const helm = await import('../../src/screen/cockpit/helmFocus.ts')
const popup = await import('../../src/screen/cockpit/settingsPopup.ts')
const React = await import('react')
const h = React.createElement
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.tsx')
const { localSetupPopupRequest } = await import('../../src/commands/localsetup/localsetup.tsx')

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 500)}` : ''}`)
}
const seam = (platform: NodeJS.Platform) => ({ fetchImpl: loopbackFetch, platform, home, configHome: home, cwd: home, totalMemoryBytes: 48 * 1024 ** 3, availableMemory: async () => 32 * 1024 ** 3, machine: { limitBytes: 36 * 1024 ** 3, source: 'the proof' }, which: async () => undefined, exists: (path: string) => path.startsWith(home), currentModel: () => 'local/old', hubBase: 'http://127.0.0.1:9' })

console.log("§1 the TENSORFOLD group of /localsetup: on darwin and linux, below Mercury's own groups; none on win32")
for (const platform of ['darwin', 'linux', 'win32'] as const) {
  const groups = setupGroupsFor(platform)
  const own = ['bank', 'hub', 'ollama'] as const
  if (platform === 'win32') check('win32: no TENSORFOLD group, as no pointer stood there before', !groups.includes('tensorfold'), groups.join('|') + ' — change setupGroupsFor in src/models/local-setup/setupList.ts')
  else check(`${platform}: TENSORFOLD stands below the Bank, Hugging Face and Ollama`, own.every(group => groups.indexOf(group) >= 0 && groups.indexOf(group) < groups.indexOf('tensorfold')), groups.join('|') + ' — change setupGroupsFor in src/models/local-setup/setupList.ts')
}
{
  const mac = (await readSetupTensorFold(seam('darwin') as never)).heading
  const linux = (await readSetupTensorFold(seam('linux') as never)).heading
  check("the heading's words: this Mac on macOS, the NVIDIA GPU on Linux, and ↵ opens /tensorfold on both", mac.status.startsWith('MLX on this Mac') && linux.status.startsWith("on this machine's NVIDIA GPU") && mac.act?.words === 'opens /tensorfold' && linux.act?.words === 'opens /tensorfold', `${mac.status} | ${linux.status} — change readSetupTensorFold in src/models/local-setup/setupList.ts`)
}

async function open(columns: number, rows: number): Promise<Mounted> {
  const m = await mountOffscreen(h(AppStateProvider as never, {} as never, h(ThemeProvider as never, {} as never, h(SettingsPopupSlot as never, { overlay: true } as never))), columns, rows)
  popup.openSettingsPopup(localSetupPopupRequest(undefined, { seam: seam('darwin') } as never))
  await waitFor(() => m.screen().includes(SETUP_GROUP_NAMES.tensorfold + ' ·') && !m.screen().includes('reading'), 15000)
  await settle(300)
  return m
}
async function walkTo(m: Mounted, focused: (row: string) => boolean): Promise<boolean> {
  for (const key of [KEY.up, KEY.down]) {
    for (let step = 0; step < 40; step++) {
      if (m.lines().some(row => row.includes('❯') && focused(row))) return true
      m.push(key)
      await settle(120)
    }
  }
  return false
}

console.log('§2 ↵ on the TENSORFOLD heading opens /tensorfold: the popup closes and /tensorfold is the command the chat runs')
for (const [columns, rows] of [[120, 40], [80, 24]] as const) {
  const m = await open(columns, rows)
  const reached = await walkTo(m, row => row.includes(SETUP_GROUP_NAMES.tensorfold + ' ·'))
  if (FRAMES !== undefined) writeFileSync(join(FRAMES, `25-localsetup-tensorfold-${columns}x${rows}.txt`), `${m.lines().join('\n')}\n`)
  m.push(KEY.enter)
  await settle(300)
  check(`${columns}x${rows}: the cursor reaches the TENSORFOLD heading and ↵ closes the popup`, reached && !popup.isSettingsPopupOpen(), 'the tensorfold act of LocalSetupPopupBody in src/commands/localsetup/localsetup.tsx must call closeSettingsPopup')
  check(`${columns}x${rows}: /tensorfold is dispatched`, helm.consumeCommandDispatch() === '/tensorfold', 'the tensorfold act of LocalSetupPopupBody in src/commands/localsetup/localsetup.tsx must call requestCommandDispatch with /tensorfold')
  m.unmount()
  popup.closeSettingsPopup()
  await settle(80)
}

console.log('§3 ↵ on a TensorFold row hands that model to /tensorfold')
{
  const first = (await readSetupTensorFold(seam('darwin') as never)).rows.find(row => !row.dim)
  check("the group lists /tensorfold's own starting points", first !== undefined, 'readTensorFoldInventory answered no row that fits — readSetupTensorFold in src/models/local-setup/setupList.ts')
  if (first !== undefined) {
    const m = await open(120, 40)
    const reached = await walkTo(m, row => row.includes(first.name) && row.includes('↵ open'))
    m.push(KEY.enter)
    await settle(300)
    const sent = helm.consumeCommandDispatch()
    check('↵ on its row dispatches /tensorfold with that model', reached && sent === `/tensorfold ${first.act.kind === 'tensorfold' ? first.act.repo : ''}`, `${String(sent)} — the tensorfold act of LocalSetupPopupBody in src/commands/localsetup/localsetup.tsx`)
    m.unmount()
    popup.closeSettingsPopup()
  }
}

console.log('§4 a TensorFold row that does not fit says its need and the room in GiB, each to one decimal')
{
  const { __pinTensorFoldMachineForTest } = await import('../../src/models/tensorfold/engine.ts')
  const ram = 8 * 1024 ** 3
  __pinTensorFoldMachineForTest({ platform: 'darwin', ramBytes: ram, chip: 'Apple M2', usableBytes: Math.round((ram * 2) / 3), usableSource: 'metal' })
  const tight = (await readSetupTensorFold({ ...seam('darwin'), totalMemoryBytes: ram } as never)).rows.filter(row => row.dim)
  check('on an 8 GiB Mac with 5.3 GiB for models, every row that does not fit reads needs N.N GiB of 5.3 GiB, in its state and in its line under the title', tight.length > 0 && tight.every(row => /^does not fit · needs \d+\.\d GiB of 5\.3 GiB$/.test(row.state) && row.tag.includes(` · ${row.state} · `)), `${tight.map(row => row.state).join(' | ') || 'no row was dim'} — the state words of readSetupTensorFold in src/models/local-setup/setupList.ts go through gibWords, as the GGUF rows' do`)
}

await releaseScratchHome(home)
console.log(failures === 0 ? '\nprove-localsetup-tensorfold-row: ALL GREEN' : `\nprove-localsetup-tensorfold-row: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
