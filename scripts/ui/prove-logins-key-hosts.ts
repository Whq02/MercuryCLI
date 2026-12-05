#!/usr/bin/env bun
import React from 'react'
import { mock } from 'bun:test'
import { KEY, mountOffscreen, painted, pinScratchHome, pinSourceRef, releaseScratchHome, waitFor } from '../lib/settingsPopupHarness.ts'

pinSourceRef()
const home = pinScratchHome('mercury-logins-key-hosts')
for (const name of Object.keys(process.env)) if (/^MERCURY_COMPAT_|_API_KEY$|_TOKEN$/.test(name)) delete process.env[name]
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { enableConfigs } = await import('../../src/platform/settings/config.js')
enableConfigs()
const notifications = await import('../../src/screen/notifications/notifications.js')
mock.module('../../src/screen/notifications/notifications.js', () => ({ ...notifications, useNotifications: () => ({ addNotification() {}, removeNotification() {} }) }))
const doorAsked: string[] = []
let doorOpens = true
const browser = await import('../../src/platform/host-os/browser.js')
mock.module('../../src/platform/host-os/browser.js', () => ({ ...browser, openBrowser: async (url: string) => { doorAsked.push(url); return doorOpens } }))

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

const listed = new Map<string, string[]>([['/listing/v1/models', ['lab-model-a', 'lab-model-b']], ['/empty/v1/models', []], ['/locked/v1/models', ['locked-model']]])
const seenKeys: string[] = []
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req: Request) {
    const path = new URL(req.url).pathname
    const authorization = req.headers.get('authorization') ?? ''
    if (path.endsWith('/models')) seenKeys.push(authorization)
    if (path.startsWith('/locked/') && authorization !== 'Bearer lab-secret') return Response.json({ error: 'no key' }, { status: 401 })
    const models = listed.get(path)
    return models === undefined ? new Response('not here', { status: 404 }) : Response.json({ object: 'list', data: models.map(id => ({ id, object: 'model' })) })
  },
})
const base = `http://127.0.0.1:${server.port}`
listed.set('/gw/models', ['gateway-model'])
const strayAddresses: string[] = []
const fetchBefore = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const address = typeof input === 'string' || input instanceof URL ? String(input) : input.url
  if (new URL(address).hostname === '127.0.0.1') return fetchBefore(input, init)
  strayAddresses.push(address)
  return Response.json({ object: 'list', data: [{ id: 'host-listed-model', object: 'model' }] })
}) as typeof fetch

const words = await import('../../src/models/sign-in/flow-cards/compatCardWords.js')
const { configuredCompatEndpoints } = await import('../../src/models/roads/openaicompat/compatAccounts.js')
const { compatEndpointModelIds } = await import('../../src/models/roads/openaicompat/compatCatalogue.js')
const { readStoredCompatApiKey } = await import('../../src/models/sign-in/account-ledger/providerSecrets.js')
const { getSettingsForSource } = await import('../../src/platform/settings/settings.js')
const { loginFamilyRows, firstRunLoginFamilyRows, ADD_ENDPOINT_ROW_VALUE, ADD_ENDPOINT_TITLE } = await import('../../src/models/sign-in/flow-cards/loginFamilyRows.js')
const { keyHostById } = await import('../../src/models/hosts/keyHost.js')

type Move = import('../../src/models/sign-in/flow-cards/compatCardWords.js').AddEndpointMove
async function drive(answers: string[]): Promise<{ moves: Move[]; done?: { ok: boolean; receipt: string } }> {
  const moves: Move[] = []
  let move: Move = { state: words.ADD_ENDPOINT_START, draft: '' }
  for (const answer of answers) {
    move = words.addEndpointSubmit(move.state, answer)
    moves.push(move)
    while (move.next !== undefined) {
      move = await words.addEndpointRun(move.state, move.next)
      moves.push(move)
    }
    if (move.done !== undefined) return { moves, done: move.done }
  }
  return { moves }
}
const settingsBlock = (name: string): { baseUrl?: string; models?: string[] } | undefined =>
  (getSettingsForSource('userSettings')?.compatProvider as Record<string, { baseUrl?: string; models?: string[] }> | undefined)?.[name]

try {
  process.env.MERCURY_COMPAT_BASE_URL = `${base}/listing/v1`
  const limited = words.hostCardLines(words.hostCardStart(keyHostById('sambanova')!).state)
  const beside = await words.addEndpointRun({ ...words.ADD_ENDPOINT_START, step: 'reading', baseUrl: `${base}/listing/v1`, name: 'beside', key: '' }, 'read')
  delete process.env.MERCURY_COMPAT_BASE_URL

  console.log('\n1 · "Add an OpenAI-compatible endpoint" is a /logins row and its card writes the endpoint')
  check('beside an unnamed endpoint the card stops before it writes and says what changes', beside.state.step === 'confirm' && words.addEndpointInfoLines(beside.state, '').includes('Your unnamed endpoint becomes "default": its models are then compat/default/<model>.'), JSON.stringify(beside.state))
  const rows = loginFamilyRows({ engineLegs: true })
  check('the menu holds one "Add an OpenAI-compatible endpoint" row', rows.filter(row => row.value === ADD_ENDPOINT_ROW_VALUE && row.label === ADD_ENDPOINT_TITLE).length === 1)

  const named = words.addEndpointSubmit(words.ADD_ENDPOINT_START, `${base}/listing/v1`)
  check('the address step goes on to the name, offering one from the host name', named.state.step === 'name' && named.draft === '127-0-0-1', `step ${named.state.step}, offered '${named.draft}'`)
  const hostName = words.addEndpointSubmit(named.state, 'sambanova')
  check("a built-in host's id is refused with what to type instead", hostName.state.step === 'name' && hostName.state.note === "sambanova is Mercury's own SambaNova; its key goes in /logins compat/sambanova. Type another name, such as sambanova-2.", hostName.state.note ?? 'no refusal')
  const badName = words.addEndpointSubmit(named.state, 'Lab Server')
  check('a name outside [a-z0-9-]{1,32} is refused', badName.state.note === 'A name is 1 to 32 lowercase letters, digits or hyphens.', badName.state.note ?? 'no refusal')

  const added = await drive([`${base}/listing/v1`, 'lab', 'lab-secret'])
  check('the key was sent to the server as a bearer when the list was read', seenKeys.includes('Bearer lab-secret'), seenKeys.join(', '))
  check('the card ends with a receipt naming the endpoint and its models', added.done?.ok === true && added.done.receipt.startsWith(`lab added at ${base}/listing/v1 · 2 models · /model shows them under lab · key stored`), added.done?.receipt ?? 'no receipt')
  check("compatProvider.lab is in the user's settings at the address typed", settingsBlock('lab')?.baseUrl === `${base}/listing/v1`, JSON.stringify(settingsBlock('lab')))
  check('the key is stored for compat/lab', readStoredCompatApiKey('lab') === 'lab-secret')
  const lab = configuredCompatEndpoints().find(endpoint => endpoint.name === 'lab')
  check('the endpoint stands in configuredCompatEndpoints() with the models the server listed', lab !== undefined && JSON.stringify(compatEndpointModelIds(lab)) === JSON.stringify(['lab-model-a', 'lab-model-b']), lab === undefined ? 'absent' : compatEndpointModelIds(lab).join(', '))
  const again = words.addEndpointSubmit(named.state, 'lab')
  check('a name already taken is refused', again.state.note === 'lab is already an endpoint; type another name.', again.state.note ?? 'no refusal')

  const locked = await drive([`${base}/locked/v1`, 'locked', ''])
  const askedForKey = locked.moves.at(-1)?.state
  check('a server that wants a key brings the card back to the key with the status', askedForKey?.step === 'key' && askedForKey.found === 'The server asks for a key (HTTP 401). Paste one, or esc back.', JSON.stringify(askedForKey))

  const empty = await drive([`${base}/empty/v1`, 'empty-lab', '', 'only-model'])
  const modelStep = empty.moves.find(move => move.state.step === 'model')
  check('a server that lists no models asks for a model id', modelStep?.state.found === `127.0.0.1:${server.port} listed 0 models.`, JSON.stringify(modelStep?.state))
  check('the model typed is written as the endpoint\'s models, with no key stored', empty.done?.ok === true && JSON.stringify(settingsBlock('empty-lab')?.models) === JSON.stringify(['only-model']) && readStoredCompatApiKey('empty-lab') === undefined, JSON.stringify(settingsBlock('empty-lab')))

  console.log("\n2 · a host's key card: its page, its note, the address it is at, the key and what wins over it")
  type HostMove = import('../../src/models/sign-in/flow-cards/compatCardWords.js').HostCardMove
  async function driveHost(id: string, steps: Array<{ choose: string } | { type: string }>): Promise<HostMove> {
    let move: HostMove = words.hostCardStart(keyHostById(id)!)
    for (const step of steps) {
      move = 'choose' in step ? words.hostCardChoose(move.state, step.choose) : words.hostCardSubmit(move.state, step.type)
      while (move.next !== undefined) move = await words.hostCardRun(move.state)
      if (move.done !== undefined) return move
    }
    return move
  }
  const modular = keyHostById('modular')!
  const modularLines = words.hostCardLines(words.hostCardStart(modular).state)
  check("the card opens on the host's key page and the words of what wins over a stored key", modularLines.includes('Make a key at https://console.modular.com/api_keys, then paste it here.') && modularLines.includes('The key is stored for compat/modular (auth-scoped, mode 600); MERCURY_COMPAT_MODULAR_API_KEY or MODULAR_API_KEY, when set, wins over it.'), modularLines.join(' | '))
  const sambanovaLines = words.hostCardLines(words.hostCardStart(keyHostById('sambanova')!).state)
  check("a host's note is shown as <label> — <note>", sambanovaLines.includes('SambaNova — runs nothing until credits are bought'), sambanovaLines.join(' | '))
  const stored = await driveHost('modular', [{ type: 'proof-key-without-prefix' }])
  check('a key that does not start with the keyPrefix is stored', readStoredCompatApiKey('modular') === 'proof-key-without-prefix')
  check('and the card says so in one line', stored.done?.receipt.split('\n').includes('This key does not start with sk-mod-, as Modular keys do; it was stored anyway.') === true, stored.done?.receipt ?? 'no receipt')
  check('the receipt says what was stored and what wins over it, in the card\'s own words', stored.done?.receipt.split('\n')[0] === 'Modular API key stored for compat/modular (auth-scoped, mode 600); MERCURY_COMPAT_MODULAR_API_KEY or MODULAR_API_KEY, when set, wins over it.', stored.done?.receipt ?? 'no receipt')
  check('the receipt says what the model list gave', stored.done?.receipt.split('\n')[1] === 'Mercury lists 6 models for Modular · /model shows them under Modular', stored.done?.receipt ?? 'no receipt')
  const prefixed = await driveHost('modular', [{ type: 'sk-mod-org-proof' }])
  check('a key with the keyPrefix gets no prefix line', prefixed.done !== undefined && !prefixed.done.receipt.includes('does not start with'), prefixed.done?.receipt ?? 'no receipt')

  const novita = keyHostById('novita')!
  const novitaOther = novita.otherAddresses![0]!
  check("a host with other addresses opens on the address, the default first", words.hostCardStart(novita).state.step === 'address' && words.hostAddressRows(novita)[0]?.value === novita.baseUrl)
  const moved = await driveHost('novita', [{ choose: novitaOther }, { type: 'novita-proof-key' }])
  check('picking another address writes compatProvider.novita with that baseUrl alone', moved.done?.ok === true && JSON.stringify(settingsBlock('novita')) === JSON.stringify({ baseUrl: novitaOther }), JSON.stringify(settingsBlock('novita')))
  const novitaEndpoint = configuredCompatEndpoints().find(endpoint => endpoint.name === 'novita')
  check('and the host stands at that address', novitaEndpoint?.builtIn === true && novitaEndpoint.baseUrl === novitaOther, JSON.stringify(novitaEndpoint))
  const back = await driveHost('novita', [{ choose: novita.baseUrl }, { type: 'novita-proof-key' }])
  check("picking Mercury's default again removes that block", back.done?.ok === true && settingsBlock('novita') === undefined, JSON.stringify(settingsBlock('novita')))

  const gateway = await driveHost('litellm', [{ type: `${base}/gw` }, { type: '' }])
  check('a gateway you run asks its address and takes no key: compatProvider.litellm is written', gateway.done?.ok === true && JSON.stringify(settingsBlock('litellm')) === JSON.stringify({ baseUrl: `${base}/gw` }), JSON.stringify(settingsBlock('litellm')))
  check('and it stands with no key, its models listed', gateway.done?.receipt === `127.0.0.1:${server.port} listed 1 model · /model shows them under litellm`, gateway.done?.receipt ?? 'no receipt')
  const { writeEndpoint } = await import('../../src/models/llm-host/index.js')
  const ownGateway = { baseUrl: `${base}/gw`, models: ['team-model'], headers: { 'x-team': 'a' } }
  writeEndpoint('litellm', ownGateway, configuredCompatEndpoints().find(endpoint => endpoint.name === 'litellm'))
  await driveHost('litellm', [{ type: `${base}/gw` }, { type: 'gateway-proof-key' }])
  check("a gateway block the user wrote is left as it stands when its address is kept and a key is typed", JSON.stringify(settingsBlock('litellm')) === JSON.stringify(ownGateway), JSON.stringify(settingsBlock('litellm')))
  await driveHost('litellm', [{ type: `${base}/gw` }, { type: '' }])
  check('and when its address is kept with no key', JSON.stringify(settingsBlock('litellm')) === JSON.stringify(ownGateway), JSON.stringify(settingsBlock('litellm')))
  await driveHost('litellm', [{ type: `${base}/gw2` }, { type: '' }])
  check('a new address changes its baseUrl alone, its models and headers kept', JSON.stringify(settingsBlock('litellm')) === JSON.stringify({ ...ownGateway, baseUrl: `${base}/gw2` }), JSON.stringify(settingsBlock('litellm')))
  await driveHost('litellm', [{ type: '' }, { type: 'gateway-proof-key' }])
  check("the documented address and a key keep the user's fields: only baseUrl changes", JSON.stringify(settingsBlock('litellm')) === JSON.stringify({ ...ownGateway, baseUrl: keyHostById('litellm')!.baseUrl }), JSON.stringify(settingsBlock('litellm')))

  check('beside an unnamed endpoint the card says the host is not offered and what lifts it', limited.includes('Beside your unnamed custom endpoint, SambaNova is not offered. Name that endpoint in settings (compatProvider.<name>) to offer it.'), limited.join(' | '))
  check('nothing left loopback but the host lists asked for', strayAddresses.every(address => address.startsWith('https://api.novita.ai/') || address.startsWith(keyHostById('litellm')!.baseUrl)), strayAddresses.join(', '))

  const { writeHostRecord, removeHostRecord } = await import('../../src/models/hosting/store.js')
  const plainRemove = 'Remove lab: its settings block and its stored key. Environment keys and the server are untouched.'
  const labBlock = settingsBlock('lab')
  check('the remove line of an endpoint of your own says what goes and what stays', words.endpointRemoveLine('lab') === plainRemove, words.endpointRemoveLine('lab'))
  writeEndpoint('lab', { ...labBlock, hostPodId: 'pod-lab' }, configuredCompatEndpoints().find(endpoint => endpoint.name === 'lab'))
  writeHostRecord({ id: 'pod-lab', name: 'lab', recipe: 'gpt-oss-120b-h100', price: 1, startedAt: new Date().toISOString(), status: 'RUNNING', provider: 'lab' })
  check('for a server /llmhost started it adds that the server is not ended and where to end it', words.endpointRemoveLine('lab') === `${plainRemove} Its server was started in /llmhost and is not ended by this: end it there.`, words.endpointRemoveLine('lab'))
  removeHostRecord('pod-lab')
  check('and once that server is ended the line is the plain one again', words.endpointRemoveLine('lab') === plainRemove, words.endpointRemoveLine('lab'))
  writeEndpoint('lab', labBlock, configuredCompatEndpoints().find(endpoint => endpoint.name === 'lab'))

  console.log("\n3 · in /model a built-in host's group is headed by its label")
  const { namedCompatModelOptions } = await import('../../src/models/roads/openaicompat/compatCatalogue.js')
  const { headingWords } = await import('../../src/models/facts/modelPickerGroups.js')
  const options = namedCompatModelOptions()
  const modularRows = options.filter(option => option.value.startsWith('compat/modular/'))
  check("the host's rows carry its label as their group", modularRows.length === 6 && modularRows.every(option => option.group === 'Modular'), JSON.stringify([...new Set(modularRows.map(option => option.group))]))
  check('the heading reads MODULAR, then the picker\'s own count', headingWords(undefined, 'Modular', { live: modularRows.length }) === 'MODULAR · 6 live', headingWords(undefined, 'Modular', { live: modularRows.length }))
  const labRows = options.filter(option => option.value.startsWith('compat/lab/'))
  check("a user's own endpoint keeps its 1.1.3 heading", labRows.length > 0 && labRows.every(option => option.group === 'Custom endpoint · lab (lab)'), JSON.stringify([...new Set(labRows.map(option => option.group))]))

  console.log("\n4 · every built-in host has one /logins row, and typing finds it among them in /model's search")
  const { keyHosts } = await import('../../src/models/hosts/keyHost.js')
  const { hostRowLabel, loginRowMatches } = await import('../../src/models/sign-in/flow-cards/loginFamilyRows.js')
  const menu = loginFamilyRows({ engineLegs: true })
  const wrongRows = keyHosts().filter(host => {
    const own = menu.filter(row => row.value === `compat/${host.id}`)
    return own.length !== 1 || own[0]!.label !== hostRowLabel(host)
  })
  check(`each of the ${keyHosts().length} hosts has exactly one row, compat/<id>, with its label`, wrongRows.length === 0, wrongRows.map(host => host.id).join(', '))
  check("a user's own endpoint keeps its 1.1.3 row", menu.filter(row => row.value === 'compat/lab').map(row => row.label).join() === 'lab (lab) — endpoint API key', menu.filter(row => row.value === 'compat/lab').map(row => row.label).join())
  const found = menu.filter(row => loginRowMatches(row, 'sili')).map(row => row.label)
  check('a search for "sili" leaves the two SiliconFlow rows', JSON.stringify(found) === JSON.stringify(['SiliconFlow — API key', 'SiliconFlow (China) — API key']), found.join(' | '))
  const { loginsMenuModelOf, collectLoginsScreenFacts } = await import('../../src/screen/boot-face/BootLoginsScreen.js')
  const environment = { model: 'Opus 5', critter: 'Octopus', critterHue: '#B07BE0', dirBase: 'orchard-src', dirTail: '' }
  const face = loginsMenuModelOf(collectLoginsScreenFacts(), { selIdx: 0, environment, search: { filter: 'sili', filterFocus: true } })
  check("the boot face shows the same two rows under their heading, the count in its title and the search in /model's line", JSON.stringify(face.entries.map(entry => `${entry.groupTitle}: ${entry.label}`)) === JSON.stringify(['API-key hosts · OpenAI-compatible: SiliconFlow — API key', 'API-key hosts · OpenAI-compatible: SiliconFlow (China) — API key']) && /^logins · 2 of \d+ match$/.test(face.title ?? '') && face.search?.text === 'sili' && face.search.focused && face.legend.endsWith('esc clears the search'), `${face.title} | ${JSON.stringify(face.search)} | ${face.legend} | ${face.entries.map(entry => entry.label).join(', ')}`)
  const faceAll = loginsMenuModelOf(collectLoginsScreenFacts(), { selIdx: 0, environment })
  check('without a search the title has no count and the legend offers tab to search', faceAll.title === 'logins' && faceAll.legend.includes('tab to search') && !faceAll.legend.includes('/ find'), `${faceAll.title} | ${faceAll.legend}`)
  const { providerAuthList } = await import('../../src/commands/verbs/providerAuth.js')
  const authRows = await providerAuthList({ json: true }, { writeOut: () => {} })
  const ids = authRows.rows.map(row => row.id)
  check('mercury auth list shows a host only when it has a key', ids.includes('compat/modular') && !ids.includes('compat/sambanova') && !ids.includes('compat-add'), ids.filter(id => id.startsWith('compat')).join(', '))
  process.env.MERCURY_COMPAT_SILICONFLOW_CN_API_KEY = 'siliconflow-cn-proof-key'
  const cnRows = (await providerAuthList({ json: true }, { writeOut: () => {} })).rows.filter(row => row.signedIn).map(row => row.id)
  delete process.env.MERCURY_COMPAT_SILICONFLOW_CN_API_KEY
  check("a key for SiliconFlow (China) signs in that host alone, not SiliconFlow", cnRows.includes('compat/siliconflow-cn') && !cnRows.includes('compat/siliconflow'), cnRows.filter(id => id.startsWith('compat/silicon')).join(', '))

  const { Box, Text } = await import('../../src/screen/themedRenderer.js')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.js')
  const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.js')
  const { KeybindingSetup } = await import('../../src/screen/keys/KeybindingProviderSetup.js')
  const { PopupHost } = await import('../../src/screen/overlays/PopupHost.js')
  const { SettingsPopupSlot } = await import('../../src/screen/overlays/SettingsPopupSlot.js')
  const popupStore = await import('../../src/screen/cockpit/settingsPopup.js')
  const { call } = await import('../../src/commands/logins/login.js')
  const { BootLoginsScreen } = await import('../../src/screen/boot-face/BootLoginsScreen.js')
  const shell = (child: React.ReactNode) => React.createElement(AppStateProvider as never, {}, React.createElement(ThemeProvider as never, {}, React.createElement(KeybindingSetup, {}, child)))
  const type = async (m: { push: (data: string) => void }, data: string) => { for (const ch of data) { m.push(ch); await painted(40) } }
  const deepinfraKeyPage = keyHostById('deepinfra')!.keyPage
  const { MODEL_PICKER_FILTER_PLACEHOLDER, MODEL_PICKER_SEARCH_PLACEHOLDER } = await import('../../src/models/facts/modelPickerGroups.js')
  const asked = async (count: number) => { await waitFor(() => doorAsked.length >= count, 3000); await painted(120); return doorAsked.length === count }
  const flatRows = (screen: string): string => screen.split('\n').map(line => line.replace(/[│╭╮╰╯─]/g, ' ')).join(' ').replace(/\s+/g, ' ')
  const typedFace = async (face: { push: (data: string) => void; screen: () => string }, typed: string): Promise<string> => { await type(face, typed); await painted(120); return flatRows(face.screen()) }
  const lookFor = async (face: { screen: () => string }, wanted: (text: string) => boolean): Promise<boolean> => await waitFor(() => wanted(flatRows(face.screen())), 3000)
  for (const [columns, rows] of [[120, 40], [80, 24]] as const) {
    for (const faceName of ['chat popup', 'boot face'] as const) {
      const at = `${faceName} ${columns}x${rows}`
      const header = faceName === 'chat popup' ? 'Mercury · logins' : columns < 110 ? 'MERCURY · logins' : 'logins'
      let closed = 0
      doorAsked.length = 0
      doorOpens = true
      const host = React.createRef<import('../../src/screen/themedRenderer.js').DOMElement>()
      const face = faceName === 'chat popup'
        ? await mountOffscreen(shell(React.createElement(Box, { width: columns, height: rows, flexDirection: 'column' },
          React.createElement(Box, { ref: host, height: rows, flexDirection: 'column' }, React.createElement(Text, {}, 'Fixture chat')),
          React.createElement(PopupHost, { hostRef: host, children: (slot: never) => React.createElement(SettingsPopupSlot, { host: slot, overlay: true }) }))), columns, rows)
        : await mountOffscreen(shell(React.createElement(BootLoginsScreen as never, { onClose: () => { closed++ }, fullScene: { columns, rows } })), columns, rows)
      if (faceName === 'chat popup') await call(() => {}, { onChangeAPIKey() {}, setMessages() {}, getAppState: () => ({}), setAppState() {} } as never, '')
      try {
        await lookFor(face, text => text.includes('OpenAI — ChatGPT'))
        const rest = flatRows(face.screen())
        check(`${at}: the search line stands above the rows in /model's form and the legend reads /model's words`, rest.includes(`/ ${MODEL_PICKER_FILTER_PLACEHOLDER}`) && rest.includes('↑↓ select') && rest.includes('tab to search') && !rest.includes('/ find'), rest)
        const deep = await typedFace(face, 'deep')
        const total = Number(/(\d+) of (\d+) match/.exec(deep)?.[2] ?? '0')
        check(`${at}: deep typed with no / searches: the line reads / deep, the header counts 2 of ${total} match, and the Deep rows alone stand`, deep.includes(`${header} · 2 of ${total} match`) && deep.includes('/ deep ') && deep.includes('DeepSeek — API key') && deep.includes('DeepInfra — API key') && !deep.includes('OpenAI — ChatGPT') && total > 80, deep)
        const deepi = await typedFace(face, 'i')
        check(`${at}: deepi leaves DeepInfra alone, the cursor on it, 1 of ${total} match`, deepi.includes(`${header} · 1 of ${total} match`) && /❯ DeepInfra — API key/.test(deepi) && !deepi.includes('DeepSeek') && deepi.includes('type to search') && deepi.includes('esc clears the search'), deepi)
        face.push(KEY.esc)
        check(`${at}: esc clears the search, the whole list stands again and the cursor is still on DeepInfra`, await lookFor(face, text => !text.includes(' match') && /❯ DeepInfra — API key/.test(text) && text.includes('CoreWeave') && !text.includes('esc clears the search') && (faceName === 'chat popup' || text.includes(`/ ${MODEL_PICKER_SEARCH_PLACEHOLDER}`))) && closed === 0 && (faceName === 'boot face' || popupStore.isSettingsPopupOpen()), flatRows(face.screen()))
        face.push(KEY.tab)
        check(`${at}: tab hands the keys back to the rows, as /model's does: the legend says tab to search`, await lookFor(face, text => text.includes('tab to search') && !text.includes('type to search ·') && (faceName === 'chat popup' || text.includes(`/ ${MODEL_PICKER_FILTER_PLACEHOLDER}`))), flatRows(face.screen()))
        face.push(KEY.tab)
        check(`${at}: tab again takes the keys to the search line: type to search, tab back to the rows`, await lookFor(face, text => text.includes('type to search ·') && text.includes('tab back to the rows') && (faceName === 'chat popup' || text.includes(`/ ${MODEL_PICKER_SEARCH_PLACEHOLDER}`))), flatRows(face.screen()))
        const slashed = await typedFace(face, '/deepi')
        check(`${at}: in the search line / is typed like any letter, as in /model, and the ids are searched: /deepi finds compat/deepinfra`, slashed.includes('/ /deepi ') && slashed.includes(`1 of ${total} match`) && /❯ DeepInfra — API key/.test(slashed), slashed)
        face.push(KEY.esc)
        await lookFor(face, text => !text.includes(' match'))
        face.push(KEY.tab)
        await lookFor(face, text => text.includes('tab to search'))
        const fromRows = await typedFace(face, '/deepi')
        check(`${at}: from the rows / still opens the search and is not typed`, fromRows.includes('/ deepi ') && fromRows.includes(`1 of ${total} match`), fromRows)
        face.push(KEY.enter)
        check(`${at}: Enter on the found row opens its card and asks the door for its key page`, await lookFor(face, text => text.includes(deepinfraKeyPage) && text.includes('Key:')) && await asked(1) && doorAsked[0] === deepinfraKeyPage, `${doorAsked.join(', ')} · ${flatRows(face.screen())}`)
        const carded = await typedFace(face, 'tq')
        check(`${at}: letters typed inside the open card go to its key field, never to the search`, /Key: (tq|••▌)/.test(carded) && !carded.includes('deepitq') && carded.includes(deepinfraKeyPage), carded)
        face.push(KEY.esc)
        await lookFor(face, text => text.includes('/ deepi '))
        face.push(KEY.esc)
        await lookFor(face, text => !text.includes(' match'))
        face.push(KEY.esc)
        check(`${at}: esc on an empty search leaves, as before`, await waitFor(() => faceName === 'boot face' ? closed === 1 : !popupStore.isSettingsPopupOpen(), 3000), `closed ${closed}`)
      } finally {
        if (faceName === 'chat popup') popupStore.closeSettingsPopup()
        face.unmount()
      }
    }
  }

  const { ConsoleOAuthFlow } = await import('../../src/models/sign-in/flow-cards/SignInFlow.js')
  const { firstRunLoginsLegend } = await import('../../src/models/sign-in/flow-cards/loginsSearch.js')
  const firstRunTotal = firstRunLoginFamilyRows(loginFamilyRows({ engineLegs: true })).length + 1
  for (const [columns, rows] of [[120, 40], [80, 24]] as const) {
    const at = `first-run card ${columns}x${rows}`
    let skipped = 0
    let legend: string | null = null
    const card = await mountOffscreen(shell(React.createElement(ConsoleOAuthFlow, { onDone() {}, onOpenaiDone() {}, onSkip: () => { skipped++ }, onLegend: (next: string | null) => { legend = next } })), columns, rows)
    try {
      await lookFor(card, text => text.includes('OpenAI — ChatGPT'))
      check(`${at}: at rest it draws no search line and its footer reads /model's words beside s skip`, !flatRows(card.screen()).includes(`/ ${MODEL_PICKER_FILTER_PLACEHOLDER}`) && legend === '↑↓ select · ↵ choose · s skip · tab to search · esc back' && legend === firstRunLoginsLegend(), `${legend} · ${flatRows(card.screen())}`)
      const deep = await typedFace(card, 'deep')
      check(`${at}: a letter starts the search: Sign in · 1 of ${firstRunTotal} match, / deep, DeepSeek alone`, deep.includes(`Sign in · 1 of ${firstRunTotal} match`) && deep.includes('/ deep ') && /❯ DeepSeek — API key/.test(deep) && !deep.includes('OpenAI — ChatGPT') && legend === '↑↓ select · type to search · ↵ choose · tab back to the rows · esc clears the search', `${legend} · ${deep}`)
      card.push(KEY.esc)
      check(`${at}: esc clears it and the cursor stays on DeepSeek`, await lookFor(card, text => !text.includes(' match') && /❯ DeepSeek — API key/.test(text)) && skipped === 0, flatRows(card.screen()))
      card.push(KEY.tab)
      await lookFor(card, () => legend === firstRunLoginsLegend())
      await typedFace(card, 's')
      check(`${at}: with the keys on the rows s skips, as a row's letter acts in /model while its search line rests`, await waitFor(() => skipped === 1, 3000), `skipped ${skipped}`)
    } finally { card.unmount() }
    const typing = await mountOffscreen(shell(React.createElement(ConsoleOAuthFlow, { onDone() {}, onOpenaiDone() {}, onSkip: () => { skipped++ } })), columns, rows)
    try {
      await lookFor(typing, text => text.includes('OpenAI — ChatGPT'))
      typing.push(KEY.tab)
      await lookFor(typing, text => text.includes(`/ ${MODEL_PICKER_SEARCH_PLACEHOLDER}`))
      const sambanova = await typedFace(typing, 'sili')
      check(`${at}: with the keys in the search line s is typed, nothing is skipped`, sambanova.includes('/ sili ') && sambanova.includes(`0 of ${firstRunTotal} match`) && skipped === 1, `skipped ${skipped} · ${sambanova}`)
    } finally { typing.unmount() }
  }

  console.log("\n5 · Enter on a key host opens its key page, once a card, and the card says only what happened")
  const deepinfraPage = keyHostById('deepinfra')!.keyPage
  const novitaPage = keyHostById('novita')!.keyPage
  const flatPopup = (screen: string): string => screen.split('\n').map(line => line.replace(/[│╭╮╰╯─]/g, ' ')).join(' ').replace(/\s+/g, ' ')
  const flatPane = (screen: string): string => screen.split('\n').map(line => line.slice(line.lastIndexOf('│') + 1)).join(' ').replace(/\s+/g, ' ')
  const openedLine = `${deepinfraPage} is open in your browser: make a key there, then paste the key here.`
  const todayLine = `Make a key at ${deepinfraPage}, then paste it here.`
  const chatOn = async (focus: string) => {
    const slotHost = React.createRef<import('../../src/screen/themedRenderer.js').DOMElement>()
    const mounted = await mountOffscreen(shell(React.createElement(Box, { width: 120, height: 40, flexDirection: 'column' },
      React.createElement(Box, { ref: slotHost, height: 40, flexDirection: 'column' }, React.createElement(Text, {}, 'Fixture chat')),
      React.createElement(PopupHost, { hostRef: slotHost, children: (slot: never) => React.createElement(SettingsPopupSlot, { host: slot, overlay: true }) }))), 120, 40)
    await call(() => {}, { onChangeAPIKey() {}, setMessages() {}, getAppState: () => ({}), setAppState() {} } as never, focus)
    return mounted
  }
  for (const faceName of ['chat popup', 'boot face'] as const) {
    doorAsked.length = 0
    doorOpens = true
    const open = async (focus: string) => faceName === 'chat popup' ? await chatOn(focus) : await mountOffscreen(shell(React.createElement(BootLoginsScreen as never, { onClose: () => {}, family: focus, fullScene: { columns: 120, rows: 40 } })), 120, 40)
    const flat = faceName === 'chat popup' ? flatPopup : flatPane
    const screen = await open('compat/deepinfra')
    try {
      await waitFor(() => /[❯▸] *DeepInfra — API key/.test(screen.screen()), 3000)
      check(`${faceName}: the menu asks the door for nothing`, doorAsked.length === 0, doorAsked.join(', '))
      screen.push(KEY.enter)
      check(`${faceName}: Enter on DeepInfra asks the door once, for its key page`, await asked(1) && doorAsked[0] === deepinfraPage, doorAsked.join(', '))
      check(`${faceName}: the door opened it, so the card says the page is open and to paste the key here`, await waitFor(() => flat(screen.screen()).includes(openedLine), 3000) && !flat(screen.screen()).includes(todayLine), flat(screen.screen()))
      screen.push(KEY.esc)
      await waitFor(() => !flat(screen.screen()).includes(openedLine), 3000)
      await painted(120)
      doorOpens = false
      screen.push(KEY.enter)
      check(`${faceName}: Esc and Enter again asks the door again`, await asked(2) && doorAsked[1] === deepinfraPage, doorAsked.join(', '))
      check(`${faceName}: with the door answering false the card reads today's line and claims nothing`, await waitFor(() => flat(screen.screen()).includes(todayLine), 3000) && !flat(screen.screen()).includes('open in your browser'), flat(screen.screen()))
    } finally {
      if (faceName === 'chat popup') popupStore.closeSettingsPopup()
      screen.unmount()
    }
    doorAsked.length = 0
    doorOpens = true
    const picking = await open('compat/novita')
    try {
      await waitFor(() => /[❯▸] *Novita/.test(picking.screen()), 3000)
      picking.push(KEY.enter)
      check(`${faceName}: a host that opens on its address pick asks the door nothing there`, await waitFor(() => flat(picking.screen()).includes('which address?'), 3000) && await asked(0), `${doorAsked.join(', ')} · ${flat(picking.screen())}`)
      picking.push(KEY.enter)
      check(`${faceName}: it asks the door once, for its key page, at its key step`, await asked(1) && doorAsked[0] === novitaPage, doorAsked.join(', '))
    } finally {
      if (faceName === 'chat popup') popupStore.closeSettingsPopup()
      picking.unmount()
    }
  }

  console.log('\n6 · at 80 columns the boot face draws every card of these rows and its receipt')
  doorOpens = false
  const narrowFace = async (focus: string) => await mountOffscreen(shell(React.createElement(BootLoginsScreen as never, { onClose: () => {}, family: focus, fullScene: { columns: 80, rows: 24 } })), 80, 24)
  const narrow = await narrowFace('compat/deepinfra')
  try {
    await waitFor(() => /[❯▸] *DeepInfra — API key/.test(narrow.screen()), 3000)
    narrow.push(KEY.enter)
    check('80x24: the host card is drawn, its key line and its field', await waitFor(() => flatPopup(narrow.screen()).includes(todayLine) && flatPopup(narrow.screen()).includes('Key: ▌'), 3000), narrow.screen())
    await type(narrow, 'proof-deepinfra-key')
    check('80x24: what is typed shows as dots in the field', await waitFor(() => /Key: •+▌/.test(flatPopup(narrow.screen())), 3000) && !narrow.screen().includes('proof-deepinfra-key'), narrow.screen())
    narrow.push(KEY.enter)
    check('80x24: the receipt is drawn', await waitFor(() => flatPopup(narrow.screen()).includes('DeepInfra API key stored for compat/deepinfra'), 5000), narrow.screen())
    narrow.push(KEY.enter)
    await painted(120)
    await type(narrow, '/add an')
    narrow.push(KEY.enter)
    check('80x24: the add-endpoint card is drawn, its address line and its field', await waitFor(() => flatPopup(narrow.screen()).includes("The server's address") && flatPopup(narrow.screen()).includes('Address: ▌'), 3000), narrow.screen())
  } finally { narrow.unmount() }
  const ownEndpoint = await narrowFace('compat/lab')
  try {
    await waitFor(() => /[❯▸] *lab \(lab\)/.test(ownEndpoint.screen()), 3000)
    ownEndpoint.push(KEY.enter)
    check("80x24: a user's own endpoint card is drawn with its two choices", await waitFor(() => flatPopup(ownEndpoint.screen()).includes('Change the key') && flatPopup(ownEndpoint.screen()).includes('Remove this endpoint'), 3000), ownEndpoint.screen())
  } finally { ownEndpoint.unmount() }

  console.log('\n7 · with the mouse handed back, ↑↓ arrive as wheel steps and still move the pick of every card of these rows')
  const wheelDown = KEY.down
  const wheelUp = KEY.up
  const wheeled = await mountOffscreen(shell(React.createElement(BootLoginsScreen as never, { onClose: () => {}, family: 'compat/novita', fullScene: { columns: 120, rows: 40 } })), 120, 40)
  try {
    await waitFor(() => /[❯▸] *Novita/.test(wheeled.screen()), 3000)
    wheeled.push(KEY.enter)
    await waitFor(() => flatPane(wheeled.screen()).includes('which address?'), 3000)
    wheeled.push(wheelDown)
    check("↓ as a wheel step moves the host card's address pick", await waitFor(() => flatPane(wheeled.screen()).includes(`❯ ${novitaOther}`), 3000), flatPane(wheeled.screen()))
    wheeled.push(wheelUp)
    check('↑ as a wheel step moves it back', await waitFor(() => flatPane(wheeled.screen()).includes(`❯ ${keyHostById('novita')!.baseUrl}`), 3000), flatPane(wheeled.screen()))
    wheeled.push(KEY.esc)
  } finally { wheeled.unmount() }
  const wheeledEndpoint = await mountOffscreen(shell(React.createElement(BootLoginsScreen as never, { onClose: () => {}, family: 'compat/lab', fullScene: { columns: 120, rows: 40 } })), 120, 40)
  try {
    await waitFor(() => /[❯▸] *lab \(lab\)/.test(wheeledEndpoint.screen()), 3000)
    wheeledEndpoint.push(KEY.enter)
    await waitFor(() => flatPane(wheeledEndpoint.screen()).includes('❯ Change the key'), 3000)
    wheeledEndpoint.push(wheelDown)
    check("↓ as a wheel step moves the endpoint card's rows", await waitFor(() => flatPane(wheeledEndpoint.screen()).includes('❯ Remove this endpoint'), 3000), flatPane(wheeledEndpoint.screen()))
  } finally { wheeledEndpoint.unmount() }

  console.log('\n8 · a host receipt is read whole, however many lines it takes')
  const xiaomi = keyHostById('xiaomi-token-plan-sgp')!
  const prefixLine = `This key does not start with ${xiaomi.keyPrefix}, as ${xiaomi.label} keys do; it was stored anyway.`
  const receiptFace = await mountOffscreen(shell(React.createElement(BootLoginsScreen as never, { onClose: () => {}, family: 'compat/xiaomi-token-plan-sgp', fullScene: { columns: 120, rows: 40 } })), 120, 40)
  try {
    await waitFor(() => receiptFace.screen().includes(`❯ ${xiaomi.label}`), 3000)
    receiptFace.push(KEY.enter)
    await waitFor(() => flatPane(receiptFace.screen()).includes('Key: ▌'), 3000)
    await type(receiptFace, 'proof-xiaomi-receipt-key')
    receiptFace.push(KEY.enter)
    const readsWhole = (): boolean => [flatPane(receiptFace.screen()), flatPopup(receiptFace.screen())].some(text => text.includes(`${xiaomi.label} API key stored for compat/${xiaomi.id}`) && text.includes(prefixLine))
    check('the receipt of a host card stands whole, its last line included, with no cut', await waitFor(readsWhole, 5000), `${flatPane(receiptFace.screen())} || ${flatPopup(receiptFace.screen())}`)
  } finally { receiptFace.unmount() }

  console.log('\n9 · the boot glance counts a key host a user signed in to')
  const { loginsGlance } = await import('../../src/screen/boot-face/BootLoginsScreen.js')
  const { deriveFamilySlotGroups } = await import('../../src/models/roads/accountSlots.js')
  for (const endpoint of configuredCompatEndpoints().filter(entry => entry.named && keyHostById(entry.name) === undefined)) await words.removeEndpoint(endpoint.name)
  const glance = loginsGlance(deriveFamilySlotGroups())
  check('signed in to key hosts alone, the glance names them and never says not signed in', glance !== 'not signed in — sign in to providers' && glance.startsWith('DeepInfra and ') && glance.endsWith(' signed in'), glance)

  console.log("\n10 · the boot face's Logins list keeps its left edge and takes its mark from the door the menu and the popup use")
  const edgeFace = await mountOffscreen(shell(React.createElement(BootLoginsScreen as never, { onClose: () => {}, fullScene: { columns: 64, rows: 20 } })), 64, 20)
  try {
    const edge = (): number => edgeFace.screen().split('\n').find(line => line.includes('MERCURY · logins'))?.indexOf('MERCURY') ?? -1
    await waitFor(() => edge() >= 0 && edgeFace.screen().includes('OpenAI'), 3000)
    const edges: Array<[string, number]> = [['at rest', edge()]]
    edgeFace.push('\x1b[6~')
    await painted(200)
    edges.push(['after pgdn', edge()])
    await type(edgeFace, 'sam')
    await painted(200)
    edges.push(['while sam is found', edge()])
    edgeFace.push(KEY.esc)
    await painted(200)
    edges.push(['after esc', edge()])
    check('64x20: the left edge is one column at rest, after pgdn, while sam is found and after esc', edges.every(([, at]) => at === edges[0]![1] && at >= 0), edges.map(([when, at]) => `${when} ${at}`).join(' · '))
  } finally { edgeFace.unmount() }
  const figures = (await import('figures')).default
  const { createSplashCore } = await import('../../assets/splash/splash-core.mjs')
  const plainCore = createSplashCore({ nocolor: true, truecolor: false, accent: 'fox' })
  const pointed = loginsMenuModelOf(collectLoginsScreenFacts(), { selIdx: 0, environment })
  check("the Logins list's mark is figures.pointer, the door the Boot face's menu and the popup's rows take theirs from", pointed.pointer === figures.pointer, String(pointed.pointer))
  const consoleMark = { ...pointed, pointer: '>' }
  const marks = ([[120, 40], [80, 24], [64, 20], [40, 10]] as const).map(([cols, rows]) => [`${cols}x${rows}`, plainCore.composeBootMenu(cols, rows, consoleMark).lines.join('\n')] as const)
  check('where the console lacks ❯ the list draws the fallback mark at every tier and never ❯', marks.every(([, text]) => text.includes('> ') && !text.includes('❯')), marks.filter(([, text]) => text.includes('❯') || !text.includes('> ')).map(([at]) => at).join(', '))

  console.log("\n11 · a built-in provider's key step asks the door for its key page, and the card says only what happened")
  const { keyPageLine, KEY_PAGES } = await import('../../src/models/sign-in/flow-cards/loginFamilyRows.js')
  const pageAddress = (id: keyof typeof KEY_PAGES | 'xai-management'): string => id === 'xai-management' ? 'https://console.x.ai/team/default/management-keys' : `https://${KEY_PAGES[id]}`
  const { loginsPickOptions } = await import('../../src/screen/boot-face/BootLoginsScreen.js')
  type LegWalk = { family: string; pick?: string; row?: string; page: keyof typeof KEY_PAGES }
  const { KEY_FAMILIES } = await import('../../src/models/sign-in/flow-cards/loginFamilyRows.js')
  const pickFirst: Record<string, string> = { openai: 'key', xai: 'key', nous: 'key', orcarouter: 'key', meta: 'key', zai: 'general', moonshot: 'key', huggingface: 'token', openrouter: 'key' }
  const legs: LegWalk[] = KEY_FAMILIES.filter(family => family !== 'gemini').map(family => pickFirst[family] === undefined ? { family, page: family } : { family, pick: family, row: pickFirst[family], page: family })
  const openOn = async (faceName: 'chat popup' | 'boot face', focus: string) => faceName === 'chat popup' ? await chatOn(focus) : await mountOffscreen(shell(React.createElement(BootLoginsScreen as never, { onClose: () => {}, family: focus, fullScene: { columns: 120, rows: 40 } })), 120, 40)
  const closeOn = (faceName: 'chat popup' | 'boot face', mounted: { unmount: () => void }) => { if (faceName === 'chat popup') popupStore.closeSettingsPopup(); mounted.unmount() }
  const toKeyStep = async (mounted: { push: (data: string) => void }, leg: LegWalk) => {
    mounted.push(KEY.enter)
    await painted(150)
    if (leg.pick === undefined) return
    const at = loginsPickOptions(leg.pick as never).findIndex(option => option.value === leg.row)
    for (let step = 0; step < at; step++) { mounted.push(KEY.down); await painted(60) }
    mounted.push(KEY.enter)
    await painted(150)
  }
  const deepseekOpened = `${KEY_PAGES.deepseek} is open in your browser: sign in, API Keys, create, paste it here.`
  const deepseekToday = keyPageLine('deepseek')
  for (const faceName of ['chat popup', 'boot face'] as const) {
    const flat = faceName === 'chat popup' ? flatPopup : flatPane
    doorAsked.length = 0
    doorOpens = true
    const deepseek = await openOn(faceName, 'deepseek')
    try {
      await waitFor(() => /[❯▸] *DeepSeek — API key/.test(deepseek.screen()), 3000)
      check(`${faceName}: the menu asks the door for nothing`, doorAsked.length === 0, doorAsked.join(', '))
      deepseek.push(KEY.enter)
      check(`${faceName}: Enter on DeepSeek asks the door once, for DeepSeek's key page`, await asked(1) && doorAsked[0] === pageAddress('deepseek'), doorAsked.join(', '))
      check(`${faceName}: the door opened it, so the card says the page is open and keeps the leg's steps`, await waitFor(() => flat(deepseek.screen()).includes(deepseekOpened), 3000) && !flat(deepseek.screen()).includes(deepseekToday.slice(0, 30)), flat(deepseek.screen()))
      deepseek.push(KEY.esc)
      await waitFor(() => !flat(deepseek.screen()).includes('is open in your browser'), 3000)
      await painted(120)
      doorOpens = false
      deepseek.push(KEY.enter)
      check(`${faceName}: Esc and Enter again asks the door again`, await asked(2) && doorAsked[1] === pageAddress('deepseek'), doorAsked.join(', '))
      check(`${faceName}: with the door answering false the card reads today's line and claims nothing`, await waitFor(() => flat(deepseek.screen()).includes(deepseekToday.slice(0, 30)), 3000) && !flat(deepseek.screen()).includes('open in your browser'), flat(deepseek.screen()))
    } finally { closeOn(faceName, deepseek) }
    doorAsked.length = 0
    doorOpens = false
    const openai = await openOn(faceName, 'openai')
    try {
      await waitFor(() => /[❯▸] *OpenAI — ChatGPT/.test(openai.screen()), 3000)
      openai.push(KEY.enter)
      await painted(200)
      check(`${faceName}: OpenAI's pick asks the door nothing`, await asked(0), doorAsked.join(', '))
      openai.push(KEY.down)
      await painted(80)
      openai.push(KEY.enter)
      check(`${faceName}: its API-key step asks once, for OpenAI's key page`, await asked(1) && doorAsked[0] === pageAddress('openai'), doorAsked.join(', '))
    } finally { closeOn(faceName, openai) }
    const wrong: string[] = []
    for (const leg of legs) {
      doorAsked.length = 0
      const mounted = await openOn(faceName, leg.family)
      try {
        await painted(250)
        await toKeyStep(mounted, leg)
        await waitFor(() => doorAsked.length > 0, 2000)
        await painted(120)
        if (doorAsked.join() !== pageAddress(leg.page)) wrong.push(`${leg.family}: ${doorAsked.join(', ') || 'nothing'}`)
      } finally { closeOn(faceName, mounted) }
    }
    check(`${faceName}: each of the ${legs.length} legs that names a key page (every KEY_PAGES family but Gemini's, which opens its own) asked the door once, for exactly its page`, wrong.length === 0, `${wrong.join(' · ')} — a leg's key step takes its line from useKeyPageLine (chat) or showKeyLeg (boot face) in src/models/sign-in/flow-cards/keyPage.ts and src/screen/boot-face/logins/keyLegs.ts`)
    doorAsked.length = 0
    const management = await openOn(faceName, 'xai')
    try {
      await painted(250)
      await toKeyStep(management, { family: 'xai', pick: 'xai', row: 'key', page: 'xai' })
      await asked(1)
      process.env.XAI_API_KEY = 'proof-xai-key-standing'
      management.push(KEY.enter)
      check(`${faceName}: xAI's management step asks for its own page`, await asked(2) && doorAsked[1] === pageAddress('xai-management'), doorAsked.join(', '))
    } finally {
      delete process.env.XAI_API_KEY
      closeOn(faceName, management)
    }
  }
  doorAsked.length = 0
  doorOpens = true
  const firstRun = await mountOffscreen(shell(React.createElement(ConsoleOAuthFlow, { onDone() {}, onOpenaiDone() {}, onSkip() {} })), 120, 40)
  try {
    await waitFor(() => firstRun.screen().includes('OpenAI — ChatGPT'), 3000)
    await type(firstRun, 'deeps')
    await waitFor(() => /❯ DeepSeek — API key/.test(firstRun.screen()), 3000)
    firstRun.push(KEY.enter)
    check("first-run card: the same DeepSeek leg asks the door once for its key page and says it is open", await asked(1) && doorAsked[0] === pageAddress('deepseek') && await waitFor(() => flatPopup(firstRun.screen()).includes(deepseekOpened), 3000), `${doorAsked.join(', ')} · ${flatPopup(firstRun.screen())}`)
  } finally { firstRun.unmount() }

  console.log("\n12 · in the chat popup the search line stays in view while the rows scroll, where /model keeps its own")
  const labels = loginFamilyRows({ engineLegs: true }).map(row => row.label)
  const cursorWhole = (screen: string): boolean => screen.split('\n').some(line => labels.some(label => line.includes(`❯ ${label}`)))
  for (const [columns, rows] of [[120, 40], [80, 24]] as const) {
    const at = `chat popup ${columns}x${rows}`
    const slotHost = React.createRef<import('../../src/screen/themedRenderer.js').DOMElement>()
    const pinned = await mountOffscreen(shell(React.createElement(Box, { width: columns, height: rows, flexDirection: 'column' },
      React.createElement(Box, { ref: slotHost, height: rows, flexDirection: 'column' }, React.createElement(Text, {}, 'Fixture chat')),
      React.createElement(PopupHost, { hostRef: slotHost, children: (slot: never) => React.createElement(SettingsPopupSlot, { host: slot, overlay: true }) }))), columns, rows)
    await call(() => {}, { onChangeAPIKey() {}, setMessages() {}, getAppState: () => ({}), setAppState() {} } as never, '')
    try {
      await lookFor(pinned, text => text.includes('OpenAI — ChatGPT'))
      for (let page = 0; page < 3; page++) { pinned.push('\x1b[6~'); await painted(120) }
      const paged = pinned.screen()
      check(`${at}: with no search typed, after pgdn past the first page the search line is on screen`, !paged.includes('OpenAI — ChatGPT') && flatRows(paged).includes(`/ ${MODEL_PICKER_FILTER_PLACEHOLDER}`), paged)
      check(`${at}: after pgdn the row under the cursor is whole and the legend stands`, cursorWhole(paged) && flatRows(paged).includes('tab to search'), paged)
      pinned.push(KEY.esc)
      await waitFor(() => !popupStore.isSettingsPopupOpen(), 3000)
    } finally { popupStore.closeSettingsPopup(); pinned.unmount() }
    const found = await mountOffscreen(shell(React.createElement(Box, { width: columns, height: rows, flexDirection: 'column' },
      React.createElement(Box, { ref: slotHost, height: rows, flexDirection: 'column' }, React.createElement(Text, {}, 'Fixture chat')),
      React.createElement(PopupHost, { hostRef: slotHost, children: (slot: never) => React.createElement(SettingsPopupSlot, { host: slot, overlay: true }) }))), columns, rows)
    await call(() => {}, { onChangeAPIKey() {}, setMessages() {}, getAppState: () => ({}), setAppState() {} } as never, '')
    try {
      await lookFor(found, text => text.includes('OpenAI — ChatGPT'))
      await typedFace(found, 'deepi')
      found.push(KEY.esc)
      await lookFor(found, text => !text.includes(' match'))
      await painted(150)
      const cleared = found.screen()
      check(`${at}: after typing and Esc, with the cursor on DeepInfra below the first page, the search line is on screen`, !cleared.includes('OpenAI — ChatGPT') && /❯ DeepInfra — API key/.test(cleared) && flatRows(cleared).includes(`/ ${MODEL_PICKER_SEARCH_PLACEHOLDER}`), cleared)
      check(`${at}: there the row under the cursor is whole and the legend stands`, cleared.includes('❯ DeepInfra — API key') && flatRows(cleared).includes('tab back to the rows'), cleared)
    } finally { popupStore.closeSettingsPopup(); found.unmount() }
  }
} finally {
  globalThis.fetch = fetchBefore
  server.stop(true)
  await releaseScratchHome(home)
}

console.log(failures === 0 ? '\n✅ LOGINS KEY HOSTS GREEN' : `\n❌ LOGINS KEY HOSTS RED — ${failures} failing`)
process.exit(failures === 0 ? 0 : 1)
