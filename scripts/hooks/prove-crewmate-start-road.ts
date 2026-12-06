import assert from 'node:assert/strict'
import { readFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { quote, runDoor, say, sceneRoot } from './lib/runDoor.ts'

const BRIEF = 'say done'
const NOTE = 'count the violet beans'
type Part = { type?: string; text?: string }
type Item = { role?: string; content?: unknown }
const textsOf = (content: unknown): string[] => (typeof content === 'string' ? [content] : Array.isArray(content) ? (content as Part[]).filter(part => part.type === 'text' && typeof part.text === 'string').map(part => part.text as string) : [])
const userTexts = (body: unknown): string[] => ((body as { messages?: Item[] } | undefined)?.messages ?? []).filter(item => item.role === 'user').flatMap(item => textsOf(item.content))
const framed = (text: string): boolean => text.trimStart().startsWith('<system-reminder>') && text.trimEnd().endsWith('</system-reminder>')

for (const background of [false, true]) {
  const paths = sceneRoot('hook-crewmate-start-')
  const events = join(paths.root, 'events.jsonl')
  try {
    const result = await runDoor(paths, {
      args: ['--mode', 'sovereign'],
      turns: [
        { kind: 'tool_use', name: 'Crewmate', id: 'start-helper', input: { description: 'quick helper', prompt: BRIEF, crewmate_type: 'mercury-crew', run_in_background: background } },
        { kind: 'text', text: 'helper done' },
        { kind: 'text', text: 'parent done' },
        { kind: 'text', text: 'all done' },
      ],
      hooks: {
        'crewmate.start': [{ name: 'start', run: `cat >> ${quote(events)}; echo >> ${quote(events)}; ${say({ context: NOTE })}` }],
        'crewmate.end': [{ name: 'end', run: `cat >> ${quote(events)}; echo >> ${quote(events)}` }],
      },
    })
    assert.equal(result.code, 0, result.stderr)
    const captured = existsSync(events) ? readFileSync(events, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
    assert.deepEqual(captured.map(row => row.event), ['crewmate.start', 'crewmate.end'], `background=${background}`)
    assert.equal(captured[0].prompt, BRIEF)
    assert.ok(captured[0].crewmate_id, `crewmate.start payload missing crewmate_id (background=${background}, keys=${Object.keys(captured[0] ?? {}).join(',')}); check crewmate hook payload`)
    const told = result.wire.find(request => JSON.stringify(request.body).includes(NOTE))
    assert.ok(told !== undefined, `crewmate.start hook context missing from wire requests (background=${background}, count=${result.wire.length}); check hook context injection`)
    const parts = userTexts(told.body)
    const carrying = parts.filter(text => text.includes(NOTE))
    assert.ok(carrying.every(framed), `the crewmate.start hook context must reach the crewmate only inside <system-reminder> (background=${background}, ${JSON.stringify(carrying.map(text => text.slice(0, 90)))}); wrap it where it is written, prepareCrewmateRun in src/tools/crewmate/run/prepare.ts, with wrapInSystemReminder (src/engine/message-shapes/text.ts)`)
    assert.ok(parts.filter(text => text.includes(BRIEF)).length === 1 && parts.some(text => text.trim() === BRIEF), `the brief the crewmate was launched with must stand in a text part of its own, with nothing of the hook's note in it (background=${background}, ${JSON.stringify(parts.map(text => text.slice(0, 90)))}); the rows are laid in prepareCrewmateRun in src/tools/crewmate/run/prepare.ts and joined in mergeUserMessages (src/engine/messages/merge.ts)`)
    console.log(`PASS crewmate start/end and returned context, background=${background}`)
  } finally {
    rmSync(paths.root, { recursive: true, force: true })
  }
}
