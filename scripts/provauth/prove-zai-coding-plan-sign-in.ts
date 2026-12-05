#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { proofHome } from '../lib/hermetic.ts'
import { guardLoginDriverWrite } from '../lib/loginDriverGuard.ts'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepare } from '../provider-compat/compatWarmthFixture.ts'
import { startStandInServer, type Seen } from './lib/signInStandIn.ts'
import { standIn } from './fixtures/sign-ins/zai-coding-plan.ts'
import type { Message } from '../../src/engine/message-shapes/message.ts'
import type { SignIn, SignInUi } from '../../src/models/sign-in/slot/signIn.ts'

let failures = 0
let passes = 0
function check(label: string, ok: boolean, remedy: string): void {
  if (ok) passes++
  else failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${remedy}`}`)
}

const scratchHome = mkdtempSync(join(tmpdir(), 'zai-coding-plan-home-'))
process.env.HOME = scratchHome
process.env.USERPROFILE = scratchHome
process.env.APPDATA = join(scratchHome, 'AppData', 'Roaming')
process.env.LOCALAPPDATA = join(scratchHome, 'AppData', 'Local')
process.on('exit', () => rmSync(scratchHome, { recursive: true, force: true }))
guardLoginDriverWrite('the Z.AI Coding Plan sign-in proof', process.env)
const api = await prepare()
for (const name of ['ZAI_API_KEY', 'ZAI_KEY_PLAN', 'MERCURY_ZAI_API_BASE']) delete process.env[name]
process.env.MERCURY_STREAM_IDLE_TIMEOUT_MS = '5000'
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]']
const fetchBefore = globalThis.fetch
const stray: string[] = []
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const address = typeof input === 'string' || input instanceof URL ? String(input) : input.url
  if (LOOPBACK.includes(new URL(address).hostname)) return fetchBefore(input, init)
  stray.push(address)
  return new Response('the proof stays on loopback', { status: 599 })
}) as typeof fetch

const AT = 'src/models/sign-in/slot/zai-coding-plan/signIn.ts'
const PASTED = 'zai-proof-pasted-coding-key-0001-zz'
const MINTED = /^walker-zai-coding-plan-key-id-\d{4}-zz\.walker-zai-coding-plan-key-secret-\d{4}-zz$/
const KEYS = '/api/biz/v1/organization/org-walker/projects/proj-walker/api_keys'
const standIns = startStandInServer(async () => new Response('the Z.AI stand-in has no chat engine', { status: 404 }))
process.env.MERCURY_SIGN_IN_STAND_IN = standIns.origin
process.env.MERCURY_ZAI_CODING_API_BASE = `${standIns.origin}/api.z.ai/api/coding/paas/v4`
const bearerOf = (seen: Seen): string | undefined => /^Bearer (.+)$/.exec(seen.headers.get('authorization') ?? '')?.[1]
const served = (text: string): Response =>
  new Response(
    [
      { id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'glm-5.3-flash', choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: 'stop' }] },
      { id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'glm-5.3-flash', choices: [], usage: { prompt_tokens: 19, completion_tokens: 3, total_tokens: 22 } },
    ].map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  )
let refuse: ((seen: Seen) => Response | undefined) | undefined
standIns.serve({
  ...standIn,
  answer: (seen, state, tools) => {
    const refused = refuse?.(seen)
    if (refused !== undefined) return refused
    if (seen.host === 'api.z.ai' && seen.path.startsWith('/api/coding/paas/v4/')) {
      const bearer = bearerOf(seen) ?? ''
      if (bearer !== PASTED && !MINTED.test(bearer)) return Response.json({ error: { code: '1002', message: 'Authentication failed' } }, { status: 401 })
      if (seen.path.endsWith('/models')) return Response.json({ data: [{ id: 'glm-5.3-flash', owned_by: 'z.ai', created: 1_759_000_000 }] })
      if (seen.path.endsWith('/chat/completions')) return served('served on the Coding Plan base')
    }
    return standIn.answer(seen, state, tools)
  },
})

async function browse(url: string): Promise<string> {
  let address = url
  for (let hop = 0; hop < 8; hop++) {
    const at = new URL(address)
    if (at.protocol !== 'http:' || !LOOPBACK.includes(at.hostname)) return address
    const response = await fetchBefore(address, { redirect: 'manual' })
    await response.body?.cancel()
    const location = response.headers.get('location')
    if (location === null) return address
    address = new URL(location, address).href
  }
  return address
}

function surfaceFor(answers: Readonly<Record<string, string>>): { ui: SignInUi; asked: { name: string; label: string }[]; opened: string[] } {
  const asked: { name: string; label: string }[] = []
  const opened: string[] = []
  let ended: Promise<string> | undefined
  const ui: SignInUi = {
    signal: new AbortController().signal,
    say: () => undefined,
    open: page => {
      opened.push(page.url)
      ended = browse(page.url)
    },
    ask: async field => {
      asked.push({ name: field.name, label: field.label })
      if (field.name === 'redirected' && ended !== undefined) return ended
      const answer = answers[field.name]
      if (answer === undefined) throw new Error(`the proof types nothing for '${field.name}'`)
      return answer
    },
  }
  return { ui, asked, opened }
}

console.log('zai-coding-plan: off until the user turns it on; on, it mints a Coding Plan key into the Z.AI store')
try {
  const { signInOf } = await import('../../src/models/sign-in/slot/list.ts')
  const signIn: SignIn | undefined = signInOf('zai-coding-plan')
  if (signIn === undefined) {
    console.log(`ZAI CODING PLAN SIGN-IN RED — no sign-in zai-coding-plan: add ${AT} and its line in src/models/sign-in/slot/all.ts`)
    process.exit(1)
  }
  const { runSignIn } = await import('../../src/models/sign-in/slot/run.ts')
  const { signInRowsInto, offeredSignIn } = await import('../../src/models/sign-in/slot/rows.ts')
  const { resetSettingsCache } = await import('../../src/platform/settings/settingsCache.ts')
  const { displayConfigHome } = await import('../../src/platform/environment/envUtils.ts')
  const { readStoredZaiApiKey, readStoredZaiKeyPlan, writeStoredZaiApiKey } = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
  const { storeZaiApiKeyLogin } = await import('../../src/models/roads/zai/zaiLogin.ts')
  const { zaiCallModel } = await import('../../src/models/roads/zai/zaiCallModel.ts')
  const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
  const userSettings = (value: object): void => {
    writeFileSync(join(proofHome, 'settings.json'), JSON.stringify(value))
    resetSettingsCache()
  }
  const sent = (from: number, path: string, method = 'GET'): Seen[] => standIns.log.slice(from).filter(seen => seen.path === path && seen.method === method)
  const row = (): { value: string; label: string } | undefined => signInRowsInto('zai').find(each => each.value === 'sign-in/zai-coding-plan')
  const turn = async (): Promise<{ text: string; bearer: string | undefined }> => {
    const from = standIns.log.length
    const user = { type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content: 'Reply with the single word OK.' } } as Message
    const rows: { type?: string; isApiErrorMessage?: boolean; message?: { content: { type: string; text?: string }[] } }[] = []
    for await (const item of zaiCallModel({ messages: [user], systemPrompt: api.asSystemPrompt(['Only answer the request.']), thinkingConfig: { type: 'disabled' }, tools: [], signal: new AbortController().signal, options: { model: 'glm-5.3-flash', querySource: 'sdk', isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [] } } as never)) rows.push(item as never)
    const text = rows.filter(each => each.type === 'assistant').flatMap(each => each.message?.content ?? []).map(block => (block.type === 'text' ? (block.text ?? '') : '')).join('')
    const chat = sent(from, '/api/coding/paas/v4/chat/completions', 'POST').at(-1)
    return { text, bearer: chat === undefined ? undefined : bearerOf(chat) }
  }
  const OFF = `Z.AI GLM Coding Plan is off. ${signIn.offNote ?? '<no offNote>'} To turn it on at your own risk, set credentials.zaiCodingPlanSignInAtOwnRisk to true in ${join(displayConfigHome(), 'settings.json')}.`
  const offNote = 'It makes an API key in your Z.AI account, and whether Z.AI bills that key to your Coding Plan or pay-as-you-go is not yet known. A Coding Plan key pasted into /logins zai works today.'

  console.log('\n1 · off by default')
  userSettings({})
  const before = standIns.log.length
  const off = surfaceFor({ warning: 'yes' })
  const whileOff = await runSignIn(signIn, off.ui)
  check('it is off unless credentials.zaiCodingPlanSignInAtOwnRisk is true, and its off note says what is not yet known and that a pasted Coding Plan key works', signIn.offUnless === 'credentials.zaiCodingPlanSignInAtOwnRisk' && signIn.offNote === offNote, `${AT}: offUnless 'credentials.zaiCodingPlanSignInAtOwnRisk' and offNote '${offNote}'`)
  check('started while off, it answers its off words and asks nothing, opens nothing and sends nothing', !whileOff.ok && whileOff.words === OFF && off.asked.length === 0 && off.opened.length === 0 && standIns.log.length === before, `${whileOff.words} · asked ${off.asked.map(each => each.name).join(',')} · ${standIns.log.length - before} requests — offWords in src/models/sign-in/slot/words.ts, signInOn in switch.ts`)
  check('while off, Z.AI\'s family keeps its row as "<label> — <how>", so that picking it says the off words', row()?.label === `${signIn.label} — ${signIn.how}` && offeredSignIn('sign-in/zai-coding-plan') === signIn, `${JSON.stringify(signInRowsInto('zai'))} — signInRowsInto and offeredSignIn in src/models/sign-in/slot/rows.ts`)

  console.log('\n2 · a Coding Plan key pasted into /logins zai works while it is off')
  const pasted = await storeZaiApiKeyLogin(PASTED, 'coding')
  const pastedTurn = await turn()
  check('the pasted key is stored as a Coding Plan key and a turn rides the Coding Plan address with it', pasted.ok && readStoredZaiApiKey() === PASTED && readStoredZaiKeyPlan() === 'coding' && pastedTurn.text === 'served on the Coding Plan base' && pastedTurn.bearer === PASTED, `${pasted.receipt} · ${JSON.stringify(pastedTurn)} — storeZaiApiKeyLogin in src/models/roads/zai/zaiLogin.ts`)
  writeStoredZaiApiKey(null)

  console.log('\n3 · a project cannot turn it on')
  const project = mkdtempSync(join(tmpdir(), 'zai-coding-plan-project-'))
  mkdirSync(join(project, '.mercury'))
  const cwdBefore = api.getOriginalCwd()
  api.setOriginalCwd(project)
  api.setSessionTrustAccepted(true)
  api.setAllowedSettingSources(['userSettings', 'projectSettings', 'localSettings'])
  for (const file of ['settings.json', 'settings.local.json']) writeFileSync(join(project, '.mercury', file), JSON.stringify({ credentials: { zaiCodingPlanSignInAtOwnRisk: true } }))
  resetSettingsCache()
  const fromProject = await runSignIn(signIn, surfaceFor({ warning: 'yes' }).ui)
  check('the key in a trusted project\'s settings.json and settings.local.json leaves it off', !fromProject.ok && fromProject.words === OFF, `${fromProject.words} — signInOn in src/models/sign-in/slot/switch.ts reads userSettings only`)
  api.setOriginalCwd(cwdBefore)
  rmSync(project, { recursive: true, force: true })
  resetSettingsCache()

  console.log('\n4 · the user\'s own settings turn it on')
  userSettings({ credentials: { zaiCodingPlanSignInAtOwnRisk: true } })
  const declinedFrom = standIns.log.length
  const declined = surfaceFor({ warning: 'no' })
  const left = await runSignIn(signIn, declined.ui)
  check('it asks first, in one sentence, what is not yet known; turned down, it stops before a page or a request', !left.ok && left.stopped === true && declined.asked.map(each => each.name).join(',') === 'warning' && declined.asked[0]?.label === signIn.warning && signIn.warning === 'This makes an API key in your Z.AI account, and whether Z.AI bills that key to your Coding Plan or pay-as-you-go is not yet known.' && declined.opened.length === 0 && standIns.log.length === declinedFrom, `${JSON.stringify(left)} · ${JSON.stringify(declined.asked)} — warning in ${AT}`)
  const firstFrom = standIns.log.length
  const first = surfaceFor({ warning: 'yes' })
  const signedIn = await runSignIn(signIn, first.ui)
  const firstKey = readStoredZaiApiKey()
  const made = sent(firstFrom, KEYS, 'POST')
  check('accepted, it signs in by the pasted zcode:// address and keeps a key named mercury in the Z.AI store as a Coding Plan key', signedIn.ok && first.asked.map(each => each.name).join(',') === 'warning,redirected' && MINTED.test(firstKey ?? '') && readStoredZaiKeyPlan() === 'coding' && made.length === 1 && (JSON.parse(made[0]!.body) as { name?: string }).name === 'mercury', `${signedIn.words} · asked ${first.asked.map(each => each.name).join(',')} · plan ${readStoredZaiKeyPlan()} · ${made.length} keys made — into.keep in ${AT}`)
  const signedInTurn = await turn()
  check('a turn rides the Coding Plan address with the key it made', signedInTurn.text === 'served on the Coding Plan base' && signedInTurn.bearer === firstKey, JSON.stringify(signedInTurn))
  const againFrom = standIns.log.length
  const again = await runSignIn(signIn, surfaceFor({ warning: 'yes' }).ui)
  check('signing in again finds the key named mercury and makes no other', again.ok && sent(againFrom, KEYS, 'GET').length === 1 && sent(againFrom, KEYS, 'POST').length === 0 && readStoredZaiApiKey() === firstKey, `${again.words} · ${sent(againFrom, KEYS, 'POST').length} keys made — the list before the make in ${AT}`)

  console.log('\n5 · a refusal says what Z.AI did not do, and nothing is kept')
  const refusals: { label: string; when: (seen: Seen) => Response | undefined; words: string }[] = [
    { label: 'the code exchange refused', when: seen => (seen.host === 'zcode.z.ai' ? Response.json({ code: 40001, msg: 'invalid code' }) : undefined), words: 'Z.AI did not accept the sign-in (invalid code).' },
    { label: 'no organization', when: seen => (seen.path === '/api/biz/customer/getCustomerInfo' ? Response.json({ code: 200, msg: 'success', success: true, data: { organizations: [] } }) : undefined), words: 'Z.AI names no organization or project for this account, so no key was made.' },
    { label: 'the key list refused', when: seen => (seen.path === KEYS && seen.method === 'GET' ? Response.json({ code: 401, msg: 'not signed in', success: false }, { status: 401 }) : undefined), words: "Z.AI did not list the account's API keys (HTTP 401)." },
    { label: 'no secret handed over', when: seen => (seen.path.startsWith(`${KEYS}/copy/`) ? Response.json({ code: 200, msg: 'success', success: true, data: {} }) : undefined), words: 'Z.AI handed over no secret for the API key; start the sign-in again.' },
  ]
  for (const refusal of refusals) {
    writeStoredZaiApiKey(null)
    refuse = refusal.when
    const refused = await runSignIn(signIn, surfaceFor({ warning: 'yes' }).ui)
    refuse = undefined
    check(`${refusal.label}: "${refusal.words}"`, !refused.ok && refused.words === refusal.words && readStoredZaiApiKey() === undefined, `${refused.words} · stored ${readStoredZaiApiKey() !== undefined} — ${AT}`)
  }
  check('nothing left loopback', stray.length === 0, stray.join(', '))
} finally {
  globalThis.fetch = fetchBefore
  standIns.close()
}
console.log(failures === 0 ? `\nZAI CODING PLAN SIGN-IN GREEN — ${passes} checks` : `\nZAI CODING PLAN SIGN-IN RED — ${failures} failing of ${passes + failures}`)
process.exit(failures === 0 ? 0 : 1)
