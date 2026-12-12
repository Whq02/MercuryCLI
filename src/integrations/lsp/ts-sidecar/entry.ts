import { registerSyncExit } from '../../../platform/processes/syncExit.js'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { parentPort, Worker, workerData } from 'node:worker_threads'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'
import { languageServerEnv } from '../../../platform/processes/subprocessEnv.js'
import { loadTypescript, runTsLspSidecar } from './sidecar.js'
import { readProjectUses, type ProjectUseInput, type ProjectUseReport } from './sidecar/requests/navigation.js'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'

const PROJECT_READ = '--project-uses'

async function readProjects(input: ProjectUseInput, signal: AbortSignal): Promise<ProjectUseReport[]> {
  const child = fork(process.argv[1]!, ['--lsp-ts-sidecar', PROJECT_READ], {
    execPath: process.execPath,
    execArgv: [],
    cwd: input.root,
    env: languageServerEnv(),
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true,
  })
  const reports = new Map<string, ProjectUseReport>()
  let reason = 'the reader exited without an answer'
  const kill = (): void => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  const abort = (): void => { reason = 'cancelled'; kill() }
  const timer = startTimeout(() => { reason = 'time limit'; kill() }, 8_000)
  const unregisterExit = registerSyncExit(kill)
  signal.addEventListener('abort', abort, { once: true })
  try {
    await new Promise<void>(resolve => {
      child.on('message', (report: ProjectUseReport) => reports.set(report.config, report))
      child.once('error', error => { reason = error.message; kill() })
      child.once('close', () => resolve())
      child.send(input)
    })
    return input.configs.map(config => reports.get(config) ?? { config, status: 'not read', reason, uses: [] })
  } finally {
    stopTimeout(timer)
    signal.removeEventListener('abort', abort)
    unregisterExit()
    kill()
  }
}

async function answerOnce(): Promise<never> {
  if (parentPort) {
    const input: ProjectUseInput = workerData
    const ts = loadTypescript(input.typescriptPath)
    for (const config of input.configs) parentPort.postMessage(readProjectUses(ts, input, config))
    process.exit(0)
  }
  if (!process.send || !process.connected) process.exit(1)
  process.once('disconnect', () => process.kill(process.pid, 'SIGKILL'))
  const input = await new Promise<ProjectUseInput>(resolve => process.once('message', resolve))
  const worker = new Worker(process.argv[1]!, { argv: ['--lsp-ts-sidecar', PROJECT_READ], workerData: input })
  const sent: Promise<void>[] = []
  worker.on('message', (report: ProjectUseReport) => {
    sent.push(new Promise<void>(resolve => process.send!(report, error => {
      if (error) process.exit(1)
      resolve()
    })))
  })
  const [code] = await once(worker, 'exit')
  await Promise.all(sent)
  process.exit(code)
}

export async function runLspSidecarEntry(): Promise<never> {
  if (process.argv[3] === PROJECT_READ) return answerOnce()
  const debug =
    flagEnv('MERCURY_LSP_DEBUG') === '1' || flagEnv('MERCURY_LSP_DEBUG') === 'true'
  const code = await runTsLspSidecar(process.stdin, process.stdout, {
    readProjects,
    log: debug ? line => process.stderr.write(`[mercury-ts] ${line}\n`) : undefined,
  })
  process.exit(code)
}

const directArg = (process.argv[1] ?? '').replaceAll('\\', '/')
if (
  directArg.endsWith('ts-sidecar/entry.ts') ||
  directArg.endsWith('ts-sidecar/entry.js')
) {
  void runLspSidecarEntry()
}
