import { askGrantedCi } from './grant.js'
import type { CiBudget } from '../../models/hosting/compute/ciBudget.js'
import { CLOUD_HELP_TEXT, cloudOutputArgs, createCloudSession, type CloudStream } from './presentation.js'
import { CLOUD_CI_PROFILE_REL, cloudProfileCommand, composeCloudCiArgs, loadSavedCiProfile } from '../../integrations/skills/cloudCiSkill.js'
import { attachCloudAgent, forgetCloudAgent, runCloudAgent, type AgentIo, type AgentPlan } from '../../models/agent-host/local/cloudAgent.js'
import { attachCloudCi, forgetCloudCi, hasCloudCiRecord, runCloudCi } from '../../models/hosting/compute/ci.js'
import { modelPricingBasis } from '../../models/usage/modelCost.js'
import { readRunnerEvents, failedRow } from '../../models/hosting/compute/events.js'
import { stopRunnerFollower } from '../../models/hosting/compute/follow.js'
import { listRunnerRecords, markRunnerStopping, releaseRunnerRecord } from '../../models/hosting/compute/lease.js'
import { unconfirmedVastRentalNotices } from '../../models/hosting/compute/rental.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { callerInsideMercury, callerSessionId } from '../../platform/processes/operatorCaller.js'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import { CLOUD_RUNNER_MODE_DEFAULT, type CloudRunnerMode } from '../../platform/settings/cloudRunnerModes.js'
import { withFrozenSettings } from '../../platform/settings/readOnce.js'
import { getSettingsForSource, updateSettingsForSource } from '../../platform/settings/settings.js'
import { askYesNo } from '../../platform/update-channel/installerUpgrade.js'
import { machineJsonFromText } from '../../platform/text/machineJson.js'

type CloudOptions = { budget?: CiBudget; cwd?: string; signal?: AbortSignal; print?: (text: string) => void; write?: (line: string) => void; mode?: CloudRunnerMode; confirm?: (question: string) => Promise<boolean>; screen?: { out: CloudStream; tell(words: string): void } }

type CiPlan = { target: string; vendor: 'box' | 'modal' | 'vast'; capUsd?: number; ratePerHourUsd?: number; shards: number; command: string[] }

const rented = (plan: { vendor: 'box' | 'modal' | 'vast'; capUsd?: number; ratePerHourUsd?: number }): string =>
  plan.vendor === 'modal'
    ? ` Modal bills your account for the sandbox, up to the compute cap of $${plan.capUsd}.`
    : plan.vendor === 'vast'
      ? ` Vast.ai bills your account at $${(plan.ratePerHourUsd ?? 0).toFixed(2)}/hr with its disk; an estimate, not a cap.`
      : ''
const ciQuestion = (plan: CiPlan): string => `${plan.shards === 1 ? `Run ${plan.command[0]}` : `Start ${plan.command[0]} ${plan.shards} times`} on ${plan.target} now? It gets your commit and your tracked changes.${rented(plan)}`

const agentQuestion = (plan: AgentPlan): string => {
  const unpriced = plan.models.filter(name => modelPricingBasis(name) === 'unpriced')
  const noPrice = unpriced.length ? ` Mercury has no price for ${unpriced.join(', ')}; only the ${plan.maxCalls}-call limit applies there.` : ''
  return `Start an agent on ${plan.target} now? It gets your committed work and runs without permission prompts on that machine. This computer makes its model calls (${plan.models.join(', ')}) on your accounts until they have cost $${plan.modelBudgetUsd} or number ${plan.maxCalls}; up to ${plan.callsInFlight} calls already running can pass the cost.${noPrice}${rented(plan)}`
}

function userMode(): CloudRunnerMode {
  return getSettingsForSource('userSettings')?.cloudRunners?.mode ?? CLOUD_RUNNER_MODE_DEFAULT
}

const ownTerminal = (inside: string): string => `This needs your own yes: ${inside}. Run it in a terminal of your own, outside a Mercury session.`

async function mayStart(action: 'ci' | 'agent', options: CloudOptions): Promise<{ refused: string } | { ask?: (question: string) => Promise<boolean> }> {
  const mode = options.mode ?? userMode()
  if (mode === 'auto') return {}
  if (mode === 'off') return { refused: `Cloud runners are off, so mercury cloud ${action} started nothing. Run mercury cloud mode ask at your terminal to turn them on.` }
  const inside = await callerInsideMercury()
  if (inside !== null) return { refused: ownTerminal(inside) }
  const ask = options.confirm ?? (process.stdin.isTTY ? (words: string) => askYesNo(words) : undefined)
  if (ask === undefined) return { refused: `cloudRunners.mode is ask, and there is no terminal here to ask at, so mercury cloud ${action} started nothing. Run it from your terminal.` }
  return { ask }
}

const CLI_PROFILE_FLAGS = ['--target', '--cap-usd', '--shards', '--parallel', '--max-seconds', '--idle-seconds', '--cache-volume', '--runtime', '--image', '--max-network-usd', '--setup'] as const

function composeCliProfileArgs(rest: string[], cwd: string): string[] {
  const flags = new Map<string, string>()
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i]!
    const value = rest[i + 1]
    if (!(CLI_PROFILE_FLAGS as readonly string[]).includes(name) || flags.has(name) || !value || i + 1 >= rest.length) {
      throw new Error('Unknown, repeated or incomplete cloud ci option: ' + name)
    }
    flags.set(name, value)
  }
  if (flags.has('--runtime') && flags.has('--image')) {
    throw new Error('Choose an image or bare SSH, not both.')
  }
  const target = flags.get('--target')
  if (!target) throw new Error('Choose a target with --target box:NAME, --target modal[:im-ID], or --target vast[:ID], and either save .mercury/cloud-ci.json or pass -- COMMAND [ARG …].')
  const saved = loadSavedCiProfile(cwd)
  if (saved === undefined) {
    throw new Error(`No saved CI profile at ${CLOUD_CI_PROFILE_REL} and no -- COMMAND given. Run mercury cloud profile --save or pass -- COMMAND [ARG …].`)
  }
  const cap = flags.get('--cap-usd')
  const capUsd = cap === undefined ? undefined : Number(cap)
  const cliShards = flags.has('--shards') ? Number(flags.get('--shards')) : undefined
  const cliParallel = flags.has('--parallel') ? Number(flags.get('--parallel')) : undefined
  const cliMaxSeconds = flags.has('--max-seconds') ? Number(flags.get('--max-seconds')) : undefined
  const maxSeconds = cliMaxSeconds ?? saved.profile.limits.maxSeconds
  const maxShards = cliShards ?? saved.profile.shards?.total ?? 1
  const profile =
    cliShards !== undefined
      ? {
          ...saved.profile,
          shards: cliShards === 1 ? null : { total: cliShards, parallel: cliParallel ?? saved.profile.shards?.parallel ?? Math.min(4, cliShards), indexBase: saved.profile.shards?.indexBase ?? 1 },
        }
      : cliParallel !== undefined && saved.profile.shards !== null
        ? { ...saved.profile, shards: { ...saved.profile.shards, parallel: cliParallel } }
        : saved.profile
  const composed = composeCloudCiArgs(profile, { target, ...(capUsd === undefined ? {} : { capUsd }), maxSeconds, maxShards })
  const split = composed.args.indexOf('--')
  const head = composed.args.slice(0, split)
  const tail = composed.args.slice(split)
  const stripFlag = (list: string[], key: string): string[] => {
    const out: string[] = []
    for (let i = 0; i < list.length; i++) {
      if (list[i] === key) { i++; continue }
      out.push(list[i]!)
    }
    return out
  }
  let merged = head
  if (flags.has('--runtime')) merged = [...stripFlag(stripFlag(merged, '--runtime'), '--image'), '--runtime', flags.get('--runtime')!]
  if (flags.has('--image')) merged = [...stripFlag(stripFlag(merged, '--runtime'), '--image'), '--image', flags.get('--image')!]
  if (flags.has('--idle-seconds')) merged = [...stripFlag(merged, '--idle-seconds'), '--idle-seconds', flags.get('--idle-seconds')!]
  if (flags.has('--cache-volume')) merged = [...stripFlag(merged, '--cache-volume'), '--cache-volume', flags.get('--cache-volume')!]
  if (flags.has('--max-network-usd')) merged = [...stripFlag(merged, '--max-network-usd'), '--max-network-usd', flags.get('--max-network-usd')!]
  if (flags.has('--setup')) merged = [...stripFlag(merged, '--setup'), '--setup', flags.get('--setup')!]
  return [...merged, ...tail]
}

export async function cloudCommand(args: string[], options: CloudOptions = {}): Promise<number> {
  const output = cloudOutputArgs(args, !options.write && !options.print && process.stdout.isTTY === true)
  args = output.args
  const ui = options.screen ? createCloudSession(args[0], args.slice(1), options.screen.out, options.screen.tell) : output.readable ? createCloudSession(args[0], args.slice(1)) : undefined
  const print = ui?.print ?? options.print ?? console.log
  const heard = options.write
  const write = ui === undefined ? heard ?? ((line: string) => { process.stdout.write(machineJsonFromText(line)) }) : heard === undefined ? ui.write : (line: string) => { heard(line); ui.write(line) }
  if (ui === undefined && !options.print) for (const notice of unconfirmedVastRentalNotices()) process.stderr.write(notice + '\n')
  const cwd = options.cwd ?? process.cwd()
  const stop = new AbortController()
  const signal = options.signal === undefined ? stop.signal : AbortSignal.any([options.signal, stop.signal])
  let settled: Promise<number> | undefined
  const unregister = registerCleanup(async () => {
    stop.abort(new Error('cancelled'))
    await settled?.catch(passedOver)
  })
  const start = (action: 'ci' | 'agent', rest: string[]): Promise<number> => withFrozenSettings(async () => {
    const may = await mayStart(action, options)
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
      let ciArgs = rest
      if (!rest.includes('--')) {
        try {
          ciArgs = composeCliProfileArgs(rest, cwd)
        } catch (error) {
          write(JSON.stringify(failedRow(error)) + '\n')
          throw error
        }
      }
      const io: Parameters<typeof runCloudCi>[1] = { cwd, signal, write, budget: options.budget }
      if (ui?.onProgress) io.onProgress = ui.onProgress
      if (ui?.confirmCi) io.confirm = plan => ui.confirmCi!(plan, asked)
      else if (asked !== undefined) io.confirm = plan => asked(ciQuestion(plan))
      settled = runCloudCi(ciArgs, io)
    } else {
      const io: AgentIo = { cwd, signal, write }
      if (ui?.onProgress) io.onProgress = ui.onProgress
      if (ui?.confirmAgent) io.confirm = plan => ui.confirmAgent!(plan, asked)
      else if (asked !== undefined) io.confirm = plan => asked(agentQuestion(plan))
      settled = runCloudAgent(rest, io)
    }
    return settled
  })
  const one = (rest: string[], extra = 0): string => {
    if (rest[0] === undefined || rest.length > 1 + extra) throw new Error(CLOUD_HELP_TEXT)
    return rest[0]
  }
  const actions: Record<string, (rest: string[]) => Promise<number>> = {
    ci: async rest => {
      const delegated = rest[0] === 'run' || rest[0] === 'status'
      const session = rest.length === 0 || delegated ? await callerSessionId() : null
      if (delegated && session === null) throw new Error('A CI budget belongs to a chat. Open /cloud in that chat and choose CI.')
      return session === null ? start('ci', rest) : askGrantedCi(session, print)
    },
    agent: rest => start('agent', rest),
    profile: rest => cloudProfileCommand(rest, { cwd, print, json: output.json }),
    mode: async rest => {
      if (!rest.length) { print(userMode()); return 0 }
      const [mode] = rest
      if (rest.length !== 1 || (mode !== 'off' && mode !== 'ask' && mode !== 'auto')) throw new Error('Usage: mercury cloud mode [off|ask|auto]')
      if (mode !== 'off') {
        const inside = await callerInsideMercury()
        if (inside !== null) throw new Error(ownTerminal(inside))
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
      if (rest.length > 0) throw new Error(CLOUD_HELP_TEXT)
      const records = listRunnerRecords().sort((a, b) => a.startedAt.localeCompare(b.startedAt))
      if (ui?.renderLs) { ui.renderLs(records); return 0 }
      const now = Date.now()
      for (const record of records) {
        const state = record.status === 'running' && Date.parse(record.expiresAt) <= now ? 'past its time limit' : record.status
        print(`${record.id} · ${record.vendor} · ${state}${record.reason ? ` (${record.reason})` : ''} · started ${record.startedAt} · ends ${record.expiresAt}`)
      }
      return 0
    },
    logs: async rest => {
      const id = one(rest, 2)
      if (rest.length === 2 || (rest.length === 3 && rest[1] !== '--from')) throw new Error(CLOUD_HELP_TEXT)
      const tail = readRunnerEvents(id, rest.length === 3 ? Number(rest[2]) : 0)
      ui?.beginLogs?.(id)
      for (const line of tail.lines) write(line + '\n')
      write(JSON.stringify({ runner: id, type: 'cursor', next: tail.next }) + '\n')
      return 0
    },
    attach: rest => withFrozenSettings(() => {
      const id = one(rest)
      settled = hasCloudCiRecord(id) ? attachCloudCi(id, { signal, write }) : attachCloudAgent(id, { cwd, signal, write })
      return settled
    }),
    down: async rest => {
      const id = one(rest)
      const forget = (): void => { forgetCloudAgent(id); forgetCloudCi(id) }
      if (ui?.runDown) return ui.runDown(id, async () => { markRunnerStopping(id, 'operator'); await stopRunnerFollower(id); await releaseRunnerRecord(id, 'operator') }, forget)
      markRunnerStopping(id, 'operator')
      await stopRunnerFollower(id)
      await releaseRunnerRecord(id, 'operator')
      forget()
      print(`Runner ${id} is down.`)
      return 0
    },
  }
  try {
    const [action, ...rest] = args
    if (action === undefined || action === '--help' || action === '-h') {
      print(CLOUD_HELP_TEXT)
      return 0
    }
    const run = Object.hasOwn(actions, action) ? actions[action] : undefined
    if (run === undefined) throw new Error(CLOUD_HELP_TEXT)
    return await run(rest)
  } catch (error) {
    print(error instanceof Error ? error.message : String(error))
    return 1
  } finally {
    ui?.close()
    unregister()
  }
}
