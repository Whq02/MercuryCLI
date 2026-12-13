import { getFocusedSessionConnector } from '../../engine/connector/focusedConnector.js'
import { CLOUD_CI_PROFILE_REL, composeCloudCiArgs, loadSavedCiProfile, prepareProjectCiSkill, renderCloudCiSkill, type CloudCiProfile } from '../../integrations/skills/cloudCiSkill.js'
import { parseUserSpecifiedModel } from '../../models/catalogue/engineModel.js'
import { boxTargetSummary, discoverBox, listBoxes, readBox, removeBox, type HostBox } from '../../models/hosting/boxes.js'
import { CiBudget, ciProviderName, type CiProvider } from '../../models/hosting/compute/ciBudget.js'
import { hostKeySavedWords, reachBox } from '../../models/hosting/compute/firstContact.js'
import { listRunnerRecords, readRunnerRecord, type RunnerRecord } from '../../models/hosting/compute/lease.js'
import { prepareVastRental } from '../../models/hosting/compute/rental.js'
import { checked, remote } from '../../models/hosting/compute/transport.js'
import { VAST_DEFAULT_MAX_NETWORK_USD } from '../../models/hosting/compute/vastNetworkWatch.js'
import { runnerNeeds } from '../../models/hosting/compute/workspace.js'
import { modalComputeRate } from '../../models/hosting/costs.js'
import { hostRunner, localKeyPath } from '../../models/hosting/ssh.js'
import { askVendorKey, checkVendorKey, manageVendorKey, setupVendorTool } from './vendorKeys.js'
import { saveVendorKey, vendorKey } from '../../models/hosting/vendors/client.js'
import type { LlmHostList, LlmHostListGroup, LlmHostListRow, LlmHostResult, LlmHostRoad } from '../../models/llm-host/index.js'
import { modelPricingBasis } from '../../models/usage/modelCost.js'
import { scratchpadDirFor } from '../../permissions/rules/filesystem.js'
import { sleep } from '../../platform/async/sleep.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { callerInsideMercury } from '../../platform/processes/operatorCaller.js'
import { CLOUD_RUNNER_MODE_DEFAULT, type CloudRunnerMode } from '../../platform/settings/cloudRunnerModes.js'
import { getSettingsForSource } from '../../platform/settings/settings.js'
import { formatDuration } from '../../platform/text/format.js'
import { ciBudgetsOf, ciGrantOf, grantCi, grantCiBudget, grantHost, vastOffer, withdrawCiBudget, withdrawCiGrant, type CiGrant } from './grant.js'
import { cloudCommand } from './index.js'
import { approxMoney, cloudLogLines, inferRunnerKind, readRelayLedger, reasonWords, resolveTarget, shortCause, type CloudStream } from './presentation.js'
import { CLOUD_WORDS as words } from './words.js'

type Ask = Parameters<LlmHostRoad>[0]
type Emit = Parameters<LlmHostRoad>[1]
type Rented = CiProvider
type Machine = { target: string; capUsd?: number; vast?: { askId?: number; maxHourlyUsd?: number; maxNetworkUsd?: number } }
type Standing = 'running' | 'clear' | 'ended'

const DAY_MS = 24 * 60 * 60 * 1000
const REREAD_MS = 3000
const money = (usd: number): string => '$' + usd.toFixed(2)
const minutes = (seconds: number): string => seconds % 60 === 0 ? `${seconds / 60} min` : formatDuration(seconds * 1000)
const clock = (iso: string): string => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
const plural = (count: number, one: string): string => `${count} ${count === 1 ? one : one + 's'}`
const usd = (text: string): number | undefined => { const value = Number(text.trim()); return text.trim() !== '' && Number.isFinite(value) && value > 0 ? value : undefined }
const userMode = (): CloudRunnerMode => getSettingsForSource('userSettings')?.cloudRunners?.mode ?? CLOUD_RUNNER_MODE_DEFAULT
const linuxBoxes = (): HostBox[] => listBoxes().filter(box => box.kind === 'ssh' && box.os === 'linux')
const row = (value: string, name: string, line: string, enter: string, cells: Partial<Pick<LlmHostListRow, 'needs' | 'weights' | 'price' | 'dim'>> = {}): LlmHostListRow => ({ value, name, needs: cells.needs ?? '', weights: cells.weights ?? '', ctx: '', price: cells.price ?? '', line, enter, ...(cells.dim ? { dim: true } : {}) })

function lineSink(): { lines: string[]; out: CloudStream } {
  const lines: string[] = []
  return { lines, out: { isTTY: true, columns: 200, write: text => { if (text.endsWith('\n')) lines.push(text.trimEnd()) }, cursorTo: () => {}, clearLine: () => {} } }
}

const endedWords = (reason: string | undefined): string => reason === 'operator' || reason === 'cancelled' ? 'stopped' : reasonWords(reason)

function standingOf(record: RunnerRecord, now: number): Standing {
  const expired = Date.parse(record.expiresAt) <= now
  if (record.status === 'released' || record.status === 'unconfirmed' && record.vendor === 'box' && expired) return 'ended'
  return record.status === 'unconfirmed' || record.status === 'running' && expired ? 'clear' : 'running'
}

function runnersGroup(now: number): LlmHostListGroup {
  const boxes = listBoxes()
  let records: RunnerRecord[] = []
  let unread = ''
  try { records = listRunnerRecords().sort((a, b) => b.startedAt.localeCompare(a.startedAt)) } catch (error) { unread = 'could not be read: ' + errorMessage(error) }
  const shown = records.map(record => ({ record, standing: standingOf(record, now) })).filter(entry => entry.standing !== 'ended' || now - Date.parse(entry.record.endedAt ?? entry.record.startedAt) < DAY_MS)
  let rate = 0
  const rows = shown.map(({ record, standing }) => {
    const relay = readRelayLedger(record.id)
    const target = resolveTarget(record, boxes)
    const kind = inferRunnerKind(record, relay !== undefined) || 'runner'
    const elapsed = Math.max(0, now - Date.parse(record.startedAt))
    const hourly = record.vendor === 'box' ? undefined : record.pricePerHour
    const compute = record.vendor === 'box' ? 0 : record.pricePerHour * Math.min(record.providerSeconds, elapsed / 1000) / 3600
    if (standing !== 'ended' && hourly !== undefined) rate += hourly
    const state = standing === 'ended' ? endedWords(record.reason) : standing === 'clear' ? record.status === 'unconfirmed' ? 'cleanup not confirmed' : 'past its time limit' : record.status === 'opening' ? 'opening' : 'running ' + formatDuration(elapsed, { mostSignificantOnly: true })
    const spent = compute + (relay?.spentUsd ?? 0)
    const line = [target, kind, state, ...(standing === 'clear' && record.status === 'unconfirmed' ? [shortCause(record.reason)] : []), hourly === undefined ? 'rents nothing' : `${money(hourly)}/hr · ${approxMoney(compute)} of compute`, ...(relay ? [`${plural(relay.calls, 'model call')}, ${relay.spentUsd > 0 && relay.spentUsd < 0.01 ? 'under $0.01' : money(relay.spentUsd)} of ${money(relay.maxUsd)}`] : []), ...(standing === 'running' ? ['ends by ' + clock(record.expiresAt)] : []), record.id].filter(Boolean).join(' · ')
    return row('runner:' + record.id, target, line, standing === 'ended' ? 'read its log' : 'follow it or stop it', { needs: kind + ' ' + record.id.slice(0, 12), weights: state, price: spent > 0 ? approxMoney(spent) : '$0', dim: standing === 'ended' })
  })
  const running = shown.filter(entry => entry.standing === 'running').length
  const clear = shown.filter(entry => entry.standing === 'clear').length
  const status = unread || (shown.length === 0 ? 'none yet · a run you ask for appears here' : [running ? `${running} running` : 'none running', ...(rate > 0 ? [money(rate) + '/hr now'] : []), ...(clear ? [`${clear} to clear`] : [])].join(' · '))
  return { id: 'cloud:runners', name: 'RUNNERS', status, rows }
}

function cloudList(session: string, now: number, landing: string | undefined): LlmHostList {
  const mode = userMode()
  const grant = ciGrantOf(session)
  const budgets = ciBudgetsOf(session)
  const boxes = linuxBoxes()
  const bound = grant === undefined ? '' : grant.capUsd !== undefined ? `≤ ${money(grant.capUsd)}/run` : grant.vast !== undefined ? `≤ ${money(grant.vast.maxHourlyUsd)}/hr` : '$0 new'
  const start: LlmHostListGroup = {
    id: 'cloud:start', name: 'START',
    status: mode === 'off' ? 'mode off · choosing a row turns runners on' : mode === 'ask' ? 'mode ask · a row you choose here is your yes' : 'mode auto · starts are not asked',
    rows: [
      budgets.length
        ? row('ci', 'CI', budgets.map(budget => budget.status()).join(' · '), 'change it or take it back', { needs: budgets.map(budget => budget.name).join(', '), weights: 'agent budget', price: budgets.map(budget => budget.left).join(' / ') + ' left' })
        : grant
          ? row('ci', 'CI', `CI is set up for this session on ${grant.target} · ${grant.runsLeft} of ${plural(grant.runs, 'run')} left · ${grant.runsLeft > 0 ? 'ask for a run in the chat' : 'choose this row to grant more'}`, 'change it or take it back', { needs: grant.target, weights: `${grant.runsLeft} of ${plural(grant.runs, 'run')} left`, price: bound })
          : row('ci', 'CI', 'Give the agent a budget for this project’s CI, or choose the machine and command yourself', 'set it up', { needs: 'agent budget', weights: 'or manual setup' }),
      row('agent', 'Agent', 'Start a Mercury agent on a machine with a task you type · this computer makes its model calls, so no key goes there · its commits come back as a ref, never merged', 'start one', { needs: 'a task you type', weights: 'committed work only', price: 'a budget' }),
    ],
  }
  const computers: LlmHostListGroup = boxes.length === 0
    ? { id: 'cloud:computers', name: 'MY COMPUTERS', status: 'none saved — ↵ adds a Linux machine you reach over SSH', act: { value: 'add-box', words: 'add a computer' }, folded: true, rows: [] }
    : { id: 'cloud:computers', name: 'MY COMPUTERS', status: `${plural(boxes.length, 'Linux machine')} over SSH · yours already · Mercury rents nothing there`, rows: [
      ...boxes.map(box => row('box:' + box.name, box.name, `box:${box.name} · ${boxTargetSummary(box)} · a machine you already run · a runner leaves it on and removes only its own folder`, 'check or forget it', { needs: boxTargetSummary(box), weights: 'yours already', price: '$0 new' })),
      { ...row('add-box', 'Add a computer over SSH →', 'Any Linux machine you reach by SSH: a Runpod pod, a Lambda, Hyperstack, Verda or DigitalOcean instance, a VM · you rent it and you stop its billing', 'add a computer'), action: true },
    ] }
  const rented = (id: Rented, name: string, connected: string, missing: string, word: string): LlmHostListGroup => vendorKey(id)
    ? { id: 'cloud:' + id, name, status: connected, act: { value: 'key:' + id, words: `replace or remove the ${word}` }, folded: true, rows: [] }
    : { id: 'cloud:' + id, name, status: missing, act: { value: 'connect:' + id, words: `attach a ${word}` }, folded: true, rows: [] }
  const groups = [
    start,
    runnersGroup(now),
    computers,
    rented('modal', 'MODAL', 'token connected · rents a sandbox · Modal stops it at your cap', 'no token — ↵ attaches one · rents a sandbox · Modal stops it at your cap', 'token'),
    rented('vast', 'VAST.AI', 'key connected · rents a machine at a price you bound · Mercury destroys it', 'no key — ↵ attaches one · rents a machine at a price you bound', 'key'),
    { id: 'cloud:mode', name: 'MODE', status: `${mode} — ↵ changes it`, act: { value: 'mode', words: 'change the mode' }, folded: true, rows: [] },
  ]
  return { groups, ...(landing ? { landing } : {}) }
}

function startBounds(grant: CiGrant): string {
  return [
    plural(grant.maxShards, 'part'),
    `up to ${minutes(grant.maxSeconds)}`,
    ...(grant.capUsd === undefined ? [] : [`up to ${money(grant.capUsd)} of compute, which Modal enforces`]),
    ...(grant.vast === undefined ? [] : [`rents only at ${money(grant.vast.maxHourlyUsd)}/hr or less`, ...(grant.vast.maxNetworkUsd === undefined ? [] : [`network charges up to ${money(grant.vast.maxNetworkUsd)}`])]),
    ...(grant.capUsd === undefined && grant.vast === undefined ? ['rents nothing'] : []),
  ].join(' · ')
}

function profileLines(profile: CloudCiProfile): string[] {
  const runtime = profile.runtime === null || profile.runtime.kind === 'bare-ssh' ? 'the machine itself' : profile.runtime.kind === 'image' ? 'the image ' + profile.runtime.image : profile.runtime.kind === 'dockerfile' ? 'an image built from ' + profile.runtime.file : 'the devcontainer in ' + profile.runtime.file
  return [
    `COMMAND · ${profile.command ?? 'none found'}`,
    ...(profile.setup.length ? ['SETUP · ' + profile.setup.join(' ; ')] : []),
    ...(profile.build.length ? ['BUILD · ' + profile.build.join(' ; ')] : []),
    profile.shards ? `SHARDS · ${profile.shards.total}, each told its part by CI_SHARD_INDEX and CI_SHARD_TOTAL` : 'SHARDS · one run',
    `RUNS IN · ${runtime}`,
    `LIMIT · ${minutes(profile.limits.maxSeconds)} a run`,
    ...(Object.keys(profile.sources).length ? ['READ FROM · ' + Object.keys(profile.sources).join(', ')] : []),
    ...profile.unknown.map(note => 'NOTE · ' + note),
  ]
}

export const runCloudPanel: LlmHostRoad = async (ask, emit, signal) => {
  const closed: LlmHostResult = { ok: false, words: 'Nothing was changed.' }
  const question: Ask = plan => signal.aborted ? Promise.resolve(null) : ask(plan)
  const liveQuestion = async (plan: Parameters<Ask>[0], live = true): Promise<string | null | undefined> => {
    if (!live) return question(plan)
    const tick = new AbortController()
    try { return await Promise.race([question(plan), sleep(REREAD_MS, tick.signal).then(() => undefined)]) }
    finally { tick.abort() }
  }
  const say = (title: string, said: string): void => { emit({ title, words: said }) }
  const yes = async (said: string, label: string): Promise<boolean> => (await question({ step: 'cloud-yes', title: 'Your yes', found: said, willRun: '', rows: [{ value: 'yes', label }, { value: 'no', label: 'No · change nothing' }] })) === 'yes'
  const typed = async (step: string, title: string, found: string, initial: string): Promise<string | null> => question({ step, title, found, willRun: '', initial })
  const told = async (args: string[], options: Parameters<typeof cloudCommand>[1] = {}): Promise<string> => {
    const said: string[] = []
    await cloudCommand(args, { ...options, print: text => { said.push(text) } })
    return said.join(' · ')
  }

  const changeMode = async (): Promise<string> => {
    const mode = userMode()
    const next = await question({ step: 'cloud-mode', title: 'Cloud runner mode', found: 'Whether mercury cloud may start work on another machine. Only your user settings hold it.', willRun: '', initial: mode, rows: [
      { value: 'off', label: 'off · nothing new starts · a runner already started goes on' },
      { value: 'ask', label: 'ask · a start needs your yes: a row you choose here, or y at your terminal' },
      { value: 'auto', label: 'auto · any start goes unasked, one the model requests included' },
    ] })
    if (!next || next === mode) return ''
    const said = await told(['mode', next], { confirm: said => yes(said, next === 'auto' ? 'Yes · start without asking' : 'Yes · turn them on') })
    return said === next ? `Cloud runners: ${next}` : said
  }

  const turnedOn = async (): Promise<boolean> => {
    if (userMode() !== 'off') return true
    await told(['mode', 'ask'], { confirm: said => yes(said, 'Yes · turn them on') })
    return userMode() !== 'off'
  }

  const connect = async (id: Rented): Promise<boolean> => {
    if (!await setupVendorTool(id, question, emit, signal)) return false
    if (vendorKey(id)) return true
    const entered = await askVendorKey(id, question, signal)
    if (!entered) return false
    saveVendorKey(id, entered.key)
    return true
  }

  const addBox = async (): Promise<string> => {
    const name = await typed('box-name', 'Name this computer', '1–28 lowercase letters, digits or hyphens. It becomes the target box:NAME.', ''); if (!name) return ''
    const host = await typed('ssh-host', 'SSH host or config alias', 'A Linux machine you already run. Mercury rents nothing there and never powers it off.', ''); if (!host) return ''
    const user = await typed('ssh-user', 'SSH user (blank uses SSH config)', host, ''); if (user === null) return ''
    const port = await typed('ssh-port', 'SSH port (blank uses SSH config)', host, ''); if (port === null) return ''
    const key = await typed('ssh-key', 'Private key path (blank uses SSH config or agent)', host, ''); if (key === null) return ''
    try {
      const box = await discoverBox({ name: name.trim(), kind: 'ssh', os: 'linux', target: { host: host.trim(), ...(user.trim() ? { user: user.trim() } : {}), ...(port.trim() ? { port: Number(port) } : {}), key: localKeyPath(key.trim()) } }, hostRunner, signal)
      return [...(box.hostKeySaved ? [hostKeySavedWords(box.hostKeySaved)] : []), `box:${box.name} is saved · ${boxTargetSummary(box)} · /llmhost lists it under MY COMPUTERS too`].join(' · ')
    } catch (error) { return errorMessage(error) }
  }

  const ready = async (machine: Machine, maxSeconds: number): Promise<{ ok: true; words: string; hourly?: number; networkFree?: boolean } | { ok: false; words: string }> => {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(45_000)])
    try {
      if (machine.target.startsWith('box:')) {
        const box = readBox(machine.target.slice(4))
        if (!box?.target) return { ok: false, words: `${machine.target} is no longer saved. Add it again under MY COMPUTERS.` }
        const firstKey = await reachBox(machine.target, box.target, bounded)
        await remote(box.target, `set -eu; ${runnerNeeds()}`, { signal: bounded })
        return { ok: true, words: [...(firstKey ? [hostKeySavedWords(firstKey)] : []), `${machine.target} answers · it is Linux and has what a runner needs`].join(' · ') }
      }
      if (machine.target === 'modal') {
        const checkedKey = await checkVendorKey('modal', vendorKey('modal') ?? '', undefined, bounded)
        return typeof checkedKey === 'string' ? { ok: false, words: checkedKey + ' · replace the token under MODAL' } : { ok: true, words: 'Modal accepted the token · nothing is rented until a run starts' }
      }
      const askId = machine.vast?.askId
      const { offer, facts } = await prepareVastRental(vastOffer(maxSeconds, askId), bounded)
      return { ok: true, hourly: offer.dphTotal, networkFree: facts.inetUpCostPerGb === 0 && facts.inetDownCostPerGb === 0, words: `Vast.ai accepted the key · ${askId === undefined ? 'the machine Mercury picks' : 'offer ' + askId} is ${money(offer.dphTotal)}/hr with its disk now · nothing is rented until a run starts` }
    } catch (error) {
      return { ok: false, words: (bounded.aborted && !signal.aborted ? `${machine.target} did not answer in 45 s` : errorMessage(error)) }
    }
  }

  const askNetworkLimit = async (failed: string): Promise<number | null | string> => {
    const bound = usd(await typed('cloud-network-limit', 'Network charge limit, in USD', 'Mercury checks Vast.ai’s per-instance network charges every 15 s and destroys the machine at this limit (or after 5 min unable to read them).', String(VAST_DEFAULT_MAX_NETWORK_USD)) ?? '')
    if (bound === undefined) return signal.aborted ? null : `Give a positive dollar amount for the network charge limit · ${failed}`
    if (bound > 10_000) return `Give a network charge limit up to $10,000 · ${failed}`
    return bound
  }

  const chooseMachine = async (initial: string | undefined): Promise<Machine | undefined> => {
    for (;;) {
      const choice = await question({ step: 'cloud-machine', title: 'Which machine?', found: 'A computer of yours rents nothing. Modal and Vast.ai rent one for the run and end it.', willRun: '', ...(initial ? { initial } : {}), rows: [
        ...linuxBoxes().map(box => ({ value: 'box:' + box.name, label: `box:${box.name} · ${boxTargetSummary(box)} · yours already · rents nothing` })),
        { value: 'modal', label: 'Modal · rents a sandbox, 2 cores and 4 GiB · Modal stops it at your cap' + (vendorKey('modal') ? '' : ' · attach a token →') },
        { value: 'vast', label: 'Vast.ai · rents a machine at a price you bound · Mercury destroys it when the run ends' + (vendorKey('vast') ? '' : ' · attach a key →') },
        { value: 'add-box', label: 'Add a computer over SSH →' },
      ] })
      if (!choice) return undefined
      if (choice === 'add-box') { const said = await addBox(); if (said) say('My computers', said); continue }
      if (choice.startsWith('box:')) return { target: choice }
      const id = choice as Rented
      if (!await connect(id)) { if (signal.aborted) return undefined; continue }
      if (id === 'vast') {
        const offer = await typed('cloud-offer', 'Vast.ai offer id (blank lets Mercury pick)', 'Blank rents the machine Mercury picks from what is on offer, usually a small one; the next card shows its price. For more cores, find an offer at cloud.vast.ai and type its id.', '')
        if (offer === null) return undefined
        if (/^(?:[1-9][0-9]*)?$/.test(offer.trim())) return offer.trim() === '' ? { target: 'vast', vast: {} } : { target: 'vast:' + offer.trim(), vast: { askId: Number(offer) } }
        say('Vast.ai', 'An offer id is a whole number.')
        continue
      }
      const cap = usd(await typed('cloud-cap', 'Compute cap for one run, in USD', `Modal bills ${money(modalComputeRate)}/hr for the sandbox. Mercury turns the cap into a lifetime set when the sandbox is made, so Modal stops it even with this computer off. A volume and network are outside it.`, '1') ?? '')
      if (cap !== undefined) return { target: 'modal', capUsd: cap }
      if (signal.aborted) return undefined
    }
  }

  const repoOf = async (cwd: string): Promise<string | undefined> => checked('git', ['rev-parse', '--show-toplevel'], { cwd, signal }).catch(() => undefined)

  const startCard = async (repo: string, args: string[]): Promise<{ card: string[] } | { refused: string }> => {
    const sink = lineSink()
    const card: string[] = []
    await cloudCommand(['ci', ...args], { cwd: repo, mode: 'ask', signal, confirm: async () => false, screen: { out: sink.out, tell: told => { card.push(...told.split('\n')) } } })
    return card.length ? { card } : { refused: sink.lines.join(' · ') }
  }

  const startCi: Parameters<typeof grantCi>[1] = (args, io) => cloudCommand(args, { ...io, mode: 'auto' })

  const giveBudget = async (session: string, current?: CiBudget): Promise<LlmHostResult | string> => {
    const connector = getFocusedSessionConnector()
    const workspace = connector.workspace()
    const repo = await repoOf(workspace.cwd)
    if (!repo) return words.notARepo
    const picked = current?.vendor ?? await question({ step: 'ci-provider', title: words.ciProvider, found: '', willRun: '', rows: [
      { value: 'vast', label: 'Vast.ai · rent machines' + (vendorKey('vast') ? '' : ' · attach a key →') },
      { value: 'modal', label: 'Modal · rent sandboxes' + (vendorKey('modal') ? '' : ' · attach a token →') },
    ].filter(row => !ciBudgetsOf(session).some(budget => budget.vendor === row.value)) })
    if (picked !== 'vast' && picked !== 'modal') return ''
    if (!await connect(picked)) return ''
    const name = ciProviderName(picked)
    const amount = await typed('ci-total', words.ciAmount(name), current ? `${current.status()} · Changing the total keeps what was spent and reserved.` : words.ciScope(name), current ? String(current.amount) : '')
    if (amount === null || amount.trim() === '') return ''
    const proposed = new CiBudget(picked, Number(amount.trim().replace(/^\$/, '')))
    const mode = userMode()
    const yes = await question({ step: 'rent-confirm', title: words.ciGrant(name, proposed.amountText), found: words.ciSends, lines: [
      picked === 'vast' ? words.ciVast : words.ciModal,
      ...(mode === 'off' ? ['This also turns cloud runners on in ask mode.'] : mode === 'auto' ? ['Mode auto also permits starts outside this budget.'] : []),
      ...(current ? [current.status()] : []),
    ], willRun: 'Take it back under CI. Closing this window ends the budget.', rows: [
      { value: 'give', label: current ? `Change budget to ${proposed.amountText}` : `Give ${proposed.amountText} and start CI` },
      { value: 'cancel', label: 'Cancel' },
    ] })
    if (yes !== 'give' || signal.aborted) return ''
    const pinned = await grantHost(session)
    if ('refused' in pinned) return `${pinned.refused} · nothing was granted`
    if (connector.sessionId() !== session || signal.aborted) return 'The chat changed · nothing was granted'
    if (mode === 'off' && userMode() === 'off') {
      const turned = await told(['mode', 'ask'], { confirm: async () => true })
      if (turned !== 'ask') return turned
    }
    const budget = await grantCiBudget({ ...pinned, session, repo, logDir: scratchpadDirFor(workspace.originalCwd, session) }, proposed, startCi)
    const receipt = await connector.sendWords(words.budgetNote(name, budget.left, picked), { metaFrom: { command: 'cloud' } })
    return { ok: true, words: `Gave this chat ${budget.amountText} for CI on ${name} · ${receipt.state === 'refused' ? 'the chat did not take the note (' + receipt.detail + '): tell it to run mercury cloud ci status' : 'see spending or take it back under CI'}` }
  }

  const chooseCi = async (session: string, standing?: CiGrant): Promise<string | null> => {
    for (const budget of ciBudgetsOf(session)) void budget.refresh()
    for (;;) {
      const budgets = ciBudgetsOf(session)
      const active = budgets.length > 0
      const choice = await liveQuestion({
        step: 'rent-confirm', title: 'CI for this chat',
        found: active ? budgets.map(budget => budget.status()).join('\n') : 'Give this chat a total dollar budget for CI, or choose the command and machine yourself.',
        ...(active ? { lines: [words.ciReserve] } : { initial: 'agent' }),
        willRun: active ? words.ciWithdraw : '',
        rows: [
          ...budgets.flatMap(budget => [
            { value: 'take:' + budget.vendor, label: 'Take it back · ' + budget.name },
            { value: 'change:' + budget.vendor, label: 'Change budget · ' + budget.name },
          ]),
          ...(budgets.length < 2 ? [{ value: 'agent', label: active ? 'Add a provider' : words.ciChoice }] : []),
          { value: 'manual', label: words.ciManual + (standing ? ' · ' + standing.target : '') },
        ],
      }, active)
      if (choice !== undefined) return choice
    }
  }

  const setUpCi = async (): Promise<LlmHostResult | string> => {
    const connector = getFocusedSessionConnector()
    const session = connector.sessionId()
    if (session === '') return words.noChat
    const inside = await callerInsideMercury()
    if (inside !== null) return words.inside(inside)
    const standing = ciGrantOf(session)
    const choice = await chooseCi(session, standing)
    if (choice === 'agent') return giveBudget(session)
    const selected = ciBudgetsOf(session).find(budget => choice?.split(':')[1] === budget.vendor)
    if (selected && choice?.startsWith('change:')) return giveBudget(session, selected)
    if (selected && choice?.startsWith('take:')) {
      await withdrawCiBudget(session, selected)
      return `${selected.name} budget taken back · ${selected.status()}`
    }
    if (choice !== 'manual') return ''
    if (standing !== undefined) {
      const next = await question({ step: 'rent-confirm', title: 'CI for this session', found: `${standing.target} · ${standing.runsLeft} of ${plural(standing.runs, 'run')} left`, lines: [`EACH START · ${startBounds(standing)}`, words.grantUse, words.grantElsewhere, words.grantKeys, words.grantDollars], willRun: 'Taking it back stops new runs. A run already started goes on; stop it under RUNNERS.', rows: [{ value: 'again', label: 'Set it up again' }, { value: 'withdraw', label: 'Take the grant back' }, { value: 'back', label: 'Back' }] })
      if (next === 'withdraw') { withdrawCiGrant(session); return 'The grant is taken back · this session starts no more runs' }
      if (next !== 'again') return ''
    }
    if (!await turnedOn()) return 'Cloud runners stay off · nothing was set up'
    const workspace = connector.workspace()
    const repo = await repoOf(workspace.cwd)
    if (repo === undefined) return words.notARepo
    const prepared = await prepareProjectCiSkill(repo)
    if (prepared.needsApproval) {
      const kept = prepared.status === 'stale' ? [{ value: 'keep', label: 'Keep the saved one' }] : []
      const answer = await question({ step: 'rent-confirm', title: 'This project’s CI', found: prepared.summary, lines: profileLines(prepared.profile), willRun: `Saved as ${CLOUD_CI_PROFILE_REL} in the project, where you can edit it. Later setups load it without asking.`, rows: [{ value: 'save', label: prepared.hasCommand ? 'Save it and go on' : 'Save it to edit' }, ...kept, { value: 'cancel', label: 'Cancel' }] })
      if (answer === 'save') await prepared.save()
      else if (answer !== 'keep') return ''
    }
    const saved = loadSavedCiProfile(repo)
    if (saved === undefined || saved.profile.command === null) return `No CI command is saved. Set "command" in ${CLOUD_CI_PROFILE_REL}, then choose CI again.`
    const chosen = await chooseMachine(standing?.target)
    if (!chosen) return ''
    say('CI', `Checking ${chosen.target}…`)
    const check = await ready(chosen, saved.profile.limits.maxSeconds)
    if (!check.ok) return `${check.words} · nothing was granted · fix it and choose CI again`
    say(chosen.target, check.words)
    let machine = chosen
    if (check.hourly !== undefined) {
      const ceiling = usd(await typed('cloud-ceiling', 'Hourly price ceiling, in USD', `That machine is ${money(check.hourly)}/hr with its disk now. Prices move: a run rents only when the price then is at or under this.`, (Math.ceil(check.hourly * 120) / 100).toFixed(2)) ?? '')
      if (ceiling === undefined) return ''
      let maxNetworkUsd: number | undefined
      if (!check.networkFree) {
        const bound = await askNetworkLimit('nothing was granted')
        if (bound === null) return ''
        if (typeof bound === 'string') return bound
        maxNetworkUsd = bound
      }
      machine = { ...chosen, vast: { ...chosen.vast, maxHourlyUsd: ceiling, ...(maxNetworkUsd === undefined ? {} : { maxNetworkUsd }) } }
    }
    const runs = Number((await typed('cloud-runs', 'How many runs may this session start?', words.runsAsked(machine.target), '5') ?? '').trim())
    if (!Number.isInteger(runs) || runs < 1 || runs > 100) return signal.aborted ? '' : 'Give a whole number of runs from 1 to 100 · nothing was granted'
    let composed: ReturnType<typeof composeCloudCiArgs>
    try {
      composed = composeCloudCiArgs(saved.profile, { target: machine.target, ...(machine.capUsd === undefined ? {} : { capUsd: machine.capUsd }), ...(machine.vast?.maxNetworkUsd === undefined ? {} : { maxNetworkUsd: machine.vast.maxNetworkUsd }), maxSeconds: saved.profile.limits.maxSeconds, maxShards: saved.profile.shards?.total ?? 1 })
    } catch (error) { return `${errorMessage(error)} · nothing was granted` }
    const start = await startCard(repo, composed.args)
    if ('refused' in start) return `${start.refused} · nothing was granted`
    const ceiling = machine.vast?.maxHourlyUsd
    const granted = await question({ step: 'rent-confirm', title: 'Grant this session CI runs', found: start.card[0]!, lines: [
      ...start.card.slice(1),
      ...(ceiling === undefined ? [] : [`CEILING · a run rents only when the machine is ${money(ceiling)}/hr or less then${check.hourly !== undefined && check.hourly > ceiling ? ` · it is ${money(check.hourly)}/hr now, so a run asked for now is refused` : ''}`]),
      words.grants(runs),
      words.grantKeys,
      words.grantDollars,
      'STOP · a run under RUNNERS here, or with mercury cloud down <runner> · the grant ends with this session, or when you take it back here',
    ], willRun: 'Nothing is rented now. A run starts when you ask for one in the chat.', rows: [{ value: 'grant', label: `Grant ${plural(runs, 'run')} on ${machine.target}` }, { value: 'cancel', label: 'Cancel' }] })
    if (granted !== 'grant') return ''
    const pinned = await grantHost(session)
    if ('refused' in pinned) return `${pinned.refused} · nothing was granted`
    const grant: CiGrant = { ...pinned, session, repo, logDir: scratchpadDirFor(workspace.originalCwd, session), digest: saved.digest, target: machine.target, ...(machine.capUsd === undefined ? {} : { capUsd: machine.capUsd }), ...(machine.vast?.maxHourlyUsd === undefined ? {} : { vast: { ...(machine.vast.askId === undefined ? {} : { askId: machine.vast.askId }), maxHourlyUsd: machine.vast.maxHourlyUsd, ...(machine.vast.maxNetworkUsd === undefined ? {} : { maxNetworkUsd: machine.vast.maxNetworkUsd }) } }), maxSeconds: composed.maxSeconds, maxShards: composed.shards, runs, runsLeft: runs }
    await grantCi(grant, startCi)
    const receipt = await connector.sendWords(`${renderCloudCiSkill(saved.profile, { target: machine.target })}\n${words.ready(machine.target, runs)}`, { metaFrom: { command: 'cloud' } })
    return { ok: true, words: `CI is set up for this session on ${machine.target} · ${plural(runs, 'run')} · ${receipt.state === 'refused' ? 'the session did not take the note (' + receipt.detail + '): tell it to run mercury cloud ci' : 'ask for a run in the chat'}` }
  }

  const startAgent = async (): Promise<LlmHostResult | string> => {
    const connector = getFocusedSessionConnector()
    const inside = await callerInsideMercury()
    if (inside !== null) return words.inside(inside)
    if (!await turnedOn()) return 'Cloud runners stay off · nothing was started'
    const repo = await repoOf(connector.workspace().cwd)
    if (repo === undefined) return words.notARepo
    const machine = await chooseMachine(undefined)
    if (!machine) return ''
    let maxNetworkUsd: number | undefined
    if (machine.vast !== undefined) {
      const bound = await askNetworkLimit('nothing was started')
      if (bound === null) return ''
      if (typeof bound === 'string') return bound
      maxNetworkUsd = bound
    }
    const task = (await typed('cloud-task', 'What should the agent do?', 'It gets your committed work only, so commit first. It runs without permission prompts as the SSH user on that machine.', '') ?? '').trim()
    if (task === '') return ''
    const model = await typed('cloud-model', 'Model for the agent', 'This computer makes the agent’s model calls on your accounts. Blank uses your default model.', connector.modelFacts().effective)
    if (model === null) return ''
    const chosenModel = model.trim()
    const effectiveModel = chosenModel ? parseUserSpecifiedModel(chosenModel) : connector.modelFacts().effective
    const budget = usd(await typed('cloud-budget', 'Model budget, in USD', 'No new call once the agent’s model calls have cost this. Up to 4 calls already running can pass it.', '5') ?? '')
    if (budget === undefined) return signal.aborted ? '' : 'Give a budget above zero · nothing was started'
    let maxCalls: number | undefined
    if (modelPricingBasis(effectiveModel) === 'unpriced') {
      const count = Number((await typed('cloud-max-calls', 'Model call limit', `Mercury has no price for ${effectiveModel}, so a dollar budget cannot limit it. No new call after this many.`, '60') ?? '').trim())
      if (!Number.isInteger(count) || count < 1) return signal.aborted ? '' : 'Give a whole number of model calls, one or more · nothing was started'
      maxCalls = count
    }
    const args = ['agent', '--target', machine.target, ...(machine.capUsd === undefined ? [] : ['--cap-usd', String(machine.capUsd)]), ...(maxNetworkUsd === undefined ? [] : ['--max-network-usd', String(maxNetworkUsd)]), '--model-budget', String(budget), ...(maxCalls === undefined ? [] : ['--max-calls', String(maxCalls)]), ...(chosenModel ? ['--model', chosenModel] : []), '--', task]
    const stop = new AbortController()
    const sink = lineSink()
    let card: string[] = []
    let runner = ''
    let leased: (id: string) => void = () => {}
    const lease = new Promise<string>(resolve => { leased = resolve })
    const closing = (): void => { if (runner === '') stop.abort(new Error('cancelled')) }
    signal.addEventListener('abort', closing, { once: true })
    const run = cloudCommand(args, {
      cwd: repo, mode: 'ask', signal: stop.signal,
      confirm: async asked => (await question({ step: 'rent-confirm', title: 'Start this agent', found: card[0] ?? '', lines: card.slice(1), willRun: asked, rows: [{ value: 'start', label: 'Start the agent' }, { value: 'cancel', label: 'Cancel' }] })) === 'start',
      screen: { out: sink.out, tell: told => { card = told.split('\n') } },
      write: line => { const read = JSON.parse(line) as { type?: string; runner?: string }; if (read.type === 'lease' && read.runner) { runner = read.runner; leased(runner) } },
    })
    void run.then(() => {
      if (runner !== '') void connector.sendWords(words.agentEnded(runner, sink.lines.at(-1) ?? 'no closing line'), { metaFrom: { command: 'cloud' } })
    })
    const id = await Promise.race([lease, run.then(() => '')])
    signal.removeEventListener('abort', closing)
    if (id === '') return sink.lines.slice(-3).join(' · ') || 'Nothing was started.'
    void connector.sendWords(words.agentStarted(id, machine.target), { metaFrom: { command: 'cloud' } })
    return { ok: true, words: words.agentRuns(id, machine.target) }
  }

  const openRunner = async (id: string): Promise<string> => {
    for (;;) {
      let record: RunnerRecord
      try { record = readRunnerRecord(id) } catch { return 'That runner is no longer on record.' }
      const standing = standingOf(record, Date.now())
      const target = resolveTarget(record, listBoxes())
      const live = standing === 'running'
      const ending = record.vendor === 'modal' ? 'the sandbox is ended' : record.vendor === 'vast' ? 'the machine is destroyed' : 'Mercury removes its folder and the machine stays on'
      const picked = await question({ step: 'cloud-runner', title: `${target} · ${id.slice(0, 12)}`, found: [standing === 'ended' ? endedWords(record.reason) : live ? 'running · ends by ' + clock(record.expiresAt) : 'needs clearing', id].join(' · '), willRun: '', rows: [
        { value: 'log', label: live ? 'Follow it' : 'Read its log' },
        ...(standing === 'ended' ? [] : [{ value: 'stop', label: `Stop it now · ${ending}` }]),
        { value: 'back', label: 'Back' },
      ] })
      if (!picked || picked === 'back') return ''
      if (picked === 'stop') {
        const sink = lineSink()
        await cloudCommand(['down', id], { screen: { out: sink.out, tell: () => {} } })
        return sink.lines.join(' · ')
      }
      for (;;) {
        const lines = cloudLogLines(id, 160)
        const following = standingOf(readRunnerRecord(id), Date.now()) === 'running'
        const left = await liveQuestion({ step: 'pod-logs', tail: true, title: `${target} · ${id.slice(0, 12)} · log`, found: lines.join('\n') || 'No lines yet.', willRun: '', rows: [] }, following)
        if (left !== undefined) break
      }
      if (signal.aborted) return ''
    }
  }

  const openBox = async (name: string): Promise<string> => {
    const box = readBox(name)
    if (!box) return `box:${name} is no longer saved.`
    const picked = await question({ step: 'cloud-box', title: 'box:' + name, found: `${boxTargetSummary(box)} · a machine you already run`, willRun: 'Mercury rents nothing there and never powers it off.', rows: [{ value: 'check', label: 'Check it answers and has what a runner needs' }, { value: 'forget', label: 'Forget this computer' }, { value: 'back', label: 'Back' }] })
    if (picked === 'check') { say('box:' + name, 'Checking…'); return (await ready({ target: 'box:' + name }, 3600)).words }
    if (picked !== 'forget' || !await yes(`Forget box:${name}? Only its saved address is removed, here and in /llmhost. The machine is untouched.`, 'Yes · forget it')) return ''
    removeBox(name)
    return `box:${name} is forgotten`
  }

  let note = ''
  let query = ''
  let landing: string | undefined
  for (;;) {
    if (signal.aborted) return closed
    const session = getFocusedSessionConnector().sessionId()
    const list = cloudList(session, Date.now(), landing)
    const choice = await liveQuestion({ step: 'cloud', title: words.opening, found: note, willRun: '', search: { placeholder: words.search, query }, list })
    if (choice === undefined || choice === 'refresh') continue
    if (choice === null) return closed
    if (choice.startsWith('search:')) { query = choice.slice(7); continue }
    landing = choice.startsWith('connect:') || choice.startsWith('key:') ? 'heading:cloud:' + choice.slice(choice.indexOf(':') + 1) : choice === 'mode' ? 'heading:cloud:mode' : choice === 'add-box' ? 'heading:cloud:computers' : choice
    let next: LlmHostResult | string = ''
    try {
      if (choice === 'mode') next = await changeMode()
      else if (choice === 'ci') next = await setUpCi()
      else if (choice === 'agent') next = await startAgent()
      else if (choice === 'add-box') next = await addBox()
      else if (choice.startsWith('runner:')) next = await openRunner(choice.slice(7))
      else if (choice.startsWith('box:')) next = await openBox(choice.slice(4))
      else if (choice.startsWith('connect:')) next = await connect(choice.slice(8) as Rented) ? words.keySaved : ''
      else if (choice.startsWith('key:')) next = await manageVendorKey(choice.slice(4) as Rented, question, emit, signal) ? 'The saved key changed' : ''
    } catch (error) {
      next = errorMessage(error)
    }
    if (typeof next !== 'string') return next
    note = next
  }
}
