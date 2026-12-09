import { attachCloudAgent, forgetCloudAgent, runCloudAgent, stopCloudAgentFollower, type AgentIo, type AgentPlan } from '../../models/agent-host/local/cloudAgent.js'
import { runCloudCi } from '../../models/hosting/compute/ci.js'
import { modelPricingBasis } from '../../models/usage/modelCost.js'
import { readRunnerEvents } from '../../models/hosting/compute/events.js'
import { listRunnerRecords, markRunnerStopping, releaseRunnerRecord } from '../../models/hosting/compute/lease.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import { CLOUD_RUNNER_MODE_DEFAULT, type CloudRunnerMode } from '../../platform/settings/cloudRunnerModes.js'
import { getSettingsForSource, updateSettingsForSource } from '../../platform/settings/settings.js'
import { askYesNo } from '../../platform/update-channel/installerUpgrade.js'

const CLOUD_HELP = `Usage: mercury cloud ci --target <box:NAME|modal:im-ID> [--cap-usd USD] [--shards N] [--parallel N] [--image IMAGE | --runtime bare-ssh] [--cache-volume NAME] [--max-seconds N] [--idle-seconds N] -- COMMAND [ARG …]
       mercury cloud agent --target <box:NAME|modal:im-ID> --model-budget USD [--model MODEL] [--also-model MODEL,…] [--max-calls N] [--cap-usd USD] [--cache-volume NAME] [--max-seconds N] [--idle-seconds N] -- TASK
       mercury cloud mode [off|ask|auto]
       mercury cloud ls
       mercury cloud logs <runner> [--from N]
       mercury cloud attach <runner>
       mercury cloud down <runner>

Run a command or an agent on a Linux computer you rent or own, and bring the result back.
  ci       Sends your commit and tracked changes and runs COMMAND. --shards N starts it N times in parallel; COMMAND takes its part from CI_SHARD_INDEX and CI_SHARD_TOTAL. Prints each start's log and result.
  agent    Sends your committed work and a task. The agent's model calls are made by this computer, so no key or sign-in reaches the other machine; once they have cost --model-budget this computer takes no new one. Its commits come back as refs/mercury/cloud/<runner>/head; nothing is merged or checked out.
  mode     Shows your mode, or changes it. Turning runners on needs your yes at this terminal.
  ls       Lists the runners this computer started.
  logs     Prints a runner's saved log from an event number on.
  attach   Follows an agent again after this computer lost it or gave up reaching it; Ctrl-C leaves it running.
  down     Stops a runner and removes its folder; a rented machine is ended.

box:NAME is a Linux computer saved with mercury host add. modal:im-ID rents a Modal sandbox from that image and needs --cap-usd.
Starting ci or agent follows the setting cloudRunners.mode in your user settings: off (the default) refuses, ask needs your yes at this terminal, auto starts.`

type CloudOptions = { cwd?: string; signal?: AbortSignal; print?: (text: string) => void; write?: (line: string) => void; mode?: CloudRunnerMode; confirm?: (question: string) => Promise<boolean> }

type CiPlan = { target: string; vendor: 'box' | 'modal'; capUsd?: number; shards: number; command: string[] }

const rented = (plan: { vendor: 'box' | 'modal'; capUsd?: number }): string => plan.vendor === 'modal' ? ` Modal bills your account for the sandbox, up to the compute cap of $${plan.capUsd}.` : ''

const ciQuestion = (plan: CiPlan): string => `${plan.shards === 1 ? `Run ${plan.command[0]}` : `Start ${plan.command[0]} ${plan.shards} times`} on ${plan.target} now? It gets your commit and your tracked changes.${rented(plan)}`

const agentQuestion = (plan: AgentPlan): string => {
  const unpriced = plan.models.filter(name => modelPricingBasis(name) === 'unpriced')
  const noPrice = unpriced.length ? ` Mercury has no price for ${unpriced.join(', ')}; only the ${plan.maxCalls}-call limit applies there.` : ''
  return `Start an agent on ${plan.target} now? It gets your committed work and runs without permission prompts on that machine. This computer makes its model calls (${plan.models.join(', ')}) on your accounts until they have cost $${plan.modelBudgetUsd} or number ${plan.maxCalls}; up to ${plan.callsInFlight} calls already running can pass the cost.${noPrice}${rented(plan)}`
}

function userMode(): CloudRunnerMode {
  return getSettingsForSource('userSettings')?.cloudRunners?.mode ?? CLOUD_RUNNER_MODE_DEFAULT
}

const ownTerminal = 'This needs your own yes. Run it in a terminal of your own, outside a Mercury session.'

function toolShell(): boolean {
  return process.env.MERCURY === '1' || process.env.AGENT === '1' || process.env.AI_AGENT === 'mercury'
}

function mayStart(action: 'ci' | 'agent', options: CloudOptions): { refused: string } | { ask?: (question: string) => Promise<boolean> } {
  const mode = options.mode ?? userMode()
  if (mode === 'auto') return {}
  if (mode === 'off') return { refused: `Cloud runners are off, so mercury cloud ${action} started nothing. Run mercury cloud mode ask at your terminal to turn them on.` }
  if (toolShell()) return { refused: ownTerminal }
  const ask = options.confirm ?? (process.stdin.isTTY ? (words: string) => askYesNo(words) : undefined)
  if (ask === undefined) return { refused: `cloudRunners.mode is ask, and there is no terminal here to ask at, so mercury cloud ${action} started nothing. Run it from your terminal.` }
  return { ask }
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
    const may = mayStart(action, options)
    if ('refused' in may) {
      print(may.refused)
      return 1
    }
    const { ask } = may
    const asked = ask === undefined ? undefined : async (question: string): Promise<boolean> => {
      const yes = await ask(question)
      if (!yes) print('Nothing was started.')
      return yes
    }
    if (action === 'ci') {
      const io: Parameters<typeof runCloudCi>[1] = { cwd, signal, write }
      if (asked !== undefined) io.confirm = plan => asked(ciQuestion(plan))
      settled = runCloudCi(rest, io)
    } else {
      const io: AgentIo = { cwd, signal, write }
      if (asked !== undefined) io.confirm = plan => asked(agentQuestion(plan))
      settled = runCloudAgent(rest, io)
    }
    return settled
  }
  const one = (rest: string[], extra = 0): string => {
    if (rest[0] === undefined || rest.length > 1 + extra) throw new Error(CLOUD_HELP)
    return rest[0]
  }
  const actions: Record<string, (rest: string[]) => Promise<number>> = {
    ci: rest => start('ci', rest),
    agent: rest => start('agent', rest),
    mode: async rest => {
      if (!rest.length) { print(userMode()); return 0 }
      const [mode] = rest
      if (rest.length !== 1 || (mode !== 'off' && mode !== 'ask' && mode !== 'auto')) throw new Error('Usage: mercury cloud mode [off|ask|auto]')
      if (mode !== 'off') {
        if (toolShell()) throw new Error(ownTerminal)
        const confirm = options.confirm ?? (process.stdin.isTTY && process.stderr.isTTY ? askYesNo : undefined)
        if (!confirm) throw new Error('Turning on cloud runners needs your confirmation. Run mercury cloud mode ' + mode + ' at your terminal.')
        const question = mode === 'ask'
          ? 'Turn cloud runners on? Mercury will ask before each start. A start sends your work to another machine and can bill your accounts.'
          : 'Turn cloud runners on without asking? Any cloud start, including one an agent requests, can then send your work to another machine and bill your accounts.'
        if (!await confirm(question)) { print('Cloud runner mode unchanged.'); return 0 }
      }
      const { error } = updateSettingsForSource('userSettings', { cloudRunners: { mode } })
      if (error) throw error
      print(mode)
      return 0
    },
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
      markRunnerStopping(id, 'operator')
      await stopCloudAgentFollower(id)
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
