import { attachCloudAgent, forgetCloudAgent, runCloudAgent } from '../../models/agent-host/local/cloudAgent.js'
import { runCloudCi } from '../../models/hosting/compute/ci.js'
import { readRunnerEvents } from '../../models/hosting/compute/events.js'
import { listRunnerRecords, releaseRunnerRecord } from '../../models/hosting/compute/lease.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import { CLOUD_RUNNER_MODE_DEFAULT, type CloudRunnerMode } from '../../platform/settings/cloudRunnerModes.js'
import { getSettingsForSource } from '../../platform/settings/settings.js'
import { askYesNo } from '../../platform/update-channel/installerUpgrade.js'

export const CLOUD_HELP = `Usage: mercury cloud ci --target <box:NAME|modal:im-ID> [--cap-usd USD] [--shards N] [--parallel N] [--image IMAGE | --runtime bare-ssh] [--cache-volume NAME] [--max-seconds N] [--idle-seconds N] -- COMMAND [ARG …]
       mercury cloud agent --target <box:NAME|modal:im-ID> --model-budget USD [--model MODEL] [--also-model MODEL,…] [--max-calls N] [--cap-usd USD] [--cache-volume NAME] [--max-seconds N] [--idle-seconds N] -- TASK
       mercury cloud ls
       mercury cloud logs <runner> [--from N]
       mercury cloud attach <runner>
       mercury cloud down <runner>

Run a command or an agent on a Linux computer you rent or own, and bring the result back.
  ci       Sends your commit and tracked changes, runs COMMAND in parallel parts, prints each part's log and result.
  agent    Sends your committed work and a task. The agent's model calls are made by this computer, so no key or sign-in reaches the other machine. Its commits come back as refs/mercury/cloud/<runner>/head; nothing is merged or checked out.
  ls       Lists the runners this computer started.
  logs     Prints a runner's saved log from an event number on.
  attach   Follows an agent again after this computer lost it; Ctrl-C leaves it running.
  down     Stops a runner and removes its folder; a rented machine is ended.

box:NAME is a Linux computer saved with mercury host add. modal:im-ID rents a Modal sandbox from that image and needs --cap-usd.
Starting ci or agent follows the setting cloudRunners.mode in your user settings: off (the default) refuses, ask needs your yes at this terminal, auto starts.`

const NOTHING_STARTED = 'Nothing was started.'

export type CloudOptions = { cwd?: string; signal?: AbortSignal; print?: (text: string) => void; write?: (line: string) => void; mode?: CloudRunnerMode; confirm?: (question: string) => Promise<boolean> }

const flagOf = (args: readonly string[], name: string): string | undefined => {
  const end = args.indexOf('--')
  const at = args.indexOf(name)
  return at >= 0 && (end < 0 || at < end) ? args[at + 1] : undefined
}

function question(action: 'ci' | 'agent', args: readonly string[]): string {
  const target = flagOf(args, '--target') ?? 'the target'
  return action === 'ci'
    ? `Run this on ${target} now? It gets your commit and your tracked changes, and a rented machine is billed to your account there.`
    : `Start an agent on ${target} now? It gets your committed work, it runs without permission prompts on that machine, and this computer makes its model calls on your accounts, up to $${flagOf(args, '--model-budget') ?? '?'}.`
}

async function mayStart(action: 'ci' | 'agent', args: readonly string[], options: CloudOptions): Promise<string | null> {
  const mode = options.mode ?? getSettingsForSource('userSettings')?.cloudRunners?.mode ?? CLOUD_RUNNER_MODE_DEFAULT
  if (mode === 'auto') return null
  if (mode === 'off') return `Cloud runners are off, so mercury cloud ${action} started nothing. Set cloudRunners.mode to ask or auto in your user settings to use them.`
  const confirm = options.confirm ?? (process.stdin.isTTY ? (words: string) => askYesNo(words) : undefined)
  if (confirm === undefined) return `cloudRunners.mode is ask, and there is no terminal here to ask at, so mercury cloud ${action} started nothing. Run it from a terminal, or set cloudRunners.mode to auto.`
  return await confirm(question(action, args)) ? null : NOTHING_STARTED
}

export async function cloudCommand(args: string[], options: CloudOptions = {}): Promise<number> {
  const print = options.print ?? console.log
  const write = options.write ?? ((line: string) => { process.stdout.write(line) })
  const cwd = options.cwd ?? process.cwd()
  const stop = new AbortController()
  const signal = options.signal === undefined ? stop.signal : AbortSignal.any([options.signal, stop.signal])
  let settled: Promise<number> | undefined
  const unregister = registerCleanup(async () => {
    stop.abort(new Error('cancelled'))
    await settled?.catch(passedOver)
  })
  const start = async (action: 'ci' | 'agent', rest: string[]): Promise<number> => {
    const refusal = await mayStart(action, rest, options)
    if (refusal !== null) {
      print(refusal)
      return refusal === NOTHING_STARTED ? 0 : 1
    }
    settled = action === 'ci' ? runCloudCi(rest, { cwd, signal, write }) : runCloudAgent(rest, { cwd, signal, write })
    return settled
  }
  const one = (rest: string[], extra = 0): string => {
    if (rest[0] === undefined || rest.length > 1 + extra) throw new Error(CLOUD_HELP)
    return rest[0]
  }
  const actions: Record<string, (rest: string[]) => Promise<number>> = {
    ci: rest => start('ci', rest),
    agent: rest => start('agent', rest),
    ls: async rest => {
      if (rest.length > 0) throw new Error(CLOUD_HELP)
      const now = Date.now()
      for (const record of listRunnerRecords().sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
        const state = record.status === 'running' && Date.parse(record.expiresAt) <= now ? 'past its time limit' : record.status
        print(`${record.id} · ${record.vendor} · ${state}${record.reason ? ` (${record.reason})` : ''} · started ${record.startedAt} · ends ${record.expiresAt}`)
      }
      return 0
    },
    logs: async rest => {
      const id = one(rest, 2)
      if (rest.length === 2 || (rest.length === 3 && rest[1] !== '--from')) throw new Error(CLOUD_HELP)
      const tail = readRunnerEvents(id, rest.length === 3 ? Number(rest[2]) : 0)
      for (const line of tail.lines) write(line + '\n')
      write(JSON.stringify({ runner: id, type: 'cursor', next: tail.next }) + '\n')
      return 0
    },
    attach: rest => {
      settled = attachCloudAgent(one(rest), { cwd, signal, write })
      return settled
    },
    down: async rest => {
      const id = one(rest)
      await releaseRunnerRecord(id, 'operator')
      forgetCloudAgent(id)
      print(`Runner ${id} is down.`)
      return 0
    },
  }
  try {
    const [action, ...rest] = args
    if (action === undefined || action === '--help' || action === '-h') {
      print(CLOUD_HELP)
      return 0
    }
    const run = Object.hasOwn(actions, action) ? actions[action] : undefined
    if (run === undefined) throw new Error(CLOUD_HELP)
    return await run(rest)
  } catch (error) {
    print(error instanceof Error ? error.message : String(error))
    return 1
  } finally {
    unregister()
  }
}
