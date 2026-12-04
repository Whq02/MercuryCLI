#!/usr/bin/env bun
import { pinScratchHome, pinSourceRef, releaseScratchHome } from '../lib/settingsPopupHarness.ts'

pinSourceRef()
const home = pinScratchHome('mercury-logins-key-hosts')
for (const name of Object.keys(process.env)) if (/^MERCURY_COMPAT_|_API_KEY$|_TOKEN$/.test(name)) delete process.env[name]
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { enableConfigs } = await import('../../src/platform/settings/config.js')
enableConfigs()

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
const { loginFamilyRows, ADD_ENDPOINT_ROW_VALUE, ADD_ENDPOINT_TITLE } = await import('../../src/models/sign-in/flow-cards/loginFamilyRows.js')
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

  check('beside an unnamed endpoint the card says the host is not offered and what lifts it', limited.includes('Beside your unnamed custom endpoint, SambaNova is not offered. Name that endpoint in settings (compatProvider.<name>) to offer it.'), limited.join(' | '))
  check('nothing left loopback but the host lists asked for', strayAddresses.every(address => address.startsWith('https://api.novita.ai/')), strayAddresses.join(', '))

  console.log("\n3 · in /model a built-in host's group is headed by its label")
  const { namedCompatModelOptions } = await import('../../src/models/roads/openaicompat/compatCatalogue.js')
  const { headingWords } = await import('../../src/models/facts/modelPickerGroups.js')
  const options = namedCompatModelOptions()
  const modularRows = options.filter(option => option.value.startsWith('compat/modular/'))
  check("the host's rows carry its label as their group", modularRows.length === 6 && modularRows.every(option => option.group === 'Modular'), JSON.stringify([...new Set(modularRows.map(option => option.group))]))
  check('the heading reads MODULAR, then the picker\'s own count', headingWords(undefined, 'Modular', { live: modularRows.length }) === 'MODULAR · 6 live', headingWords(undefined, 'Modular', { live: modularRows.length }))
  const labRows = options.filter(option => option.value.startsWith('compat/lab/'))
  check("a user's own endpoint keeps its 1.1.3 heading", labRows.length > 0 && labRows.every(option => option.group === 'Custom endpoint · lab (lab)'), JSON.stringify([...new Set(labRows.map(option => option.group))]))
} finally {
  globalThis.fetch = fetchBefore
  server.stop(true)
  await releaseScratchHome(home)
}

console.log(failures === 0 ? '\n✅ LOGINS KEY HOSTS GREEN' : `\n❌ LOGINS KEY HOSTS RED — ${failures} failing`)
process.exit(failures === 0 ? 0 : 1)
