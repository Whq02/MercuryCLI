import { fork } from 'node:child_process'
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
  process.once('exit', kill)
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
    process.removeListener('exit', kill)
    kill()
  }
}

async function answerOnce(): Promise<never> {
  if (!process.send) process.exit(1)
  const input = await new Promise<ProjectUseInput>(resolve => process.once('message', resolve))
  const ts = loadTypescript(input.typescriptPath)
  for (const config of input.configs) {
    const report = readProjectUses(ts, input, config)
    await new Promise<void>((resolve, reject) => process.send!(report, error => error ? reject(error) : resolve()))
  }
  process.exit(0)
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
