import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readDistCliText } from '../lib/copyDistChunks.ts'
import { bootLead, closeWorld, DIST, findFiles, makeWorld } from './crew-world.ts'

const bundle = readDistCliText(dirname(DIST))
assert(!bundle.includes('CREATE TABLE IF NOT EXISTS deliveries'), 'the boot bundle must not contain the board store')
assert(!bundle.includes('This seat is paused. A post cannot resume it.'), 'the boot bundle must not contain the board implementation')
const SHOWN = 'Crew chat messages shown for this session.'
const KEY_OFF = 'Crew chat messages are off in /config (the Swarm row); turn it on to show them.'
for (const mode of ['cold', 'setting', 'default', 'refused', 'on'] as const) {
  const setting = mode === 'default' ? undefined : mode === 'setting' || mode === 'on'
  const state = setting === false ? KEY_OFF : SHOWN
  const posts = mode === 'on'
  const world = await makeWorld(`swarm-${mode}`, posts ? [
    { kind: 'tool_use', name: 'CrewBoard', input: { op: 'post', clientOpId: 'built-lead', kind: 'ask', text: 'Which lane has the parser?', taskId: 'parser' } },
    { kind: 'text', text: 'Board request finished.' },
  ] : [{ kind: 'text', text: 'Plain request finished.' }])
  const settings = join(world.config, 'settings.json')
  const prior = existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) : {}
  writeFileSync(settings, JSON.stringify({ ...prior, ...(setting === undefined ? {} : { swarm: { enabled: setting } }) }))
  const loads = join(world.dir, 'loads.txt')
  const hook = join(world.dir, 'loads.mjs')
  writeFileSync(hook, `import { registerHooks } from 'node:module'; import { appendFileSync } from 'node:fs'; registerHooks({ load(url, context, next) { if (url.includes('crew-board.mjs')) appendFileSync(${JSON.stringify(loads)}, url + '\\n'); return next(url, context); } });`)
  world.env.NODE_OPTIONS = `--import ${pathToFileURL(hook).href}`
  const session = bootLead(world, [], [posts ? 'CrewBoard' : 'Read'])
  try {
    session.submit('Check the wave.')
    await session.waitFor('the built session answered', () => session.stdout().includes(posts ? 'Board request finished.' : 'Plain request finished.'))
    assert.equal(findFiles(world.config, 'board.sqlite').length, posts ? 1 : 0, `${mode}: a turn that makes no post and launches no seat must not create a board (swarmStore in src/crew/board/seam.ts opens it on first use)`)
    const beforeStatus = session.stdout().length
    session.submit('/swarm')
    await session.waitFor('headless swarm still answers its state', () => session.stdout().slice(beforeStatus).includes(state))
    assert(!session.stdout().includes('interactive in this form'), session.stdout())
    assert.equal(findFiles(world.config, 'board.sqlite').length, posts ? 1 : 0, `${mode}: asking /swarm for its state must not create a board (runSwarmCommand in src/commands/swarm/swarm.ts)`)
    if (mode === 'refused') {
      const beforeOn = session.stdout().length
      session.submit('/swarm on')
      await session.waitFor('/swarm on answered with the setting off', () => session.stdout().slice(beforeOn).includes(KEY_OFF))
      assert.equal(findFiles(world.config, 'board.sqlite').length, 0, 'refused: /swarm on with the setting off names /config and opens no board')
    }
    assert.equal(await session.end(), 0, session.stderr())
    const loaded = existsSync(loads) ? readFileSync(loads, 'utf8') : ''
    assert(loaded.includes('crew-board.mjs'), `${mode}: every session's tool list holds CrewBoard, so crew-board.mjs is loaded beside the bundle whatever the switch says (swarmTools in src/crew/board/seam.ts): ${loaded}`)
    const requests = world.fixture.messageRequests()
    if (posts) {
      assert(requests.some(r => r.raw.includes('built-lead')), 'the lead\'s CrewBoard post did not reach the fixture model')
      assert(session.stdout().includes('eventId'), session.stdout().slice(-3000))
    }
    assert(requests.some(r => r.raw.includes('"name":"CrewBoard"')), `${mode}: the lead's request must hold CrewBoard whatever the switch says (swarmTools in src/crew/board/seam.ts)`)
    console.log(`PASS built session ${mode}: ${posts ? 'the post made the board' : 'no board file'}; /swarm answers "${state}"`)
  } finally {
    await session.terminate()
    await closeWorld(world)
  }
}
console.log('Built board lazy-load checks passed')
