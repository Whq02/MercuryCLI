#!/usr/bin/env bun
import { webcrypto } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { atATime } from '../lib/atATime.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { FIXTURE_API_KEY } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { bodyOf, closeStandInProviders, events, json, sse, standInProvider } from '../lib/standInProvider.ts'
import { driveWindow, dropWindowHomes, flat, inHome, windowHome, windowHomes, type WindowStep } from '../lib/windowDrive.ts'

type Check = (name: string, ok: boolean, detail?: string) => void

const CLAIMS_AT_ONCE = 3
const NOWHERE = 'http://127.0.0.1:9'
const BOOT: WindowStep = { awaitText: 'New Session', minTick: 3, awaitSettleTicks: 2, data: '\r' }
const inChat = (data: string, mark?: string): WindowStep => ({ awaitText: '← back', minTick: 15, awaitSettleTicks: 3, data, ...(mark === undefined ? {} : { mark }) })
const gpt = (id: string, display_name: string, priority: number) => ({ id, display_name, priority, visibility: 'public', supported_in_api: true, supported_reasoning_levels: ['low', 'medium', 'high'], default_reasoning_level: 'medium', context_window: 400_000, input_modalities: ['text', 'image'] })
const openAi = (base: string): NodeJS.ProcessEnv => ({ MERCURY_OPENAI_CHATGPT_BASE: `${base}/chatgpt`, MERCURY_OPENAI_API_BASE: `${base}/openai/v1`, MERCURY_OPENAI_AUTH_BASE: NOWHERE })
const gptAnswers = (id: string, model: unknown): Response =>
  events(
    sse({ type: 'response.created', response: { id } }),
    sse({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `${model} answers from the stand-in` }] } }),
    sse({ type: 'response.completed', response: { id, usage: { input_tokens: 12, output_tokens: 6 } } }),
  )

const CLAIMS: Record<string, { hint: string; prove: (check: Check) => Promise<void> }> = {
  'groq-fallback-list': {
    hint: 'the Groq rows offered when the live list cannot be read are the pins Groq still serves to every plan; a model shut down for the free and developer plans is offered only where the account\'s own list names it: read GROQ_UNLISTED_PINS in src/models/facts/pins/groqPins.ts and groqCatalogueRows in src/models/roads/groq/groqCatalogue.ts',
    async prove(check) {
      const STANDING = 'openai/gpt-oss-120b'
      const SHUT = 'llama-3.3-70b-versatile'
      for (const world of [{ name: 'the list cannot be read', listed: false }, { name: 'the account\'s own list names the model', listed: true }]) {
        const base = await standInProvider((request, _raw, path) =>
          request.method === 'GET' && path.endsWith('/models') && world.listed
            ? json({ object: 'list', data: [STANDING, SHUT].map(id => ({ id, object: 'model', created: 1_780_000_000, owned_by: 'fixture', active: true, context_window: 131_072 })) })
            : json({ error: { message: 'the stand-in holds no list' } }, 503),
        )
        const at = windowHome(world.listed ? 'groq-listed' : 'groq-unread', { GROQ_API_KEY: 'proof-key-groq-not-real', MERCURY_GROQ_API_BASE: `${base}/openai/v1` })
        const drove = await driveWindow(at, ['--model', `groq/${STANDING}`], [BOOT, inChat(`/model groq/${SHUT}\r`), { awaitText: 'Mercury · model', awaitPattern: '\\d+ of \\d+ match', awaitSettleTicks: 4, data: '', mark: 'asked' }])
        const asked = drove.frame('asked') || drove.last
        check(`${world.name}: the drive reached every state`, drove.reached, drove.reach)
        const offered = /Llama 3\.3 70B\s{2,}groq\/llama-3\.3-70b-versatile/.test(asked)
        if (world.listed) check(`${world.name}: the picker offers it`, offered && /GROQ · API key · \S+ · 1 of 2/.test(asked), flat(asked).slice(0, 700))
        else check(`${world.name}: the picker does not offer the model shut down for the free and developer plans`, !offered && asked.includes('0 of ') && asked.includes('names no listed model'), flat(asked).slice(0, 700))
      }
    },
  },
  'gemini-selection-asks-the-account': {
    hint: 'a typed Gemini model is asked of the list the signed-in Gemini account serves, as the first turn will be: read validateGeminiModel in src/models/roads/validate-model/credentials.ts',
    async prove(check) {
      const SERVED = 'gemini-3.8-flash'
      const turns: string[] = []
      const base = await standInProvider((request, _raw, path) => {
        if (request.method === 'GET' && path.endsWith('/models')) return json({ models: [{ name: `models/${SERVED}`, displayName: 'Gemini 3.8 Flash', inputTokenLimit: 1_048_576, outputTokenLimit: 65_536, supportedGenerationMethods: ['generateContent'] }] })
        const asked = /\/models\/([^/:]+):streamGenerateContent$/.exec(path)?.[1]
        if (request.method !== 'POST' || asked === undefined) return json({}, 404)
        turns.push(asked)
        if (asked !== SERVED) return json({ error: { code: 404, message: `models/${asked} is not found for API version v1beta, or is not supported for generateContent.`, status: 'NOT_FOUND' } }, 404)
        return events(sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: `${asked} answers from the stand-in` }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4 } }))
      })
      const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
      const { kty, crv, x, y, d } = await webcrypto.subtle.exportKey('jwk', pair.privateKey)
      const plan = { version: 1, preferredSource: 'ai-plan', aiPlan: { tokens: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', accessTokenExpiresAtMs: Date.now() + 86_400_000 }, subject: 'subject-fixture', email: 'sam@example.test', clientId: 'fixture-client', dpopKey: { kty, crv, x, y, d } } }
      const WORLDS = [
        { name: 'a Gemini API key', account: 'Gemini API key (GEMINI_API_KEY env)', boot: SERVED, stays: /ready · Gemini 3\.8 Flash/, turn: true, env: { GEMINI_API_KEY: 'AIza-fixture-0000000000000000000000' } },
        { name: 'the Google AI Ultra plan', account: 'Google AI Ultra plan', boot: 'gemini-4-neon', stays: /ready · Gemini 4 Neon/, turn: false, env: { MERCURY_GEMINI_AI_PLAN_CLIENT_ID: 'fixture-client' }, signedIn: plan },
      ]
      for (const [index, world] of WORLDS.entries()) {
        const at = windowHome(`gemini-${index}`, { MERCURY_GEMINI_API_BASE: `${base}/gemini/v1beta`, MERCURY_GEMINI_OAUTH_AUTH_BASE: NOWHERE, MERCURY_GEMINI_OAUTH_TOKEN_BASE: NOWHERE, ...world.env })
        if (world.signedIn !== undefined) writeFileSync(join(at.home, '.gemini-auth.json'), JSON.stringify(world.signedIn), { mode: 0o600 })
        const drove = await driveWindow(at, ['--model', world.boot], [
          BOOT,
          { ...inChat('/model gemini\r', 'born'), awaitPattern: 'ready · ' },
          { awaitText: 'ready', awaitPattern: 'Model set to gemini|is not served by your', awaitSettleTicks: 4, data: world.turn ? 'say hello\r' : '', mark: 'asked' },
          ...(world.turn ? [{ awaitText: 'say hello', awaitPattern: 'answers from the stand-in|API Error', awaitSettleTicks: 4, data: '', mark: 'turn' }] : []),
        ])
        const born = drove.frame('born')
        const asked = drove.frame('asked')
        check(`${world.name}: the drive reached every state`, drove.reached, drove.reach)
        check(`${world.name}: the session starts on a model the account serves`, world.stays.test(born), flat(born).slice(-300))
        check(`${world.name}: the family word is refused with the account that does not serve it`, asked.includes(`Model "gemini" is not served by your ${world.account}`) && !asked.includes('Model set to gemini'), flat(asked).slice(-420))
        check(`${world.name}: the session stays on the model it had`, world.stays.test(asked) && !/ready · gemini\s/.test(asked))
        if (world.turn) {
          const turn = drove.frame('turn')
          check(`${world.name}: the next turn is answered and nothing was sent for the refused word`, turn.includes(`${SERVED} answers from the stand-in`) && !turn.includes('API Error') && turns.length === 1 && turns[0] === SERVED, `${flat(turn).slice(-420)} | sent for: ${turns.join(', ')}`)
        }
      }
    },
  },
  'model-approval-follows-account': {
    hint: 'a typed /model id is asked of the account that is signed in now, every time: read validateModel in src/models/roads/validateModel.ts and the validators under src/models/roads/validate-model/',
    async prove(check) {
      const FIRST_KEY = 'key-of-the-first-account'
      const SECOND_KEY = 'key-of-the-second-account'
      const SOL = gpt('gpt-5.6-sol', 'GPT-5.6 Sol', 1)
      const LISTS: Record<string, Array<typeof SOL>> = { [FIRST_KEY]: [SOL, gpt('gpt-5.6-terra', 'GPT-5.6 Terra', 2)], [SECOND_KEY]: [SOL] }
      const wire: Array<{ method: string; url: string; key: string; model?: unknown }> = []
      const base = await standInProvider((request, raw, path) => {
        const key = String(request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
        const model = bodyOf(raw).model
        wire.push({ method: request.method, url: path, key, ...(model === undefined ? {} : { model }) })
        const served = LISTS[key] ?? []
        if (request.method === 'GET' && path.endsWith('/models')) return json({ data: served })
        if (request.method !== 'POST' || !path.endsWith('/responses')) return json({}, 404)
        if (!served.some(row => row.id === model)) return json({ error: { message: `The model \`${String(model)}\` does not exist or you do not have access to it.`, type: 'invalid_request_error', param: null, code: 'model_not_found' } }, 404)
        return gptAnswers(`resp_${wire.length}`, model)
      })
      const at = windowHome('model-approval', { ANTHROPIC_API_KEY: FIXTURE_API_KEY, ...openAi(base) })
      const signedIn = await inHome(at, ['auth', 'login', 'openai', '--key', FIRST_KEY])
      check('the first account signs in with the product\'s own command and its list offers two models', signedIn.includes('Live catalogue: 2 model'), signedIn.trim())
      writeFileSync(join(at.cwd, 'second-account.sh'), `#!/bin/sh\nexec '${nodeBinPath()}' '${builtDist()}' auth login openai --key ${SECOND_KEY}\n`, { mode: 0o755 })
      const drove = await driveWindow(at, ['--model', 'gpt-5.6-sol'], [
        BOOT,
        inChat('/model gpt-5.6-terra\r'),
        { awaitText: 'Model set to GPT-5.6 Terra', awaitSettleTicks: 4, data: '!sh second-account.sh\r', mark: 'first-ask' },
        { awaitText: 'Live catalogue: 1 model', awaitSettleTicks: 4, data: '/model gpt-5.6-sol\r', mark: 'second-account' },
        { awaitText: 'Model set to GPT-5.6 Sol', awaitSettleTicks: 4, data: '/model gpt-5.6-terra\r' },
        { awaitText: 'ready', awaitPattern: 'Model set to GPT-5\\.6 Terra|is not offered by', awaitSettleTicks: 4, data: 'say hello\r', mark: 'second-ask' },
        { awaitText: 'say hello', awaitPattern: 'answers from the stand-in|API Error', awaitSettleTicks: 4, data: '', mark: 'turn' },
      ])
      const firstAsk = drove.frame('first-ask')
      const secondAsk = drove.frame('second-ask')
      const turn = drove.frame('turn')
      check('the drive reached every state', drove.reached, drove.reach)
      check('under the first account the typed id is accepted', firstAsk.includes('Model set to GPT-5.6 Terra') && /ready · GPT-5\.6 Terra/.test(firstAsk))
      check('the second account\'s own list was read', wire.some(event => event.method === 'GET' && event.url.endsWith('/models') && event.key === SECOND_KEY), JSON.stringify(wire))
      check('under the second account the same typed id is refused with what that account offers', /model 'gpt-5\.6-terra' is not offered by .* The catalogue offers: gpt-5\.6-sol\./.test(flat(secondAsk)) && !secondAsk.includes('Model set to GPT-5.6 Terra'), flat(secondAsk).slice(-420))
      check('the session stays on the model the second account serves', /ready · GPT-5\.6 Sol/.test(secondAsk) && !/ready · GPT-5\.6 Terra/.test(secondAsk))
      check('the next turn is answered instead of refused', turn.includes('gpt-5.6-sol answers from the stand-in') && !turn.includes('API Error'), flat(turn).slice(-420))
    },
  },
  'model-pickers-open': {
    hint: 'every model picker opens the same way, through useCatalogueRefreshOnOpen in src/commands/model/picker/roads.ts: the rows held are painted, each signed-in family\'s list is read once, and a changed list is named',
    async prove(check) {
      const ROWS = [gpt('gpt-6-astra', 'GPT-6 Astra', 1), gpt('gpt-5.6-sol', 'GPT-5.6 Sol', 2), gpt('gpt-5.6-terra', 'GPT-5.6 Terra', 3), gpt('gpt-5.6-luna', 'GPT-5.6 Luna', 4)]
      const reads: Array<{ at: number; rows: number }> = []
      const base = await standInProvider((request, _raw, path) => {
        if (request.method !== 'GET' || !path.endsWith('/models')) return json({}, 404)
        const rows = 2 + (reads.length % 3)
        reads.push({ at: Date.now(), rows })
        return json({ data: ROWS.slice(0, rows) })
      })
      const at = windowHome('model-pickers', openAi(base))
      const signedIn = await inHome(at, ['auth', 'login', 'openai', '--key', 'key-of-the-account'])
      check('the account signs in with the product\'s own command', signedIn.includes('Live catalogue: '), signedIn.trim())
      const CHANGED = 'GPT — the live list changed'
      const closed = (still: string): string => `\\A(?![\\s\\S]*Mercury · model)[\\s\\S]*${still}`
      const PICKERS = [
        { label: 'the landing picker (m)', mark: 'landing-picker', open: 2 },
        { label: 'the /model popup', mark: 'popup', open: 5 },
        { label: 'the session picker on the board (m)', mark: 'session-picker', open: 8 },
      ]
      const drove = await driveWindow(at, [], [
        { awaitText: 'New Session', minTick: 3, awaitSettleTicks: 3, data: '' },
        { awaitText: 'm to select model-default', awaitSettleTicks: 2, data: '' },
        { awaitText: 'New Session', awaitSettleTicks: 2, data: 'm' },
        { awaitText: CHANGED, awaitSettleTicks: 3, data: '\x1b', mark: 'landing-picker' },
        { awaitText: 'New Session', awaitPattern: closed('New Session'), awaitSettleTicks: 3, data: '\r' },
        inChat('/model\r'),
        { awaitText: CHANGED, awaitSettleTicks: 3, data: '\x1b', mark: 'popup' },
        { awaitText: '← back', awaitPattern: closed('← back'), awaitSettleTicks: 3, data: '\x1b[1;2D' },
        { awaitText: '+ new · n', awaitSettleTicks: 4, data: 'm' },
        { awaitText: CHANGED, awaitSettleTicks: 3, data: '\x1b', mark: 'session-picker' },
        { awaitText: 'sessions', awaitPattern: closed('sessions'), awaitSettleTicks: 3, data: '', mark: 'end' },
      ], { total: 600, budgetMs: 240_000 })
      check('the drive reached every state', drove.reached, drove.reach)
      for (const picker of PICKERS) {
        const shown = drove.frame(picker.mark)
        const opened = drove.sentAt[picker.open] ?? Infinity
        const shut = drove.sentAt[picker.open + 1] ?? -Infinity
        const during = reads.filter(read => read.at >= opened && read.at <= shut)
        const live = during.at(-1)?.rows ?? 0
        check(`${picker.label} reads the signed-in account's list once as it opens`, during.length === 1, `${during.length} reads while it was open; all ${JSON.stringify(reads)}; receipts ${JSON.stringify(drove.sentAt)}`)
        check(`${picker.label} shows the rows of the list it just read and names the change`, shown.includes(CHANGED) && new RegExp(`OPENAI · API key · \\S+ · ${live} live`).test(shown) && ROWS.slice(0, live).every(row => new RegExp(`${row.display_name.replace('.', '\\.')}\\s{2,}${row.id.replace('.', '\\.')}\\s{2,}(?:current\\s{2,})?400k ctx`).test(shown)), flat(shown).slice(0, 900))
      }
    },
  },
  'new-session-default-follows-list': {
    hint: 'a forced catalogue read asks the provider even when a list is already held: read readCatalogueIfPending in src/models/roads/catalogueOnDemand.ts and readComputedDefaultCatalogue in src/models/catalogue/computedDefault.ts',
    async prove(check) {
      const BEFORE = [gpt('gpt-5.6-sol', 'GPT-5.6 Sol', 1), gpt('gpt-5.6-terra', 'GPT-5.6 Terra', 2)]
      const AFTER = [gpt('gpt-6-astra', 'GPT-6 Astra', 1), gpt('gpt-5.6-sol', 'GPT-5.6 Sol', 2)]
      const wire: Array<{ kind: 'list' | 'turn'; leader?: string }> = []
      const base = await standInProvider((request, raw, path) => {
        if (request.method === 'GET' && path.endsWith('/models')) {
          const served = wire.some(event => event.kind === 'turn') ? AFTER : BEFORE
          wire.push({ kind: 'list', leader: served[0]!.id })
          return json({ data: served })
        }
        if (request.method !== 'POST' || !path.endsWith('/responses')) return json({}, 404)
        wire.push({ kind: 'turn' })
        return gptAnswers(`resp_${wire.length}`, bodyOf(raw).model)
      })
      const at = windowHome('new-session-default', openAi(base))
      const signedIn = await inHome(at, ['auth', 'login', 'openai', '--key', 'key-of-the-account'])
      check('the account signs in with the product\'s own command', signedIn.includes('Live catalogue: 2 model'), signedIn.trim())
      const drove = await driveWindow(at, [], [
        { ...BOOT, mark: 'landing' },
        inChat('say hello\r'),
        { awaitText: 'answers from the stand-in', awaitSettleTicks: 4, data: '\x1b[1;2D', mark: 'first-session' },
        { awaitText: '+ new · n', awaitSettleTicks: 4, data: 'n' },
        { awaitText: 'Type a prompt, or / for commands', awaitPattern: 'ready · GPT-', awaitSettleTicks: 4, data: '', mark: 'second-session' },
      ])
      const landing = drove.frame('landing')
      const first = drove.frame('first-session')
      const second = drove.frame('second-session')
      const turnAt = wire.findIndex(event => event.kind === 'turn')
      const readsAfterTurn = turnAt < 0 ? [] : wire.slice(turnAt + 1).filter(event => event.kind === 'list')
      check('the drive reached every state', drove.reached, drove.reach)
      check('the first session is born on the model that leads the account\'s list', /Model GPT-5\.6 Sol/.test(landing) && first.includes('gpt-5.6-sol answers from the stand-in'), flat(landing).slice(-300))
      check('starting a new session asks the provider for its list again', readsAfterTurn.length >= 1 && readsAfterTurn[0]!.leader === 'gpt-6-astra', `list reads after the turn: ${readsAfterTurn.length}; wire ${JSON.stringify(wire)}`)
      check('the new session is born on the model that leads the list now', /ready · GPT-6 Astra/.test(second) && !/ready · GPT-5\.6 Sol/.test(second), flat(second).slice(-420))
    },
  },
}

const named = process.argv.slice(2).filter(word => word in CLAIMS)
const names = Object.keys(CLAIMS).filter(name => named.length === 0 || named.includes(name))
let checks = 0
let failures = 0
try {
  const proven = await atATime(CLAIMS_AT_ONCE, names, async name => {
    const { hint, prove } = CLAIMS[name]!
    const lines: string[] = []
    const check: Check = (label, ok, detail = '') => {
      checks++
      if (!ok) failures++
      lines.push(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${hint}; rerun with --frames <dir> and read the frames${detail ? ` | ${detail}` : ''}`}`)
    }
    await prove(check).catch((error: unknown) => check('the drive ran to its end', false, error instanceof Error ? error.message : String(error)))
    return [name, ...lines].join('\n')
  })
  console.log(proven.join('\n'))
} finally {
  closeStandInProviders()
}
console.log(`\n${names.length} claims, ${checks} checks, ${failures} failures${failures === 0 ? '' : `; worlds kept at ${windowHomes().join(' ')}`}`)
if (failures === 0) dropWindowHomes()
process.exit(failures === 0 && names.length > 0 ? 0 : 1)
