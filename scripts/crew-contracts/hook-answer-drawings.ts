#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { bootLead, closeWorld, LEAD_MODEL, makeWorld } from '../crew/crew-world.ts'

const OUT = process.argv[2]
if (OUT === undefined || OUT.startsWith('--')) {
  console.error('usage: bun scripts/crew-contracts/hook-answer-drawings.ts <out.json> [--dist <a built mercury.mjs>]')
  process.exit(2)
}

const EVENTS = ['turn.answer', 'turn.end', 'crewmate.end'] as const
type Fired = { answer?: string; again?: boolean; status?: string }
type Scene = { key: string; input: Record<string, unknown>; child: Array<Record<string, unknown>> }

const PROSE = '\n  PROSE-ONE first line\n\nthird line — ünïcode ✓ "quoted" \\ back\n  '
const refused = (words: string): Record<string, unknown> => ({ kind: 'error', status: 429, errorType: 'rate_limit_error', message: words, headers: { 'x-should-retry': 'false' } })
const reads = (id: string, words: string): Record<string, unknown> => ({ kind: 'tool_use', name: 'Read', id, input: { file_path: 'README.md' }, preText: words })
const SCENES: Scene[] = [
  { key: 'prose', input: {}, child: [{ kind: 'text', text: PROSE }] },
  { key: 'prose-toolless', input: { crewmate_type: 'plain-talker' }, child: [{ kind: 'text', text: PROSE }] },
  { key: 'narration-then-prose', input: {}, child: [reads('h7-narrated-read', 'NARRATED-BEFORE-THE-TOOL'), { kind: 'text', text: 'NARRATED-FINAL-PROSE' }] },
  { key: 'split', input: {}, child: [{ kind: 'stream', blocks: [{ type: 'text', deltas: ['SPLIT-PART-ONE'] }, { type: 'text', deltas: ['SPLIT-PART-TWO'] }], gapMs: 1 }] },
  { key: 'error-alone', input: { crewmate_type: 'plain-talker' }, child: [refused('ERROR-ALONE-REQUEST-REFUSED')] },
  { key: 'error-after-narration', input: {}, child: [reads('h7-error-read', 'ERROR-NARRATED-BEFORE-THE-TOOL'), refused('ERROR-SECOND-REQUEST-REFUSED')] },
]
const openingOf = (scene: Scene): string => `H7-${scene.key}-child-brief`
const parentOf = (scene: Scene): string => `H7-${scene.key}-parent-ask`
const sawOf = (scene: Scene): string => `H7-PARENT-SAW-${scene.key}`

const world = await makeWorld(
  'hook-answer-drawings',
  [
    ...SCENES.flatMap(scene => [
      ...[...scene.child, ...Array.from({ length: 4 }, () => ({ kind: 'text', text: `H7-${scene.key}-EXTRA-TURN` }))].map(turn => ({ ...turn, whenSaid: openingOf(scene) }) as ScriptedTurn),
      { kind: 'tool_use' as const, name: 'Crewmate', id: `h7-${scene.key}-launch`, input: { description: `${scene.key} helper`, prompt: openingOf(scene), ...scene.input }, whenSaid: parentOf(scene), model: LEAD_MODEL },
      { kind: 'text' as const, text: sawOf(scene), whenSaid: parentOf(scene), model: LEAD_MODEL },
    ]),
    ...Array.from({ length: 8 }, () => ({ kind: 'text' as const, text: 'H7-FIXTURE-SPARE-TURN' })),
  ],
  { repairAsks: 'script' },
)
const log = join(world.dir, 'hooks.jsonl')
mkdirSync(join(world.project, '.mercury', 'agents'), { recursive: true })
writeFileSync(join(world.project, '.mercury', 'agents', 'plain-talker.md'), '---\nname: plain-talker\ndescription: A helper with no tools, which answers in prose\ntools: []\n---\nYou answer in prose.\n')
writeFileSync(join(world.config, 'settings.json'), JSON.stringify({ events: { hooks: Object.fromEntries(EVENTS.map(event => [event, [{ name: `${event} log`, run: `payload="$(cat)"; printf '%s\\n' "$payload" >> '${log}'` }]])) } }))

const projects = join(world.config, 'projects')
const agentIdOf = (scene: Scene): string => {
  for (const file of existsSync(projects) ? (readdirSync(projects, { recursive: true }) as string[]) : []) {
    const match = /agent-(a[0-9a-z-]+)\.jsonl$/.exec(file)
    if (match && readFileSync(join(projects, file), 'utf8').includes(openingOf(scene))) return match[1]!
  }
  return ''
}
type Payload = { event?: string; crewmate_id?: string; crewmate_transcript_path?: string; answer?: string; again?: boolean; status?: string }
const firedBy = (agentId: string): Payload[] =>
  (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [])
    .map(line => JSON.parse(line) as Payload)
    .filter(payload => agentId !== '' && (payload.crewmate_id === agentId || String(payload.crewmate_transcript_path ?? '').endsWith(`agent-${agentId}.jsonl`)))

const scenes: Record<string, Record<string, Fired[]>> = {}
const session = bootLead(world, ['--sovereign', '--session-id', randomUUID()], ['Crewmate', 'Read'])
let failed: string | undefined
try {
  for (const scene of SCENES) {
    session.submit(parentOf(scene))
    await session.waitFor(`the lead saw the ${scene.key} helper`, () => session.stdout().includes(sawOf(scene)))
    await session.waitFor(`crewmate.end fired for the ${scene.key} helper`, () => firedBy(agentIdOf(scene)).some(payload => payload.event === 'crewmate.end'), 20_000)
    const fired = firedBy(agentIdOf(scene))
    scenes[scene.key] = Object.fromEntries(
      EVENTS.map(event => [
        event,
        fired
          .filter(payload => payload.event === event)
          .map(payload => ({ ...(payload.answer !== undefined ? { answer: payload.answer } : {}), ...(payload.again !== undefined ? { again: payload.again } : {}), ...(payload.status !== undefined ? { status: payload.status } : {}) })),
      ]),
    )
  }
} catch (error) {
  failed = String(error)
} finally {
  await session.end()
  await closeWorld(world)
}
writeFileSync(OUT, `${JSON.stringify({ scenes }, null, 1)}\n`)
if (failed !== undefined) {
  console.error(failed)
  process.exit(1)
}
process.exit(0)
