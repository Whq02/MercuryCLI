#!/usr/bin/env bun
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { handoffTurn, type FixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'

const LEAD_MODEL = 'claude-fable-5-1'
const ASK = 'Send the three crewmates.'
const VERIFY_LINE = 'Use memory, documentation and crewmate reports as context. Verify their material claims when accuracy or currency matters.'
const BLANKET_TRUST = "The agent's outputs should generally be trusted"
const CODE_MODE_HEAD = '# Code mode\n\nThis session is in code mode.'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)}`}`)
}

type Sent = { model?: string; system?: unknown; tools?: Array<{ name?: string; description?: string }> }
const turns: ScriptedTurn[] = [
  { kind: 'tool_use', id: 'load-crewmate', name: 'ToolSearch', input: { query: 'select:Crewmate' } },
  {
    kind: 'stream',
    blocks: [],
    gapMs: 0,
    whenBody: 'load-crewmate',
    tools: [
      { id: 'crew-inherit', name: 'Crewmate', input: { description: 'inherit the model', prompt: 'INHERIT-BRIEF: say done.', model: 'inherit' } },
      { id: 'crew-haiku', name: 'Crewmate', input: { description: 'run on haiku', prompt: 'HAIKU-BRIEF: say done.', model: 'haiku' } },
      { id: 'crew-scout', name: 'Crewmate', input: { description: 'scout the repository', prompt: 'SCOUT-BRIEF: say done.', crewmate_type: 'mercury-scout' } },
    ],
  },
  { kind: 'text', text: 'done', whenSaid: 'INHERIT-BRIEF' },
  { kind: 'text', text: 'done', whenSaid: 'HAIKU-BRIEF' },
  { kind: 'text', text: 'done', whenSaid: 'SCOUT-BRIEF' },
  { kind: 'text', text: 'The three are back.', whenBody: 'crew-scout' },
  handoffTurn(),
]
const sentWith = (api: FixtureApi, words: string): Sent | undefined => api.messageRequests().find(request => !request.path.includes('count_tokens') && (request.raw ?? '').includes(words))?.body as Sent | undefined

try {
  await withFixtureRunner(
    turns,
    async (runner, api) => {
      await runner.prompt('/codemode')
      await runner.waitFor('the session is put in code mode', row => row.type === 'outcome' && row.turn === 1, 60_000)
      await runner.prompt(ASK)
      await runner.waitFor('the three crewmates report back', row => row.type === 'outcome' && row.turn === 2, 60_000)
      const lead = sentWith(api, ASK)
      const description = api.messageRequests().flatMap(request => (request.body as Sent | null)?.tools ?? []).find(tool => tool.name === 'Crewmate')?.description ?? ''
      const roster = description.split('Agents, by crewmate_type:\n')[1]?.split('\n\n')[0]?.split('\n').filter(line => line.startsWith('- ')) ?? []
      check('the Crewmate tool offers the built-in roster, mercury-crew and mercury-scout, and no other agent', roster.length === 2 && roster[0]!.startsWith('- mercury-crew: ') && roster[1]!.startsWith('- mercury-scout: '), JSON.stringify(roster))
      check("…and mercury-crew is offered as Mercury's crew agent, the default for delegated work", roster[0]?.includes("Mercury's crew agent, the default for delegated work") === true, roster[0] ?? '')
      const system = JSON.stringify(lead?.system ?? '')
      check('the lead is told to verify what memory, documents and crewmate reports claim', system.includes(VERIFY_LINE), system.slice(0, 300))
      check('…and is never told to trust a crewmate report as a matter of course', !system.includes(BLANKET_TRUST), system.slice(0, 300))
      check('a crewmate asked for model inherit runs on the lead\'s model', sentWith(api, 'INHERIT-BRIEF')?.model === lead?.model, `${sentWith(api, 'INHERIT-BRIEF')?.model} vs ${lead?.model}`)
      check('a crewmate asked for haiku runs on the haiku row', /haiku/i.test(sentWith(api, 'HAIKU-BRIEF')?.model ?? ''), String(sentWith(api, 'HAIKU-BRIEF')?.model))
      check("a mercury-scout crewmate is told it is Mercury's repository scout", JSON.stringify(sentWith(api, 'SCOUT-BRIEF')?.system ?? '').includes("You are Mercury's repository scout"), JSON.stringify(sentWith(api, 'SCOUT-BRIEF')?.system ?? '').slice(0, 300))
      const told = (words: string): number => {
        const sent = sentWith(api, words)
        const blocks = Array.isArray(sent?.system) ? sent.system as Array<{ text?: string }> : []
        return blocks.map(block => block.text ?? '').join('\n').split(CODE_MODE_HEAD).length - 1
      }
      const offered = (words: string): boolean => sentWith(api, words)?.tools?.some(tool => tool.name === 'Eval') === true
      check('a crewmate of a session in code mode carries the code-mode words in its own first request, once', told('INHERIT-BRIEF') === 1 && told('HAIKU-BRIEF') === 1 && told(ASK) === 1, `lead ${told(ASK)} · inherit ${told('INHERIT-BRIEF')} · haiku ${told('HAIKU-BRIEF')} — prepareCrewmateRun in src/tools/crewmate/run/prepare.ts adds CODE_MODE_WORDS when codeModeOfSession() is true`)
      check('…and a crewmate is told them only when it is offered Eval', told('SCOUT-BRIEF') === (offered('SCOUT-BRIEF') ? 1 : 0) && offered('INHERIT-BRIEF'), `scout told ${told('SCOUT-BRIEF')} · scout offered Eval ${offered('SCOUT-BRIEF')} · crew offered Eval ${offered('INHERIT-BRIEF')} — prepareCrewmateRun in src/tools/crewmate/run/prepare.ts`)
    },
    { model: LEAD_MODEL, argv: ['--allowed-tools', 'Crewmate'] },
  )
} catch (error) {
  check('the lead and its crewmates ran to their end', false, String(error))
}
console.log(`crew roster and models: ${failures} failed`)
process.exit(failures ? 1 : 0)
