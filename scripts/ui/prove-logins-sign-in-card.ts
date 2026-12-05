#!/usr/bin/env bun
import React from 'react'
import { mock } from 'bun:test'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEY, mountOffscreen, painted, pinScratchHome, pinSourceRef, releaseScratchHome, waitFor } from '../lib/settingsPopupHarness.ts'
import { startStandInServer } from '../provauth/lib/signInStandIn.ts'
import { standIn as azureStandIn } from '../provauth/fixtures/sign-ins/azure.ts'
import { standIn as copilotStandIn } from '../provauth/fixtures/sign-ins/github-copilot.ts'
import { standIn as agentStandIn } from '../provauth/fixtures/sign-ins/gitlab-duo-agent.ts'
import { standIn as mantleStandIn } from '../provauth/fixtures/sign-ins/bedrock-mantle.ts'
import { standIn as snowflakeStandIn } from '../provauth/fixtures/sign-ins/snowflake.ts'

pinSourceRef()
const home = pinScratchHome('mercury-logins-sign-in-card')
const userHome = join(home, 'user-home')
mkdirSync(userHome)
process.env.HOME = userHome
process.env.USERPROFILE = userHome
for (const name of Object.keys(process.env)) if (/^MERCURY_COMPAT_|_API_KEY$|_TOKEN$/.test(name)) delete process.env[name]
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const standIns = startStandInServer(async () => new Response('no turn runs in this proof', { status: 500 }))
process.env.MERCURY_SIGN_IN_STAND_IN = standIns.origin
const stray: string[] = []
const fetchBefore = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const address = typeof input === 'string' || input instanceof URL ? String(input) : input.url
  if (new URL(address).hostname === '127.0.0.1') return fetchBefore(input, init)
  stray.push(address)
  return new Response('this proof stays on loopback', { status: 599 })
}) as typeof fetch
const opened: string[] = []
mock.module('../../src/platform/host-os/browser.js', () => ({
  openBrowser: async (url: string) => {
    opened.push(url)
    return true
  },
  openPath: async () => true,
}))
const approve = async (): Promise<void> => {
  const page = opened.at(-1)
  if (page !== undefined) await (await fetchBefore(page)).text()
}
const landing = async (): Promise<string> => (await fetchBefore(opened.at(-1) ?? standIns.origin, { redirect: 'manual' })).headers.get('location') ?? 'the page named no address'
const { enableConfigs } = await import('../../src/platform/settings/config.js')
enableConfigs()
const notifications = await import('../../src/screen/notifications/notifications.js')
mock.module('../../src/screen/notifications/notifications.js', () => ({ ...notifications, useNotifications: () => ({ addNotification() {}, removeNotification() {} }) }))

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

const { signIns, signInStoreName } = await import('../../src/models/sign-in/slot/list.js')
for (const signIn of signIns()) for (const name of [...(signIn.env ?? []), ...(signIn.sharedEnv ?? []), ...(signIn.plainEnv ?? [])]) delete process.env[name]
const { standInWords } = await import('../../src/models/sign-in/slot/reach.js')
const { forgetSignIn } = await import('../../src/models/sign-in/slot/store.js')
const { loginFamilyRows, loginFamilySectionOf, firstRunLoginFamilyRows, ADD_ENDPOINT_ROW_VALUE } = await import('../../src/models/sign-in/flow-cards/loginFamilyRows.js')
const { BootLoginsScreen, loginsMenuModelOf, collectLoginsScreenFacts, loginsPickOptions } = await import('../../src/screen/boot-face/BootLoginsScreen.js')
const { providerAuthList, providerAuthLogin, normalizeTerminalAuthFamily, unknownAuthFamilyMessage } = await import('../../src/commands/verbs/providerAuth.js')
const { Box, Text } = await import('../../src/screen/themedRenderer.js')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.js')
const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.js')
const { KeybindingSetup } = await import('../../src/screen/keys/KeybindingProviderSetup.js')
const { PopupHost } = await import('../../src/screen/overlays/PopupHost.js')
const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.js')
const popupStore = await import('../../src/screen/cockpit/settingsPopup.js')
const { call } = await import('../../src/commands/logins/login.js')

type Mounted = Awaited<ReturnType<typeof mountOffscreen>>
const storeFile = (id: string): string => join(home, signInStoreName(id))
const keptAnswer = (): string | undefined => (existsSync(storeFile('gitlab-duo-agent')) ? (JSON.parse(readFileSync(storeFile('gitlab-duo-agent'), 'utf8')) as { login?: { fields?: Record<string, string> } }).login?.fields?.groupSettings : undefined)
const clipboard = join(home, 'clipboard.txt')
const shell = (child: React.ReactNode) => React.createElement(AppStateProvider as never, {}, React.createElement(ThemeProvider as never, {}, React.createElement(KeybindingSetup, {}, child)))
const type = async (m: Mounted, data: string): Promise<void> => { for (const ch of data) { m.push(ch); await painted(40) } }
const press = async (m: Mounted, key: string): Promise<void> => { m.push(key); await painted(120) }
const squash = (text: string): string => text.replace(/[\s│╭╮╰╯]/g, '')
const flat = (m: Mounted): string => squash(m.screen())
const card = (m: Mounted): string => squash(m.screen().split('\n').map(row => (/[│╮╯]\s*$/.test(row) ? row : row.replace(/^.*[│╮╯]/, ''))).join('\n'))
const shows = (m: Mounted, ...all: string[]): Promise<boolean> => waitFor(() => all.every(each => card(m).includes(squash(each))), 4000)
const lists = (m: Mounted, ...all: string[]): Promise<boolean> => waitFor(() => all.every(each => flat(m).includes(squash(each))), 4000)
const mountChat = (columns: number, rows: number): Promise<Mounted> => {
  const host = React.createRef<import('../../src/screen/themedRenderer.js').DOMElement>()
  return mountOffscreen(shell(React.createElement(Box, { width: columns, height: rows, flexDirection: 'column' },
    React.createElement(Box, { ref: host, height: rows, flexDirection: 'column' }, React.createElement(Text, {}, 'Fixture chat')),
    React.createElement(PopupHost, { hostRef: host, children: (slot: never) => React.createElement(SettingsPopupSlot, { host: slot, overlay: true }) }))), columns, rows)
}
const context = { onChangeAPIKey() {}, setMessages() {}, getAppState: () => ({}), setAppState() {} } as never
const environment = { model: 'Opus 5', critter: 'Octopus', critterHue: '#B07BE0', dirBase: 'orchard-src', dirTail: '' }
const AZURE = { endpoint: 'https://walker-resource.openai.azure.com', key: azureStandIn.typed!.key!, deployments: 'walker-gpt' }
const COPILOT_NOTE = 'GitHub Copilot — turns on, in your GitHub account, every model that asks for consent'
const KEY_PAGE = `${standIns.origin}/console.aws.amazon.com/bedrock`
const PASTE = 'If the browser cannot return here, paste the address it ended on'
const SNOWFLAKE_NOTE = 'Snowflake Cortex — needs SNOWFLAKE$LOCAL_APPLICATION, which Snowflake is still adding to accounts'
const ASKS = ['three settings on in the top-level GitLab group it runs in', 'GitLab Duo Agent Platform; external MCP tools; and experiment and beta GitLab Duo features, which GitLab puts under its Testing Agreement', "They change for the whole group, and only the group's Owner can change them. Turn them on?", 'Yes, turn them on for the whole group', 'No, change nothing in GitLab']
const AGENT_ROW = '❯ GitLab Duo Agent — browser sign-in and a pasted address'
const AGENT_PASTE = 'Paste the address the browser ended on, or its code'
const OFF = ['Z.AI GLM Coding Plan is off.', 'A Coding Plan key pasted into /logins zai works today.', 'set credentials.zaiCodingPlanSignInAtOwnRisk to true in', 'settings.json.']
const CARD = 'src/models/sign-in/slot/card.ts is the card both faces draw; the boot face reads it in src/screen/boot-face/logins (runs.ts startSignInCardOf, flowKeys.ts, flowLines.ts) and the popup in src/models/sign-in/flow-cards/SignInCardConnect.tsx'

try {
  console.log('\n1 · every sign-in of the slot has its /logins row, in a section of its own')
  const menu = loginFamilyRows({ engineLegs: true })
  const own = signIns().filter(signIn => signIn.into === undefined)
  const kept = signIns().filter(signIn => signIn.into !== undefined)
  const suffix = ` · ${standInWords()}`
  const wrong = own.filter(signIn => {
    const rows = menu.filter(row => row.value === `compat/${signIn.id}`)
    return rows.length !== 1 || rows[0]!.label !== `${signIn.label} — ${signIn.how}${suffix}` || loginFamilySectionOf(rows[0]!) !== 'sign-in'
  })
  check(`each of the ${own.length} sign-ins that keep a login of their own has one row, compat/<id>, reading "<label> — <how>"`, own.length > 0 && wrong.length === 0, `${wrong.map(signIn => signIn.id).join(', ')} — signInRows in src/models/sign-in/slot/rows.ts, spread into loginFamilyRows after the OpenCode Zen row, with loginFamilySectionOf answering 'sign-in'`)
  const sections = menu.map(row => loginFamilySectionOf(row))
  check('they stand after the last provider row and before the add row, and the provider rows are still twenty-four', sections.filter(section => section === 'provider').length === 24 && sections.lastIndexOf('provider') < sections.indexOf('sign-in') && sections.lastIndexOf('sign-in') < menu.findIndex(row => row.value === ADD_ENDPOINT_ROW_VALUE), sections.join(','))
  check('the first-run card offers none of them', firstRunLoginFamilyRows(menu).every(row => loginFamilySectionOf(row) !== 'sign-in'), 'firstRunLoginFamilyRows in src/models/sign-in/flow-cards/loginFamilyRows.ts')
  check("a sign-in that keeps its login in a family has no row of its own and is offered in that family's pick", kept.length > 0 && kept.every(signIn => !menu.some(row => row.value.endsWith(`/${signIn.id}`)) && loginsPickOptions(signIn.into!.family as never).some(option => option.value === `sign-in/${signIn.id}` && option.label === `${signIn.label} — ${signIn.how}`)), `${kept.map(signIn => `${signIn.id}: ${JSON.stringify(loginsPickOptions(signIn.into!.family as never).map(option => option.value))}`).join(' · ')} — signInRowsInto in src/models/sign-in/slot/rows.ts, read by loginsPickOptions`)
  const face = loginsMenuModelOf(collectLoginsScreenFacts(), { selIdx: 0, environment })
  const summary = Object.fromEntries((face.summaryRows ?? []).map(row => [row.key, row.value]))
  check('the boot face lists them under "sign-ins and accounts" and counts them apart: Families 24', face.entries.filter(entry => entry.groupTitle === 'sign-ins and accounts').length === own.length && summary.Families === '24' && summary['Sign-ins'] === String(own.length), `${JSON.stringify(summary)} — loginsFamilyCounts and loginsSummaryRows in src/screen/boot-face/logins/facts.ts`)
  const listedIds = (await providerAuthList({ json: true }, { writeOut: () => {} })).rows.map(row => row.id)
  const offSaid: string[] = []
  const offLogin = await providerAuthLogin('sign-in/zai-coding-plan', {}, { writeOut: text => void offSaid.push(text), writeErr: text => void offSaid.push(text) })
  check("mercury auth list shows a sign-in only once it is signed in, and an unknown name is answered with every row's name", own.every(signIn => !listedIds.includes(`compat/${signIn.id}`)) && own.every(signIn => unknownAuthFamilyMessage('nowhere').includes(`compat/${signIn.id}`)), listedIds.filter(id => id.startsWith('compat/')).join(', '))
  check("mercury auth login runs a sign-in by its row's name, and one that is off answers its off words and exits 1", !offLogin.ok && offLogin.code === 1 && OFF.every(each => offSaid.join('').includes(each)) && normalizeTerminalAuthFamily('sign-in/zai-coding-plan') === 'zai' && normalizeTerminalAuthFamily('compat/kilo') === 'compat/kilo', `${offLogin.receipt} — providerAuthLogin in src/commands/verbs/providerAuth.ts hands an offered sign-in to signInAuthLogin`)

  for (const [columns, rows] of [[80, 24], [120, 40]] as const) {
    console.log(`\n2 · the boot face at ${columns}x${rows}`)
    let closed = 0
    standIns.serve(copilotStandIn)
    const boot = await mountOffscreen(shell(React.createElement(BootLoginsScreen as never, { onClose: () => { closed++ }, fullScene: { columns, rows } })), columns, rows)
    try {
      await waitFor(() => boot.screen().includes('tab to search'), 3000)
      await type(boot, '/copilot')
      check('/ then copilot leaves its row, under its heading, not signed in', await lists(boot, 'sign-ins and accounts', '❯ GitHub Copilot — device-code sign-in', 'not signed in'), boot.screen())
      await press(boot, KEY.enter)
      check('↵ opens its card: the note, the first question with its hint, and what the keys do', await shows(boot, COPILOT_NOTE, 'GitHub Enterprise Cloud host, or blank for github.com: ▌', 'acme.ghe.com', '↵ next · esc stop'), `${boot.screen()}\n${CARD}`)
      await press(boot, KEY.enter)
      const code = (): string => [...standIns.secrets].findLast(secret => secret.includes('-user-')) ?? 'no code was minted'
      const page = `${standIns.origin}/github.com/login/device`
      check('an empty answer to a question that may be left blank goes on to the sign-in page: its code, its address, and c to copy it', await shows(boot, 'On the sign-in page, enter this code:', 'If nothing opened, visit:', 'c copy url · esc stop') && flat(boot).includes(code()) && flat(boot).includes(page) && opened.at(-1) === page, `${boot.screen()}\nopened ${opened.at(-1)}`)
      await press(boot, 'c')
      check('c copies the address and says so', await shows(boot, 'copied to clipboard') && existsSync(clipboard) && readFileSync(clipboard, 'utf8') === page, `${existsSync(clipboard) ? readFileSync(clipboard, 'utf8') : 'no clipboard file'} · ${boot.screen()}`)
      await approve()
      check('once the page approves it, the receipt says what the module did and who signed in', await shows(boot, 'Turning on, in your GitHub account, the Copilot models that ask for consent…', 'GitHub Copilot is signed in as walker-octocat.', '↵ done') && existsSync(storeFile('github-copilot')), `${boot.screen()}\n${CARD}`)
      await press(boot, KEY.enter)
      check('↵ returns to the list, where the row now stands under signed in', await lists(boot, '❯ GitHub Copilot — device-code sign-in', 'signed in as walker-octocat', '/ copilot') && loginsMenuModelOf(collectLoginsScreenFacts(), { selIdx: 0, environment, search: { filter: 'copilot', filterFocus: true } }).entries[0]?.groupTitle === 'signed in', boot.screen())
      await press(boot, KEY.esc)

      standIns.serve(azureStandIn)
      await type(boot, 'azure')
      await press(boot, KEY.enter)
      check('a sign-in that asks three things asks the first with its hint under the typed line', await shows(boot, 'Azure OpenAI — needs a deployed model; each deployment name stands as a model id', 'Azure OpenAI endpoint: ▌', 'https://<resource>.openai.azure.com, from the resource in the Azure portal'), boot.screen())
      await press(boot, AZURE.endpoint)
      check('what is typed is shown as typed', flat(boot).includes(`${AZURE.endpoint}▌`), boot.screen())
      await press(boot, KEY.enter)
      await shows(boot, 'API key of that resource:')
      await press(boot, AZURE.key)
      check('a secret is shown as dots and never as typed', await shows(boot, 'API key of that resource: ••••••••••••••••••••••••▌') && !flat(boot).includes(AZURE.key), boot.screen())
      await press(boot, KEY.enter)
      await shows(boot, 'Deployment names, separated by commas:')
      await press(boot, AZURE.deployments)
      await press(boot, KEY.enter)
      check('the third answer signs in, and the login is stored', await shows(boot, 'Azure OpenAI is signed in.', '↵ done') && existsSync(storeFile('azure')), boot.screen())
      await press(boot, KEY.enter)
      await press(boot, KEY.esc)

      await type(boot, 'vertex')
      await press(boot, KEY.enter)
      check('a question with choices lists them with the first marked', await shows(boot, 'Sign in with', "❯ gcloud's Application Default Credentials", 'a Vertex AI API key', '↑↓ move · ↵ pick · esc stop'), boot.screen())
      await press(boot, KEY.down)
      check('↓ moves the mark', await shows(boot, '❯ a Vertex AI API key') && !card(boot).includes(squash("❯ gcloud's")), `${boot.screen()}\na ↓ may arrive as a wheel step while the mouse is handed back: signInCardFlowKeys in src/screen/boot-face/logins/flowKeys.ts takes both`)
      await press(boot, KEY.esc)
      check('esc stops the sign-in and returns to the list with nothing stored', await lists(boot, '/ vertex', '❯ Google Vertex AI') && !flat(boot).includes(squash('Sign in with')) && !existsSync(storeFile('google-vertex')) && closed === 0, `closed ${closed} · ${boot.screen()}`)
      await press(boot, KEY.esc)

      standIns.serve(mantleStandIn)
      await type(boot, 'mantle')
      await press(boot, KEY.enter)
      await shows(boot, 'Sign in with', '❯ an Amazon Bedrock API key')
      await press(boot, KEY.enter)
      check('a page opened for a question is an address to visit beside it, with no wait on the browser', await shows(boot, 'In the Amazon Bedrock console, API keys makes a key.', 'If nothing opened, visit:', 'AWS Region: ▌', '↵ next · esc stop') && flat(boot).includes(KEY_PAGE) && !flat(boot).includes(squash('Finish signing in in the browser')) && !flat(boot).includes(squash('c copy url')), boot.screen())
      await type(boot, 'ca-central-1')
      check('there c is a letter of the answer, and nothing is copied', await shows(boot, 'AWS Region: ca-central-1▌') && readFileSync(clipboard, 'utf8') === page, `${readFileSync(clipboard, 'utf8')} · ${boot.screen()}\nsignInCardFlowKeys in src/screen/boot-face/logins/flowKeys.ts copies only while the page waits on the browser`)
      await press(boot, KEY.esc)
      await press(boot, KEY.esc)

      await type(boot, 'glm')
      await press(boot, KEY.enter)
      check("Z.AI's pick offers the sign-in that keeps its key there", await lists(boot, 'Z.AI GLM Coding Plan — browser sign-in'), boot.screen())
      await press(boot, KEY.down)
      await press(boot, KEY.down)
      await press(boot, KEY.enter)
      check('picked while it is off, it says so whole: what is not known, what works today, and the setting that turns it on', await shows(boot, ...OFF), `${boot.screen()}\nstartSignInCardOf in src/screen/boot-face/logins/runs.ts hands the receipt on as whole, so it is never cut`)
      await press(boot, KEY.enter)
      await press(boot, KEY.esc)
    } finally {
      boot.unmount()
      forgetSignIn('azure')
      forgetSignIn('github-copilot')
    }

    console.log(`\n3 · the /logins popup in a chat at ${columns}x${rows}`)
    const chat = await mountChat(columns, rows)
    const answered: unknown[] = []
    standIns.serve(azureStandIn)
    await call((...result: unknown[]) => void answered.push(result), context, '')
    try {
      await waitFor(() => chat.screen().includes('OpenAI — ChatGPT'), 3000)
      await type(chat, '/azure')
      check('/ then azure leaves its row', await lists(chat, 'Azure OpenAI — endpoint, API key and deployment names') && !flat(chat).includes(squash('OpenAI — ChatGPT')), chat.screen())
      await press(chat, KEY.enter)
      check('↵ opens its card with the first question', await lists(chat, 'Azure OpenAI — needs a deployed model; each deployment name stands as a model id', 'Azure OpenAI endpoint'), `${chat.screen()}\n${CARD}`)
      await press(chat, AZURE.endpoint)
      await press(chat, KEY.enter)
      await lists(chat, 'API key of that resource')
      await press(chat, AZURE.key)
      check('a secret is masked as it is typed, all but its last six characters, as every key card of the popup shows one', await lists(chat, `${'*'.repeat(AZURE.key.length - 6)}${AZURE.key.slice(-6)}`) && !flat(chat).includes(AZURE.key), chat.screen())
      await press(chat, KEY.enter)
      await lists(chat, 'Deployment names, separated by commas')
      await press(chat, AZURE.deployments)
      await press(chat, KEY.enter)
      check('the third answer signs in, and the popup shows the receipt', await lists(chat, 'Azure OpenAI is signed in.') && existsSync(storeFile('azure')), `${JSON.stringify(answered)} · ${chat.screen()}`)
      await press(chat, KEY.enter)
      check('↵ on the receipt closes the popup', await waitFor(() => !popupStore.isSettingsPopupOpen(), 3000), chat.screen())
      await call(() => {}, context, '')
      await waitFor(() => chat.screen().includes('OpenAI — ChatGPT'), 3000)
      await type(chat, '/vertex')
      await press(chat, KEY.enter)
      check('a question with choices is a list to pick from', await lists(chat, 'Sign in with', "gcloud's Application Default Credentials", 'a Vertex AI API key'), chat.screen())
      await press(chat, KEY.esc)
      check('esc stops the sign-in and returns to the list, the popup still open and nothing stored', await lists(chat, 'Google Vertex AI — gcloud') && !flat(chat).includes(squash('Sign in with')) && popupStore.isSettingsPopupOpen() && !existsSync(storeFile('google-vertex')), chat.screen())
      await press(chat, KEY.esc)
      standIns.serve(mantleStandIn)
      await type(chat, 'mantle')
      await press(chat, KEY.enter)
      await lists(chat, 'Sign in with', 'an Amazon Bedrock API key')
      await press(chat, KEY.enter)
      await lists(chat, 'AWS Region')
      await type(chat, 'ca-central-1')
      check('beside a page opened for a question, c is a letter of the answer', await lists(chat, 'If nothing opened, visit:', 'ca-central-1') && flat(chat).includes(KEY_PAGE) && !flat(chat).includes(squash('Copied to clipboard')), `${chat.screen()}\nSignInCardConnect in src/models/sign-in/flow-cards/SignInCardConnect.tsx copies only while the page waits on the browser`)
      await press(chat, KEY.esc)
      await press(chat, KEY.esc)
      standIns.serve(snowflakeStandIn)
      await type(chat, 'snowflake')
      await press(chat, KEY.enter)
      await lists(chat, 'Snowflake account identifier or account URL')
      await press(chat, snowflakeStandIn.typed!.account!)
      await press(chat, KEY.enter)
      await lists(chat, PASTE)
      const grant = opened.at(-1) ?? 'no page was opened'
      const tail = 'code_challenge_method=S256'
      if (columns < 100) check('in a small window a browser sign-in keeps its note, the start of its address on one line, the paste question and the copy key in view', await lists(chat, SNOWFLAKE_NOTE, 'Finish signing in in the browser.', grant.slice(0, 48), PASTE, 'c copy url · esc stop') && grant.endsWith(tail) && !flat(chat).includes(tail) && !flat(chat).includes(squash('If nothing opened, visit:')), `${chat.screen()}\nSignInCardConnect in src/models/sign-in/flow-cards/SignInCardConnect.tsx counts the rows its lines fill against the room SignInFlow hands it, and past that room draws the brief lines of signInCardLines (src/models/sign-in/slot/card.ts) with the address cut to one line`)
      else check('a browser sign-in shows its note, its whole address and the paste question', await lists(chat, SNOWFLAKE_NOTE, 'Finish signing in in the browser.', 'If nothing opened, visit:', PASTE, 'c copy url · esc stop') && flat(chat).includes(squash(grant)), chat.screen())
      await press(chat, 'c')
      check('c copies the whole address', await lists(chat, 'Copied to clipboard') && readFileSync(clipboard, 'utf8') === grant, `${existsSync(clipboard) ? readFileSync(clipboard, 'utf8') : 'no clipboard file'} · ${chat.screen()}`)
      await approve()
      check('once the page approves it, the popup shows the receipt and the login is stored', await lists(chat, 'Snowflake Cortex is signed in.') && existsSync(storeFile('snowflake')), chat.screen())
    } finally {
      popupStore.closeSettingsPopup()
      chat.unmount()
      forgetSignIn('azure')
      forgetSignIn('snowflake')
    }

    console.log(`\n4 · the first thing each sign-in's card shows in the /logins popup at ${columns}x${rows}`)
    const walked = await mountChat(columns, rows)
    const cut: string[] = []
    try {
      for (const signIn of own) {
        const { standIn } = (await import(`../provauth/fixtures/sign-ins/${signIn.id}.ts`)) as { standIn: import('../provauth/lib/signInStandIn.ts').StandIn }
        standIns.serve(standIn)
        Object.assign(process.env, standIn.env ?? {})
        await call(() => {}, context, `compat/${signIn.id}`)
        await lists(walked, `❯ ${signIn.label} — ${signIn.how}`)
        await press(walked, KEY.enter)
        await waitFor(() => flat(walked).includes(squash('esc stop')) && !flat(walked).includes(squash('Signing in…')), 4000)
        await painted(200)
        const screen = walked.screen()
        if (!squash(screen).includes(squash(`${signIn.label} — ${signIn.how}`)) || !squash(screen).includes(squash('esc stop')) || screen.split('\n').some(row => /[↑↓]\s*│\s*$/.test(row))) cut.push(`${signIn.id}\n${screen}`)
        popupStore.closeSettingsPopup()
        await waitFor(() => !flat(walked).includes(squash('esc stop')), 3000)
        for (const name of Object.keys(standIn.env ?? {})) delete process.env[name]
      }
      check(`each of the ${own.length} opens whole: its title, what it asks or shows and what the keys do, with nothing past the popup's edge`, cut.length === 0, `${cut.join('\n')}\nSignInCardConnect in src/models/sign-in/flow-cards/SignInCardConnect.tsx counts the rows a card fills against the room SignInFlow hands it, and drops the blank rows between its lines when they do not fit; a card still past the edge says too much in its module's note, say or label`)
    } finally {
      popupStore.closeSettingsPopup()
      walked.unmount()
    }

    console.log(`\n5 · GitLab Duo Agent asks before it changes a group's settings, on both faces at ${columns}x${rows}`)
    standIns.serve(agentStandIn)
    const pages = opened.length
    const asked = await mountOffscreen(shell(React.createElement(BootLoginsScreen as never, { onClose: () => {}, family: 'compat/gitlab-duo-agent', fullScene: { columns, rows } })), columns, rows)
    try {
      await lists(asked, AGENT_ROW)
      await press(asked, KEY.enter)
      check('the boot face asks first and whole, with no page opened: the three settings, the whole group, the Testing Agreement, its Owner, a yes and a no', await shows(asked, ...ASKS, '↑↓ move · ↵ pick · esc stop') && opened.length === pages && !flat(asked).includes(squash('turns on GitLab Duo Agent Platform settings')), `${opened.length - pages} pages opened · ${asked.screen()}\nthe groupSettings question of start in src/models/sign-in/slot/gitlab-duo-agent/signIn.ts comes before flows.browser`)
      await press(asked, KEY.down)
      await press(asked, KEY.enter)
      await shows(asked, AGENT_PASTE)
      await press(asked, await landing())
      await press(asked, KEY.enter)
      check('a no signs in all the same, says nothing in the group will be changed, and is kept with the login', await shows(asked, 'Nothing in your GitLab group will be changed.', 'GitLab Duo Agent is signed in') && keptAnswer() === 'no', `kept ${String(keptAnswer())} · ${asked.screen()}`)
    } finally {
      asked.unmount()
      forgetSignIn('gitlab-duo-agent')
    }
    const picked = await mountChat(columns, rows)
    try {
      await call(() => {}, context, 'compat/gitlab-duo-agent')
      await lists(picked, AGENT_ROW)
      await press(picked, KEY.enter)
      check('the popup asks the same, whole', await lists(picked, ...ASKS, '↑↓ move · ↵ pick · esc stop') && !picked.screen().split('\n').some(row => /[↑↓]\s*│\s*$/.test(row)), picked.screen())
      await press(picked, KEY.enter)
      await lists(picked, AGENT_PASTE)
      await press(picked, await landing())
      await press(picked, KEY.enter)
      check('a yes signs in, says what the first turn asks of GitLab, and is kept with the login', await lists(picked, 'The first turn asks GitLab to turn the three settings on.', 'GitLab Duo Agent is signed in') && keptAnswer() === 'yes', `kept ${String(keptAnswer())} · ${picked.screen()}`)
    } finally {
      popupStore.closeSettingsPopup()
      picked.unmount()
      forgetSignIn('gitlab-duo-agent')
    }
  }
  check('nothing left loopback', stray.length === 0, stray.join(', '))
} finally {
  globalThis.fetch = fetchBefore
  standIns.close()
  await releaseScratchHome(home)
}

console.log(failures === 0 ? '\n✅ LOGINS SIGN-IN CARD GREEN' : `\n❌ LOGINS SIGN-IN CARD RED — ${failures} failing`)
process.exit(failures === 0 ? 0 : 1)
