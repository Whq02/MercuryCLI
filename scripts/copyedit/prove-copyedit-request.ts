#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { DRAFT, MAC_48, fixtureRow, placeInBank, reporter, scriptedHost } from './fixtures/world.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { check, section, done } = reporter('change the recipe in src/tools/copyedit/engines/local/recipes.ts, the host in src/tools/copyedit/engines/local/host.ts or the result in src/tools/copyedit/CopyeditTool.ts')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const session = await import('../../src/tools/copyedit/session.ts')
const { CopyeditTool } = await import('../../src/tools/copyedit/CopyeditTool.ts')
const { HUMANIZER_RECIPE, GOHUMANIZE_RECIPE } = await import('../../src/tools/copyedit/engines/local/recipes.ts')
const { installCopyeditFile } = await import('../../src/tools/copyedit/engines/local/files.ts')

const GOHUMANIZE_SYSTEM = 'Rewrite the following text so that it reads as if a person wrote it: varied sentence length, concrete wording, natural rhythm, no filler transitions. Keep the meaning, the facts and the order of ideas. Return only the rewritten text.'
const bank = join(proofHome, 'bank')
const humanizer = fixtureRow('fixture-humanizer', HUMANIZER_RECIPE)
const light = fixtureRow('fixture-light', GOHUMANIZE_RECIPE)
for (const row of [humanizer, light]) {
  placeInBank(bank, row)
  await installCopyeditFile(row, { signal: new AbortController().signal, bank })
}
const context = { abortController: new AbortController() } as never
const call = async (text: string): Promise<{ text: string; check: string; told: string; shown: string }> => {
  const result = await CopyeditTool.call({ text }, context, (async () => ({ behavior: 'allow' })) as never, {} as never)
  const block = CopyeditTool.mapToolResultToToolResultBlockParam(result.data, 'toolu_proof')
  const [prose, check] = result.data
  return { text: prose.text, check: check.text, told: typeof block.content === 'string' ? block.content : JSON.stringify(block.content), shown: result.data.map(part => `${part.type}:${part.text}`).join('\n') }
}
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

section('the humanizer: the exact prompt and sampling, on a loopback port that is not the local model\'s')
const NAME_SLIP = 'Merge is a terminal coding harness that makes the work go quicker. It ships 187 suites, and the guide is at https://example.test/docs/start.'
const first = scriptedHost(proofHome, 'humanizer', [`  ${NAME_SLIP}\n`])
session.__pinCopyeditForTest({ rows: [humanizer, light], host: { ...first.io, bank, machine: MAC_48 }, idleMs: 600 })
session.turnCopyeditOn(humanizer.id)
const answered = await call(`\n${DRAFT}  `)
const started = first.captured().find(row => row.started)?.started ?? []
const after = (flag: string): string | undefined => (started.includes(flag) ? started[started.indexOf(flag) + 1] : undefined)
check('the engine was started on demand with the banked file', after('-m') === join(bank, 'fixture--fixture-humanizer', 'fixture-humanizer.gguf'), started.join(' '))
check('it listens on loopback', after('--host') === '127.0.0.1', started.join(' '))
check('its port is not 8080, the local model\'s', after('--port') !== undefined && after('--port') !== '8080' && Number(after('--port')) > 1023, String(after('--port')))
check('one slot holds the whole 8192-token window', after('-c') === '8192' && after('-np') === '1', started.join(' '))
const requests = first.captured().filter(row => row.path !== undefined)
check('one request went to /completion', requests.length === 1 && requests[0]!.path === '/completion', JSON.stringify(requests.map(row => row.path)))
const body = requests[0]?.body ?? {}
const prompt = String(body.prompt ?? '')
check('the prompt carries the trimmed draft', prompt.includes(`\n\n${DRAFT}\n\n`) && !prompt.includes(`${DRAFT}  `))
check('the prompt has the fingerprint cc51d66b4c593fbe', createHash('sha256').update(prompt.replace(DRAFT, 'X')).digest('hex').slice(0, 16) === 'cc51d66b4c593fbe', createHash('sha256').update(prompt.replace(DRAFT, 'X')).digest('hex').slice(0, 16))
check('its sampling: temperature 1.0, top_p 0.95, top_k 0, min_p 0, repeat_penalty 1.0, n_predict 2048', body.temperature === 1 && body.top_p === 0.95 && body.top_k === 0 && body.min_p === 0 && body.repeat_penalty === 1 && body.n_predict === 2048, JSON.stringify({ ...body, prompt: '…' }))
check('nothing else is sent: no stop string, no system prompt', Object.keys(body).sort().join(',') === 'min_p,n_predict,prompt,repeat_penalty,temperature,top_k,top_p', Object.keys(body).sort().join(','))

section('the result: the engine\'s prose, and what to check beside it')
check('the tool returns the engine\'s prose, trimmed', answered.text === NAME_SLIP, answered.text)
check('the name the engine changed is listed', /missing or changed: the name Mercury\.$/.test(answered.check), answered.check)
check('a number and a link that survived are not listed', !answered.check.includes('187') && !answered.check.includes('example.test'), answered.check)
check('the model is handed the prose, marked off from the list', answered.told === `<prose>\n${NAME_SLIP}\n</prose>\n${answered.check}` && !answered.told.includes(DRAFT), answered.told)
check('the screen is handed the prose and the list as two plain texts, with no markup', answered.shown === `text:${NAME_SLIP}\ntext:${answered.check}`, answered.shown)

section('a number or a link that went missing is sampled again once, and the better answer is kept')
const CLEAN = 'Mercury is a terminal coding harness. 187 suites ship with it. Start with the guide: https://example.test/docs/start.'
first.reply(['Mercury is a harness with 190 suites. The guide is on the site.', CLEAN])
const before = first.captured().filter(row => row.path !== undefined).length
const second = await call(DRAFT)
check('two samples were taken', first.captured().filter(row => row.path !== undefined).length - before === 2)
check('the one that kept the number and the link is returned', second.text === CLEAN, JSON.stringify(second))
check('with nothing to check the result says so', /^Nothing to check/.test(second.check) && second.told.endsWith(second.check), second.told)

section('an English draft that comes back in Chinese is sampled again')
first.reply(['这是一段完全用中文写成的改写文本，里面没有英文。', CLEAN])
const mark = first.captured().filter(row => row.path !== undefined).length
const third = await call(DRAFT)
check('the Chinese answer was dropped and the English one returned', third.text === CLEAN && first.captured().filter(row => row.path !== undefined).length - mark === 2, third.text)

section('idle: the engine is stopped, and the next call starts it again')
await pause(2500)
check('the engine was stopped after its idle time', first.captured().some(row => row.stopped === true), JSON.stringify(first.captured().map(row => Object.keys(row)[0])))
first.reply([CLEAN])
const again = await call(DRAFT)
check('the next call starts it again and answers', again.text === CLEAN && first.captured().filter(row => row.started).length === 2)
await session.closeCopyeditEngine()
check('closing the session\'s engine stops it', first.captured().filter(row => row.stopped === true).length === 2)

section('the light humanizer: its chat request, three tries, the one that changed most')
const MOST = 'A terminal harness named Mercury does the dull parts for you. You get 187 suites. The guide lives at https://example.test/docs/start.'
const lightHost = scriptedHost(proofHome, 'light', [DRAFT, DRAFT.replace('powerful, ', ''), MOST])
session.__pinCopyeditForTest({ rows: [humanizer, light], host: { ...lightHost.io, bank, machine: MAC_48 }, idleMs: 60_000 })
session.turnCopyeditOn(light.id)
const lightAnswer = await call(DRAFT)
const lightRequests = lightHost.captured().filter(row => row.path !== undefined)
check('three tries went to /v1/chat/completions', lightRequests.length === 3 && lightRequests.every(row => row.path === '/v1/chat/completions'), JSON.stringify(lightRequests.map(row => row.path)))
const chat = lightRequests[0]?.body ?? {}
const messages = (chat.messages ?? []) as Array<{ role: string; content: string }>
check('the system prompt is the one the model was trained with', messages[0]?.role === 'system' && messages[0].content === GOHUMANIZE_SYSTEM, messages[0]?.content)
check('the draft is the user turn', messages.length === 2 && messages[1]?.role === 'user' && messages[1].content === DRAFT)
check('temperature 0.9, top_p 0.9, 600 tokens, thinking off', chat.temperature === 0.9 && chat.top_p === 0.9 && chat.max_tokens === 600 && (chat.chat_template_kwargs as { enable_thinking?: boolean } | undefined)?.enable_thinking === false, JSON.stringify({ ...chat, messages: '…' }))
check('the try that changed most is kept', lightAnswer.text === MOST, lightAnswer.text)
await session.closeCopyeditEngine()
check('the light engine is stopped at close', lightHost.captured().some(row => row.stopped === true))

done('prove-copyedit-request')
