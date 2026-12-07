import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { LineReader, type Frame } from '../lib/rows.ts'
import { agyExemptGeneration } from '../../src/platform/environment/agyRunGeneration.ts'
import { agySuspension, liftAgySuspension, noteAgyFailure } from '../../src/integrations/antigravity/agyFailures.ts'
import { buildConcourseWorkerSpec } from '../../src/daemon/concourse-workers/spec.ts'
import { buildRunnerInvocation } from '../../src/daemon/runner-link/headlessRun.ts'
import { sentBy, readStandInLog, type Road } from './standIn.ts'

export async function suspensionRows(road: Road, dist: string, env: NodeJS.ProcessEnv, cwd: string): Promise<void> {
  const config = join(road.scratch, 'shared-config')
  mkdirSync(config, { recursive: true })
  const old = agyExemptGeneration()
  const racing = await Promise.all(['writer A', 'writer B'].map(async text => {
    await noteAgyFailure({ kind: 'suspended', text })
    return agySuspension()?.text
  }))
  road.t.check('two writers in one generation keep the first published stop and its words', !!racing[0] && racing[0] === racing[1] && agySuspension()?.text === racing[0], JSON.stringify(racing))
  liftAgySuspension()
  const freshGeneration = agyExemptGeneration()
  const views = [old, freshGeneration].map(generation => {
    const spec = buildConcourseWorkerSpec({ agyGeneration: generation, runnerId: 'probe', sessionId: randomUUID(), workspaceId: cwd, modelKey: 'agy', effort: 'high' })
    const child = spawnSync(process.execPath, ['-e', `const { agySuspension } = await import(${JSON.stringify(new URL('../../src/integrations/antigravity/agyFailures.ts', import.meta.url).href)}); console.log(JSON.stringify(agySuspension()?.text ?? null))`], {
      env: buildRunnerInvocation(spec).env, encoding: 'utf8', timeout: 10_000,
    })
    return child.status === 0 ? child.stdout.trim() : child.stderr
  })
  road.t.check('the same daemon gives an old owner and a fresh owner different suspension views in their own runner children',
    views[0] === JSON.stringify(racing[0]) && views[1] === 'null', JSON.stringify(views))
  const owners = new Set<() => Promise<void>>()
  const boot = (id: string, log: string, scenario = 'turn', resume = false, inherited: NodeJS.ProcessEnv = {}) => {
    const c = spawn(road.node, [dist, 'run', '--format', 'rows', '--input', 'rows', '--model', 'agy', resume ? '--resume' : '--session-id', id], {
      cwd, env: { ...env, MERCURY_CONFIG_DIR: config, STANDIN_AGY_SCENARIO: scenario, STANDIN_AGY_LOG: log, ...inherited }, stdio: ['pipe', 'pipe', 'pipe'],
    })
    const parser = new LineReader()
    let frames: Frame[] = [], stderr = ''
    let changed = (): void => {}
    c.stdout.on('data', chunk => { frames.push(...parser.feed(chunk)); changed() })
    c.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-1200) })
    const exit = new Promise<void>(resolve => c.once('close', () => { resolve(); changed() }))
    const done = async (): Promise<void> => {
      c.stdin.end()
      const timer = setTimeout(() => c.kill('SIGKILL'), 5000)
      try { await exit } finally { clearTimeout(timer); owners.delete(done) }
    }
    owners.add(done)
    return { done, turn: async (words: string) => {
      frames = []
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no rows outcome: ${stderr}`)), 30_000)
        changed = () => {
          if (frames.some(f => f.type === 'outcome')) { clearTimeout(timer); resolve() }
          else if (c.exitCode !== null || c.signalCode !== null) { clearTimeout(timer); reject(new Error(`runner exited ${c.exitCode}: ${stderr}; rows ${JSON.stringify(frames).slice(-600)}`)) }
        }
        c.stdin.write(JSON.stringify({ type: 'prompt', content: words }) + '\n')
        changed()
      })
      changed = () => {}
      return frames
    } }
  }
  const completed = (frames: Frame[]) => frames.some(f => f.type === 'outcome' && f.status === 'completed')
  const stopped = (frames: Frame[]) => !completed(frames) && JSON.stringify(frames).includes('disabled')
  const count = (log: string) => sentBy(readStandInLog(log), 'session/prompt').length
  const transcripts = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? transcripts(join(dir, e.name)) : [join(dir, e.name)])
  try {
    const aId = randomUUID(), bId = randomUUID(), aLog = road.nextLog('existing-a'), bLog = road.nextLog('existing-b')
    const a = boot(aId, aLog, 'turn,suspended-text,turn'), b = boot(bId, bLog)
    const [first, second] = await Promise.all([a.turn('FIRST independent session'), b.turn('SECOND independent session')])
    road.t.check('independent headless runs both complete their first turn', completed(first) && completed(second))
    road.t.check('the first run receives the suspension from its stand-in', stopped(await a.turn('raise fixture suspension')))
    const nB = count(bLog)
    road.t.check('the other existing process is stopped before sending another ACP prompt', stopped(await b.turn('existing peer')) && count(bLog) === nB)
    const record = join(config, 'antigravity', 'suspension.json'), offer = join(config, 'antigravity', 'offer.json')
    road.t.check('the shared suspension and offer are complete records', existsSync(record) && JSON.parse(readFileSync(record, 'utf8')).kind === 'suspended' && existsSync(offer) && Array.isArray(JSON.parse(readFileSync(offer, 'utf8')).models))
    road.t.check('each running session has its own transcript', [[aId, 'FIRST independent session'], [bId, 'SECOND independent session']].every(([id, words]) => transcripts(config).some(p => basename(p) === `${id}.jsonl` && readFileSync(p, 'utf8').includes(words!))))
    await b.done()
    const inheritedLog = road.nextLog('inherited-stop')
    const child = boot(randomUUID(), inheritedLog, 'turn', false, { MERCURY_ENTRYPOINT: 'cli' })
    road.t.check('a child of the original run keeps the stop', stopped(await child.turn('inherited stop')) && count(inheritedLog) === 0)
    await child.done()
    const fresh = boot(bId, bLog, 'turn,suspended-text', true)
    road.t.check('a fresh top-level start may use agy again', completed(await fresh.turn('new top-level start')) && count(bLog) === nB + 1)
    const nA = count(aLog)
    road.t.check('the still-running original owner remains stopped after that fresh start', stopped(await a.turn('old owner after peer restarted')) && count(aLog) === nA)
    road.t.check('the fresh run can receive a new suspension generation', stopped(await fresh.turn('second suspension')))
    const previous = count(bLog)
    road.t.check('the fresh run cannot send a prompt after the new suspension', stopped(await fresh.turn('after second suspension')) && count(bLog) === previous)
  } finally {
    await Promise.all([...owners].map(done => done()))
  }
}
