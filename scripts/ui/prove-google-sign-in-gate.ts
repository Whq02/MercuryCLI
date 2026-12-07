#!/usr/bin/env bun
import React from 'react'
import { mock } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEY, mountOffscreen, painted, pinScratchHome, pinSourceRef, releaseScratchHome, settle, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'
import type { DOMElement } from '../../src/screen/themedRenderer.js'

pinSourceRef()
const home = pinScratchHome('google-sign-in-gate')
for (const name of Object.keys(process.env)) if (/^(GOOGLE_|GEMINI_|MERCURY_GEMINI_|MERCURY_GOOGLE_|MERCURY_ANTIGRAVITY_)/.test(name)) delete process.env[name]
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC = '1'
const sent: string[] = []
globalThis.fetch = (async (input: string | URL | Request) => {
  sent.push(input instanceof Request ? input.url : String(input))
  throw new Error('the gate proof sends nothing')
}) as unknown as typeof fetch

const FIX = 'the gate is pressGeminiPlanGate and GEMINI_PLAN_GATE_LINE in src/models/sign-in/gemini-connect/geminiConnectGuide.ts; the card door is the plan branch of onChange in src/models/sign-in/flow-cards/GeminiConnect.tsx, the boot face door the gemini pick in src/screen/boot-face/logins/picks.ts with its warn row in src/screen/boot-face/logins/menuModel.ts'
let failures = 0
function check(label: string, pass: boolean, detail = ''): void {
  if (!pass) failures++
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${label}${pass ? '' : ` — ${detail ? `${detail} | ` : ''}${FIX}`}`)
}

const { enableConfigs } = await import('../../src/platform/settings/config.js')
enableConfigs()
async function stub(path: string, overrides: Record<string, unknown>): Promise<void> {
  const actual = await import(path)
  mock.module(path, () => ({ ...actual, ...overrides }))
}
let opened = 0
let planStarts = 0
let ownStarts = 0
const handles = () => ({ authorizeUrl: 'https://accounts.google.example/o/oauth2/v2/auth?state=fixture-gate', result: new Promise<never>(() => {}), completeWithRedirect() {}, cancel() {} })
await stub('../../src/screen/notifications/notifications.js', { useNotifications: () => ({ addNotification() {}, removeNotification() {} }) })
await stub('../../src/screen/model-picker/useCatalogueEpoch.js', { useCatalogueEpoch: () => 0 })
await stub('../../src/models/catalogue/computedDefault.js', { mostRecentSignInFamily: () => undefined })
await stub('../../src/platform/host-os/browser.js', { openBrowser: async () => { opened++; return true } })
await stub('../../src/models/roads/providerUsability.js', { resolveProviderUsability: () => ({}) })
await stub('../../src/models/roads/gemini/geminiAccounts.js', {
  beginGeminiPlanBrowserConnect: () => { planStarts++; return handles() },
  beginGeminiBrowserConnect: () => { ownStarts++; return handles() },
})

const guide = await import('../../src/models/sign-in/gemini-connect/geminiConnectGuide.js')
let nowMs = 1_765_000_000_000
const lapses: Array<{ at: number; run: () => void }> = []
guide._setGeminiPlanGateClockForProofs?.({ now: () => nowMs, after: (ms, run) => { lapses.push({ at: nowMs + ms, run }) } })
async function advance(ms: number): Promise<void> {
  nowMs += ms
  for (const due of lapses.filter(lapse => lapse.at <= nowMs)) {
    lapses.splice(lapses.indexOf(due), 1)
    due.run()
  }
  await painted(120)
}

const LINE = "Check Google's latest terms for your plan · ↵ twice signs in"
const WARNING = '38;2;219;161;61'
const PLAN_ROW = /Sign in with Google — your plan/
const SIZES = [[80, 24], [100, 26], [120, 40]] as const

const { Box, Text } = await import('../../src/screen/themedRenderer.js')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.js')
const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.js')
const { KeybindingSetup } = await import('../../src/screen/keys/KeybindingProviderSetup.js')
const { PopupHost } = await import('../../src/screen/overlays/PopupHost.js')
const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.js')
const { ScrollKeybindingHandler } = await import('../../src/screen/scroll-keys/ScrollKeybindingHandler.js')
const popup = await import('../../src/screen/cockpit/settingsPopup.js')
const { call } = await import('../../src/commands/logins/login.js')
const { BootLoginsScreen, collectLoginsScreenFacts } = await import('../../src/screen/boot-face/BootLoginsScreen.js')
const geminiAccounts = await import('../../src/models/roads/gemini/geminiAccounts.js')
const { getGlobalConfig } = await import('../../src/platform/config/globalConfig.js')

type Door = { name: string; m: Mounted; close: () => void; under: string; lineRow: () => number }
const words = (m: Mounted): string => m.lines().map(line => line.replace(/[│╭╮╰╯▲]/g, ' ')).join(' ').replace(/\s+/g, ' ')
const lineRows = (m: Mounted): number[] => m.lines().flatMap((line, at) => (line.includes('Check Google') ? [at] : []))
const lastIndex = (m: Mounted, pattern: RegExp): number => m.lines().findLastIndex(line => pattern.test(line))
async function press(m: Mounted, data: string): Promise<void> {
  m.push(data)
  await painted(120)
}

const context = { onChangeAPIKey() {}, setMessages() {}, getAppState: () => ({}), setAppState() {} } as never
async function cardDoor(columns: number, rows: number): Promise<Door> {
  const promptAndStatusRows = 5
  const hostRows = rows - promptAndStatusRows
  const ref = React.createRef<DOMElement>()
  const m = await mountOffscreen(
    React.createElement(AppStateProvider as never, {}, React.createElement(ThemeProvider as never, {}, React.createElement(KeybindingSetup, {},
      React.createElement(Box, { width: columns, height: rows, flexDirection: 'column' },
        React.createElement(Box, { ref, height: hostRows, flexDirection: 'column' }, ...Array.from({ length: hostRows }, (_, i) => React.createElement(Text, { key: i }, `CONTEXT ${i}`))),
        React.createElement(Box, { height: promptAndStatusRows, flexShrink: 0 }),
        React.createElement(ScrollKeybindingHandler, { isActive: true, scrollRef: { current: null } }),
        React.createElement(PopupHost, { hostRef: ref, children: (host: unknown) => React.createElement(SettingsPopupSlot, { host, overlay: true } as never) }),
      )))),
    columns,
    rows,
  )
  await settle(60)
  await call(() => {}, context, 'gemini')
  if (!(await waitFor(() => m.screen().includes('Mercury · logins'), 3000))) throw new Error(`the /logins popup did not mount at ${columns}x${rows}; scratch ${home}`)
  await press(m, KEY.enter)
  if (m.screen().includes('Sign in / re-login')) await press(m, KEY.enter)
  await waitFor(() => m.screen().includes('Connect Google Gemini'), 2000)
  return { name: `the card (/logins → Google Gemini) at ${columns}x${rows}`, m, close: () => { popup.closeSettingsPopup(); m.unmount() }, under: 'under the plan row', lineRow: () => lastIndex(m, PLAN_ROW) }
}

async function faceDoor(columns: number, rows: number): Promise<Door> {
  const facts = collectLoginsScreenFacts()
  const m = await mountOffscreen(
    React.createElement(AppStateProvider as never, {}, React.createElement(ThemeProvider as never, {}, React.createElement(KeybindingSetup, {},
      React.createElement(Box, { width: columns, height: rows, flexDirection: 'column' }, React.createElement(BootLoginsScreen, { facts, family: 'gemini', fullScene: { columns, rows } } as never))))),
    columns,
    rows,
  )
  await waitFor(() => m.screen().includes('logins') && m.lines().some(line => line.includes('❯')), 3000)
  await press(m, KEY.enter)
  await waitFor(() => m.lines().some(line => line.includes('❯') && PLAN_ROW.test(line)), 2000)
  return { name: `the boot face's Logins at ${columns}x${rows}`, m, close: () => m.unmount(), under: 'under its row', lineRow: () => lastIndex(m, PLAN_ROW) }
}

const DOORS = [{ open: cardDoor, waitWords: 'paste the redirected URL' }, { open: faceDoor, waitWords: 'If nothing opened, visit:' }] as const

try {
  for (const { open, waitWords } of DOORS) {
    for (const [columns, rows] of SIZES) {
      const door = await open(columns, rows)
      const { m } = door
      try {
        const before = { plan: planStarts, browser: opened }
        check(`${door.name}: the cursor stands on Sign in with Google and no line shows before a press`, m.lines().some(line => line.includes('❯') && PLAN_ROW.test(line)) && lineRows(m).length === 0, m.screen())
        await press(m, KEY.enter)
        const at = lineRows(m)
        const style = at.length === 1 ? m.styleAt(m.lines()[at[0]!]!.indexOf('Check Google'), at[0]!) : null
        check(`${door.name}: the first ↵ shows the line whole on one screen row, ${door.under}, in the warning colour`, at.length === 1 && m.lines()[at[0]!]!.includes(LINE) && door.lineRow() >= 0 && at[0]! > door.lineRow() && style?.fg === WARNING, `rows ${JSON.stringify(at)} under ${door.lineRow()} · fg ${style?.fg} · ${m.screen()}`)
        check(`${door.name}: the first ↵ starts no sign-in, no listener and no browser, and the rows stay`, planStarts === before.plan && opened === before.browser && !m.screen().includes(waitWords) && m.lines().some(line => PLAN_ROW.test(line)), `starts ${planStarts - before.plan} · browser ${opened - before.browser}`)
        if (open === cardDoor) {
          await press(m, KEY.down)
          check(`${door.name}: the warning stays in view while navigating the list`, m.lines().some(line => line.includes(LINE)) && m.lines().some(line => line.includes('❯') && line.includes('API key')), m.screen())
          await press(m, KEY.up)
        }
        await advance(1_000)
        await press(m, KEY.enter)
        check(`${door.name}: the second ↵ starts nothing and the line stays`, planStarts === before.plan && opened === before.browser && lineRows(m).length === 1 && !m.screen().includes(waitWords), `starts ${planStarts - before.plan} · ${m.screen()}`)
        await advance(18_999)
        await press(m, KEY.enter)
        check(`${door.name}: the third ↵ within 20 seconds of the first starts the sign-in, once, and the line goes`, planStarts === before.plan + 1 && (await waitFor(() => m.screen().includes(waitWords), 2000)) && lineRows(m).length === 0, `starts ${planStarts - before.plan} · ${m.screen()}`)
      } finally { door.close() }
    }
  }

  for (const { open } of DOORS) {
    const door = await open(80, 24)
    const { m } = door
    try {
      const start = planStarts
      await press(m, KEY.enter)
      await advance(19_999)
      check(`${door.name}: the line is still there at 19.999 seconds`, lineRows(m).length === 1, m.screen())
      await advance(1)
      check(`${door.name}: at 20 seconds the line goes by itself and nothing started`, lineRows(m).length === 0 && planStarts === start, m.screen())
      await press(m, KEY.enter)
      await press(m, KEY.enter)
      check(`${door.name}: after the 20 seconds the count starts over: two ↵ show the line and start nothing`, lineRows(m).length === 1 && planStarts === start, `starts ${planStarts - start}`)
      await press(m, KEY.enter)
      check(`${door.name}: …and the third starts the sign-in`, planStarts === start + 1, `starts ${planStarts - start}`)
    } finally { door.close() }
  }

  for (const { open } of DOORS) {
    const door = await open(80, 24)
    const { m } = door
    try {
      const start = planStarts
      await press(m, KEY.enter)
      await press(m, KEY.enter)
      nowMs += 20_000
      await press(m, KEY.enter)
      await press(m, KEY.enter)
      check(`${door.name}: a ↵ 20 seconds after the first counts as a first one even before the timer fires: two more start nothing`, planStarts === start && lineRows(m).length === 1, `starts ${planStarts - start}`)
      await press(m, KEY.enter)
      check(`${door.name}: …and the third of the new count starts the sign-in`, planStarts === start + 1, `starts ${planStarts - start}`)
    } finally { door.close() }
  }

  for (const { open } of DOORS) {
    const door = await open(80, 24)
    const { m } = door
    try {
      const start = planStarts
      await press(m, KEY.enter)
      await press(m, KEY.down)
      await press(m, KEY.enter)
      check(`${door.name}: ↵ on another row (the API key) takes that row's action and the line goes`, (await waitFor(() => /Key:|key:/.test(m.screen()), 2000)) && lineRows(m).length === 0, m.screen())
      await press(m, KEY.esc)
      await waitFor(() => m.lines().some(line => PLAN_ROW.test(line)), 2000)
      check(`${door.name}: back on the rows, the line is gone`, lineRows(m).length === 0, m.screen())
      if (!m.lines().some(line => line.includes('❯') && PLAN_ROW.test(line))) await press(m, KEY.up)
      await press(m, KEY.enter)
      await press(m, KEY.enter)
      check(`${door.name}: the count started over: two ↵ on Sign in with Google start nothing`, planStarts === start && lineRows(m).length === 1, `starts ${planStarts - start}`)
    } finally { door.close() }
  }

  for (const { open } of DOORS) {
    let door = await open(80, 24)
    const start = planStarts
    try {
      await press(door.m, KEY.enter)
      await press(door.m, KEY.enter)
      await press(door.m, KEY.esc)
      check(`${door.name}: esc leaves the rows and nothing started`, !door.m.lines().some(line => PLAN_ROW.test(line)) && planStarts === start, door.m.screen())
    } finally { door.close() }
    door = await open(80, 24)
    try {
      check(`${door.name}: back again, no line shows`, lineRows(door.m).length === 0, door.m.screen())
      await press(door.m, KEY.enter)
      check(`${door.name}: …and a ↵ is a first one again: the line, nothing started`, lineRows(door.m).length === 1 && planStarts === start, `starts ${planStarts - start}`)
    } finally { door.close() }
  }

  process.env.MERCURY_GEMINI_OAUTH_CLIENT_ID = 'fixture-gate-client.apps.googleusercontent.example'
  for (const { open } of DOORS) {
    const door = await open(80, 24)
    const { m } = door
    try {
      const own = ownStarts
      const start = planStarts
      await press(m, KEY.down)
      await press(m, KEY.down)
      check(`${door.name}: the cursor stands on the own OAuth client row`, m.lines().some(line => line.includes('❯') && /Google account — the client id comes from/.test(line)), m.screen())
      await press(m, KEY.enter)
      check(`${door.name}: another row's sign-in (your own OAuth client) starts on one ↵ and shows no line`, ownStarts === own + 1 && planStarts === start && lineRows(m).length === 0, `own ${ownStarts - own} · plan ${planStarts - start} · ${m.screen()}`)
    } finally { door.close() }
  }
  delete process.env.MERCURY_GEMINI_OAUTH_CLIENT_ID

  for (const { open } of DOORS) {
    writeFileSync(join(home, '.gemini-auth.json'), JSON.stringify({ version: 1, plan: { tokens: { accessToken: 'fixture-gate-access', refreshToken: 'fixture-gate-refresh', accessTokenExpiresAtMs: Date.now() + 3_600_000 }, projectId: 'fixture-gate-project', email: 'gate@example.invalid', tier: { paid: { id: 'g1-pro-tier', name: 'Google AI Pro' } }, tierReadAtMs: Date.now() }, preferredSource: 'api-key' }, null, 2) + '\n', { mode: 0o600 })
    process.env.GEMINI_API_KEY = 'fixture-gate-key'
    const door = await open(80, 24)
    const { m } = door
    try {
      const start = planStarts
      check(`${door.name}: with a stored Google sign-in that is not active, its row offers to make it active`, geminiAccounts.resolveGeminiAccount()?.kind === 'api-key' && m.lines().some(line => line.includes('❯') && /Sign in with Google — connected/.test(line)) && /connected \(Google AI Pro[^)]*\), not active/.test(words(m)), m.screen())
      await press(m, KEY.enter)
      check(`${door.name}: one ↵ makes the stored sign-in active, with no line and no new sign-in`, (await waitFor(() => geminiAccounts.resolveGeminiAccount()?.kind === 'plan', 2000)) && planStarts === start && lineRows(m).length === 0, `active ${geminiAccounts.resolveGeminiAccount()?.kind} · starts ${planStarts - start} · ${m.screen()}`)
    } finally {
      door.close()
      delete process.env.GEMINI_API_KEY
    }
  }

  const config = JSON.stringify(getGlobalConfig())
  check('nothing is remembered: the global config holds no key about a Google sign-in', !/google/i.test(config), config.slice(0, 400))
  check('nothing left loopback: no request was sent', sent.length === 0, sent.join(', '))
} finally {
  await releaseScratchHome(home)
}
console.log(`${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
