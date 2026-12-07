import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { KEY, mountOffscreen, pinSourceRef, settle, waitFor } from '../lib/settingsPopupHarness.js'

pinSourceRef()

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '0.0.0-prover' }
for (const name of ['GOOGLE_API_KEY', 'GEMINI_API_KEY', 'MERCURY_GEMINI_OAUTH_CLIENT_ID', 'MERCURY_GEMINI_OAUTH_CLIENT_SECRET']) delete process.env[name]
const home = mkdtempSync(join(tmpdir(), 'connect-lifecycle-'))
process.env.MERCURY_CONFIG_DIR = home

const geminiAccounts = await import('../../src/models/roads/gemini/geminiAccounts.js')
const geminiLogin = await import('../../src/models/roads/gemini/geminiLogin.js')
const { GEMINI_PLAN_BACK_NOTE } = await import('../../src/models/sign-in/gemini-connect/geminiConnectGuide.js')
const { enableConfigs } = await import('../../src/platform/config/globalConfig.js')
enableConfigs()
const hfLogin = await import('../../src/models/roads/huggingface/huggingfaceLogin.js')
const kimiLogin = await import('../../src/models/roads/moonshot/moonshotLogin.js')

type Outcome = { ok: boolean; stored: boolean; receipt: string }
const pending: Array<{ resolve: (outcome: Outcome) => void; reject: (error: Error) => void }> = []
const store = (): Promise<Outcome> => new Promise((resolve, reject) => pending.push({ resolve, reject }))
let cancelCount = 0
let pasted = ''
const begin = () => {
  let reject!: (error: Error) => void
  const result = new Promise<never>((_, fail) => { reject = fail })
  return {
    authorizeUrl: 'https://accounts.google.com/fixture',
    result,
    completeWithRedirect: (value: string) => { pasted = value },
    cancel: () => { cancelCount++; reject(new Error('fixture cancelled')) },
  }
}
mock.module('../../src/models/roads/gemini/geminiAccounts.js', () => ({
  ...geminiAccounts,
  beginGeminiBrowserConnect: begin,
  beginGeminiPlanBrowserConnect: begin,
}))
mock.module('../../src/models/roads/gemini/geminiLogin.js', () => ({ ...geminiLogin, storeGeminiApiKeyLogin: store }))
const failDevice = async () => { throw new Error('fixture sign-in failed') }
mock.module('../../src/models/roads/huggingface/huggingfaceLogin.js', () => ({ ...hfLogin, storeHuggingfaceTokenLogin: store, runHuggingfaceDeviceLogin: failDevice }))
mock.module('../../src/models/roads/moonshot/moonshotLogin.js', () => ({ ...kimiLogin, storeMoonshotApiKeyLogin: store, runKimiDeviceLogin: failDevice }))
mock.module('../../src/platform/host-os/browser.js', () => ({ openBrowser: async () => true, openPath: async () => true }))

const { GeminiConnect } = await import('../../src/models/sign-in/flow-cards/GeminiConnect.js')
const { HuggingfaceConnect } = await import('../../src/models/sign-in/flow-cards/HuggingfaceConnect.js')
const { KimiConnect } = await import('../../src/models/sign-in/flow-cards/KimiConnect.js')
const { KeybindingSetup } = await import('../../src/screen/keys/KeybindingProviderSetup.js')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.js')
const { PopupCompactContext } = await import('../../src/screen/overlays/popupFormContext.js')

async function mount(Component: typeof GeminiConnect, results: unknown[]) {
  return mountOffscreen(createElement(AppStateProvider, null,
    createElement(KeybindingSetup, null,
      createElement(PopupCompactContext.Provider, { value: { compact: true, setMarker: () => {} } },
        createElement(Component, { onResult: result => results.push(result) })))), 100, 30)
}
const press = async (board: Awaited<ReturnType<typeof mount>>, key: string): Promise<void> => { board.push(key); await settle(80) }

for (const Component of [GeminiConnect, HuggingfaceConnect, KimiConnect]) {
  const results: unknown[] = []
  const board = await mount(Component, results)
  try {
    await settle(150)
    await press(board, KEY.down)
    await press(board, KEY.enter)
    await press(board, 'fixture-private-key-value')
    assert(!board.screen().includes('fixture-private-key-value'), `${Component.name}: key masked`)
    const before = pending.length
    await press(board, KEY.enter)
    await press(board, KEY.enter)
    assert.equal(pending.length, before + 1, `${Component.name}: one store in flight`)
    pending[before]!.reject(new Error('fixture store failed'))
    assert(await waitFor(() => board.screen().includes('fixture store failed'), 2000), `${Component.name}: rejection shown`)
    await press(board, KEY.enter)
    assert.equal(pending.length, before + 2, `${Component.name}: failed store can retry`)
    await press(board, KEY.esc)
    pending[before + 1]!.resolve({ ok: true, stored: true, receipt: 'fixture stored' })
    await settle(100)
    assert.deepEqual(results, [{ ok: true, receipt: 'fixture stored' }], `${Component.name}: a store landing after Back is disclosed`)
    console.log(`PASS ${Component.name}: masked key, one submit, rejection, retry, landed store disclosed`)
  } finally { board.unmount() }
}

for (const leg of ['plan', 'oauth'] as const) {
  if (leg === 'oauth') geminiAccounts.writeGeminiOauthClientConfig({ clientId: 'fixture-client.apps.googleusercontent.com' })
  const results: unknown[] = []
  const board = await mount(GeminiConnect, results)
  try {
    await settle(150)
    if (leg === 'oauth') { await press(board, KEY.down); await press(board, KEY.down) }
    await press(board, KEY.enter)
    assert(await waitFor(() => board.screen().includes('paste the redirected URL'), 2000), `src/models/sign-in/flow-cards/GeminiConnect.tsx ${leg} browser connect did not paint 'paste the redirected URL': ${board.screen().slice(0, 140)}`)
    assert.equal(board.screen().includes(GEMINI_PLAN_BACK_NOTE), leg === 'plan', `src/models/sign-in/flow-cards/GeminiConnect.tsx ${leg}: the re-enabled line shows under Sign in with Google the first time it is picked, and under no other row: ${board.screen().slice(0, 200)}`)
    await press(board, 'fixture-authorization-code')
    assert(!board.screen().includes('fixture-authorization-code'), `${leg}: redirect code masked`)
    await press(board, KEY.enter)
    assert.equal(pasted, 'fixture-authorization-code', `${leg}: original code delivered`)
    const before = cancelCount
    board.unmount()
    await settle(100)
    assert.equal(cancelCount, before + 1, `${leg}: listener cancelled`)
    assert.equal(results.length, 0, `${leg}: unmount cancellation cannot settle the parent`)
    console.log(`PASS ${leg}: masked redirect, original submitted, cancelled listener, stale rejection`)
  } finally { board.unmount() }
}

{
  const board = await mount(GeminiConnect, [])
  try {
    await settle(150)
    await press(board, KEY.enter)
    assert(await waitFor(() => board.screen().includes('paste the redirected URL'), 2000), `src/models/sign-in/flow-cards/GeminiConnect.tsx: a second Sign in with Google did not reach the browser step: ${board.screen().slice(0, 140)}`)
    assert(!board.screen().includes(GEMINI_PLAN_BACK_NOTE), 'src/models/sign-in/flow-cards/GeminiConnect.tsx: the re-enabled line shows once for a config home (hasSeenGoogleSignInNote), not at every sign-in')
    console.log('PASS the re-enabled line shows once')
  } finally { board.unmount() }
}

for (const Component of [HuggingfaceConnect, KimiConnect]) {
  const results: unknown[] = []
  const board = await mount(Component, results)
  try {
    await settle(150)
    await press(board, KEY.enter)
    if (Component === KimiConnect) await press(board, KEY.enter)
    assert(await waitFor(() => results.length > 0, 2000), `${Component.name}: rejected device login settles`)
    assert.deepEqual(results, [{ ok: false, receipt: 'fixture sign-in failed' }])
    console.log(`PASS ${Component.name}: device rejection returned`)
  } finally { board.unmount() }
}

{
  const board = await mount(GeminiConnect, [])
  try {
    await settle(150)
    for (let i = 0; i < 3; i++) await press(board, KEY.down)
    await press(board, KEY.enter)
    await press(board, KEY.enter)
    await press(board, 'fixture-client-secret')
    assert(board.screen().includes('***************secret'), board.screen())
    await press(board, KEY.esc)
    await press(board, KEY.enter)
    assert(!board.screen().includes('***************secret'), 'client secret cleared when leaving its field')
    console.log('PASS Gemini client secret cleared on back')
  } finally { board.unmount() }
}

console.log('PASS connect lifecycle')
process.exit(0)
