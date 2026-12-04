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

const words = await import('../../src/models/sign-in/flow-cards/compatCardWords.js')
const { configuredCompatEndpoints } = await import('../../src/models/roads/openaicompat/compatAccounts.js')
const { compatEndpointModelIds } = await import('../../src/models/roads/openaicompat/compatCatalogue.js')
const { readStoredCompatApiKey } = await import('../../src/models/sign-in/account-ledger/providerSecrets.js')
const { getSettingsForSource } = await import('../../src/platform/settings/settings.js')
const { loginFamilyRows, ADD_ENDPOINT_ROW_VALUE, ADD_ENDPOINT_TITLE } = await import('../../src/models/sign-in/flow-cards/loginFamilyRows.js')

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
  console.log('\n1 · "Add an OpenAI-compatible endpoint" is a /logins row and its card writes the endpoint')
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
} finally {
  server.stop(true)
  await releaseScratchHome(home)
}

console.log(failures === 0 ? '\n✅ LOGINS KEY HOSTS GREEN' : `\n❌ LOGINS KEY HOSTS RED — ${failures} failing`)
process.exit(failures === 0 ? 0 : 1)
