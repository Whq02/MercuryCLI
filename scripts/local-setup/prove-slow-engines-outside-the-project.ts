#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { startEngine, stopEngine } from '../../src/models/local-engine/serve.ts'
import type { GgufFitOption } from '../../src/models/local-setup/ggufFit.ts'
import type { GgufChoice, GgufModel } from '../../src/models/local-setup/ggufModels.ts'
import { ggufServerPlan, startGgufServer, stopGgufServer } from '../../src/models/local-setup/ggufServer.ts'
import { readRecord } from '../../src/tools/engines/project-services/serviceManager.ts'
import { standInMachineEnv, writeLlamaServerStandIn } from '../lib/localFitFixture.ts'
import { folderOfProcess } from '../lib/processFolder.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

const HINT = 'an engine that outlives its session starts in the folder Mercury keeps its record and log in, and names the project it serves in its spec (engineServiceSpec in src/models/local-engine/serve.ts, ggufServerPlan in src/models/local-setup/ggufServer.ts, projectOfService in src/tools/engines/project-services/contracts.ts)'
const MIB = 1024 ** 2
const GIB = 1024 ** 3
const WINDOW = 4096
const ENGINE_REPO = 'unsloth/Qwen3.5-2B-GGUF'
const ENGINE_WINDOW = 32_768

const STAND_IN = `import { createServer } from 'node:http'
const args = process.argv.slice(2)
const after = flag => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
const name = after('--alias') ?? after('--name') ?? 'stand-in'
const window = Number(after('--ctx-size') ?? after('--context') ?? 0)
createServer((request, response) => {
  const says = body => {
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(body))
  }
  if (request.url === '/health') return says({ status: 'ok' })
  if (request.url === '/v1/models') return says({ object: 'list', data: [{ id: name, object: 'model' }] })
  if (request.url === '/props') return says({ default_generation_settings: { n_ctx: window } })
  response.statusCode = 404
  response.end()
}).listen(Number(after('--port')), '127.0.0.1')
`

let failures = 0
function check(label: string, ok: boolean, detail: unknown = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)} — ${HINT}`}`)
}

const alive = (pid: number | null | undefined): boolean => {
  if (pid === null || pid === undefined) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function freePort(): Promise<number> {
  return new Promise((found, refused) => {
    const probe = createServer()
    probe.once('error', refused)
    probe.listen(0, '127.0.0.1', () => {
      const at = probe.address()
      probe.close(() => (typeof at === 'object' && at !== null ? found(at.port) : refused(new Error('no port was given'))))
    })
  })
}

const answers = async (port: number): Promise<boolean> => (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).catch(() => null))?.status === 200

function moved(folder: string): string {
  try {
    renameSync(folder, `${folder}-moved`)
    return existsSync(`${folder}-moved`) && !existsSync(folder) ? '' : 'the folder is still there'
  } catch (error) {
    return String(error)
  }
}

function standing(project: string, service: string): { pid: number | null; outside: boolean; detail: unknown } {
  const record = readRecord(project, service)
  const pid = record?.pid ?? null
  const folder = pid === null ? 'no process' : folderOfProcess(pid)
  const own = record === null ? 'no record' : realpathSync(dirname(record.logFile))
  return { pid, outside: folder === null || folder === own, detail: { folder, project, own } }
}

Object.assign(process.env, standInMachineEnv({ kind: 'cpu', platform: process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux', ramGib: 64, freeRamGib: 48 }))
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'engines-outside-')))
const script = join(scratch, 'stand-in-server.mjs')
const bin = join(scratch, 'bin')
mkdirSync(bin)
writeFileSync(script, STAND_IN)
writeLlamaServerStandIn(bin, script)
const pids: number[] = []
try {
  console.log('§1 the llama.cpp server Mercury starts for a model on this machine')
  const project = join(scratch, 'one', 'project')
  const models = join(scratch, 'models')
  for (const folder of [project, models]) mkdirSync(folder, { recursive: true })
  const model = { recipe: { id: 'stand-in', label: 'Stand-in · Q4_K_M', model: 'stand-in/model', weightFile: 'stand-in-Q4_K_M.gguf' }, folder: models, words: '' } as unknown as GgufModel
  const option: GgufFitOption = { window: WINDOW, cache: 'f16', draft: false, projector: 'cpu', ubatch: 352, depth: 1, needBytes: 64 * MIB, takesBytes: 64 * MIB, limitBytes: 8 * GIB, fits: true }
  const choice: GgufChoice = { kind: 'derived', option }
  const port = await freePort()
  const seam = { cwd: project, port, engine: { path: join(bin, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'), where: 'named' as const, flags: new Set<string>() }, startWaitMs: 60_000 }
  const plan = await ggufServerPlan(model, models, seam, choice)
  const started = await startGgufServer(model, plan, seam, choice)
  const stands = standing(project, plan.spec.name)
  const server = stands.pid
  if (server !== null) pids.push(server)
  check('it starts for a project and serves the model', alive(server) && (await answers(port)), { server, root: started.root })
  check('it does not stand in the project folder: it stands where Mercury keeps its record and log', stands.outside, stands.detail)
  const refused = moved(project)
  check('the project folder is moved while the model serves, and the server still answers', refused === '' && (await answers(port)), refused)
  await stopGgufServer(started.root)
  check('Mercury still holds it by its project: stopping it ends the process', await untilAsync(() => !alive(server), 15_000, 100), { server })

  console.log('§2 Mercury’s own engine for a session’s model')
  const second = join(scratch, 'two', 'project')
  mkdirSync(second, { recursive: true })
  const servedFile = join(scratch, 'served.json')
  const enginePort = await freePort()
  const io = {
    cwd: second,
    sessionId: 'the proof',
    entry: script,
    machine: { platform: process.platform, ramBytes: 64 * GIB, usableBytes: 48 * GIB, chip: 'stand-in' },
    freeMemoryBytes: async () => 48 * GIB,
    servedFile,
    rememberPort: () => undefined,
    rememberWindow: () => undefined,
    forgetPort: () => undefined,
    startWaitMs: 60_000,
  }
  const served = await startEngine({ repo: ENGINE_REPO, window: ENGINE_WINDOW, port: enginePort }, io)
  pids.push(served.pid)
  check('it starts for a project and serves', alive(served.pid) && (await answers(served.port)), served)
  const engine = standing(second, 'mercury-engine')
  check('it does not stand in the project folder either', engine.outside, engine.detail)
  const held = moved(second)
  check('the project folder is moved while it serves, and it still answers', held === '' && (await answers(served.port)), held)
  await stopEngine(served.name, io)
  check('Mercury still holds it by its project: stopping it ends the process', await untilAsync(() => !alive(served.pid), 15_000, 100), served)
} finally {
  for (const pid of pids) {
    if (!alive(pid)) continue
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      continue
    }
  }
  await untilAsync(() => pids.every(pid => !alive(pid)), 5_000, 100)
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nALL HOLD' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
