#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { proofHome } from '../lib/hermetic.ts'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { startStandInServer } from './lib/signInStandIn.ts'
import { standIn } from './fixtures/sign-ins/github-copilot.ts'

let failures = 0
let passes = 0
function check(label: string, ok: boolean, remedy: string): void {
  if (ok) passes++
  else failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${remedy}`}`)
}

const scratch = mkdtempSync(join(tmpdir(), 'sign-in-sign-out-'))
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }))
const userHome = join(scratch, 'user-home')
mkdirSync(userHome)
process.env.HOME = userHome
process.env.USERPROFILE = userHome
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
for (const name of ['MERCURY_MODEL', 'MERCURY_AUTH_SCOPE_DIR', 'ANTHROPIC_AUTH_TOKEN', 'MERCURY_OAUTH_TOKEN']) delete process.env[name]
const { ALL_PROVIDER_CREDENTIAL_ENV_VARS } = await import('../../src/models/sign-in/credentials/credentialEnvSpellings.js')
const { signInSharedEnvNames } = await import('../../src/models/sign-in/slot/list.js')
for (const name of [...ALL_PROVIDER_CREDENTIAL_ENV_VARS, ...signInSharedEnvNames()]) delete process.env[name]
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]']
const fetchBefore = globalThis.fetch
const stray: string[] = []
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const address = typeof input === 'string' || input instanceof URL ? String(input) : input.url
  if (LOOPBACK.includes(new URL(address).hostname)) return fetchBefore(input, init)
  stray.push(address)
  return new Response('the proof stays on loopback', { status: 599 })
}) as typeof fetch
const standIns = startStandInServer(async () => new Response('no turn runs in this proof', { status: 500 }))
standIns.serve(standIn)
process.env.MERCURY_SIGN_IN_STAND_IN = standIns.origin

const { enableConfigs } = await import('../../src/platform/settings/config.js')
enableConfigs()
const { saveGlobalConfig } = await import('../../src/platform/config/globalConfig.js')
saveGlobalConfig(config => ({ ...config, switchboardCapacity: { askedAt: Date.now(), allowed: true, recommendedSeats: 8 } }))
const workers = await import('../../src/daemon/concourse-workers/concourseWorkers.js')
const { persistModelChoice } = await import('../../src/commands/model/persistModelChoice.js')
const { getEngineModel } = await import('../../src/models/catalogue/engineModel.js')
const { resetComputedDefaultMemo } = await import('../../src/models/catalogue/computedDefault.js')
const { resetProviderSnapshotMemo } = await import('../../src/models/roads/modelRegistry.js')
const { deriveFamilySlotGroups, executeSlotRemoval } = await import('../../src/models/roads/accountSlots.js')
const usage = await import('../../src/models/roads/providerUsage.js')
const { switchDefaultProvider } = await import('../../src/models/facts/defaultProviderRung.js')
const { signOutCount, defaultPickCount } = await import('../../src/models/sign-in/account-ledger/signInLedger.js')
const { modelCheck } = await import('../../src/platform/health/sections/settings/model.js')

const VARIABLE = 'COPILOT_GITHUB_TOKEN'
const MODEL = 'compat/github-copilot/gpt-6.1-sol'
const LEDGER = 'compat-github-copilot'
const AT = 'signOutCounted in src/models/roads/providerUsage.ts names what a model\'s sign-outs are counted under (compatSharedVariableSignIn in src/models/roads/openaicompat/compatAccounts.ts for an endpoint), and recordSignOut in src/models/sign-in/account-ledger/signInLedger.ts counts that name'
const project = join(scratch, 'project')
const daemonDir = join(scratch, 'daemon')
mkdirSync(project)
mkdirSync(daemonDir)
const roster = { has: () => ({ present: false, alive: false, ready: false }), list: () => [], registerLongLived: () => ({ ok: true, pid: process.pid }), control: () => true, kill: () => true }
const admit = workers.makeConcourseAdmitHandler({ roster: () => roster as never, dir: daemonDir })
type Admitted = Awaited<ReturnType<typeof admit>>
const said = (answer: Admitted): string => (answer.ok ? `${answer.modelId} · ${answer.note ?? 'no note'}` : answer.error)
const ended = (answer: Admitted): string => {
  const sessionId = answer.ok ? answer.sessionId : ''
  workers.updateConcourseWorkers(all => {
    for (const rec of Object.values(all)) {
      if (rec.sessionId !== sessionId) continue
      rec.endedAt = Date.now()
      mkdirSync(dirname(workers.concourseTranscriptPath(rec)), { recursive: true })
      writeFileSync(workers.concourseTranscriptPath(rec), '')
    }
  }, daemonDir)
  return sessionId
}
const fresh = (): void => {
  resetProviderSnapshotMemo()
  resetComputedDefaultMemo()
}
const environmentRow = () => deriveFamilySlotGroups().flatMap(group => group.slots).find(slot => slot.id === 'openai-compat:github-copilot:env-token')

try {
  console.log(`\n1 · ${VARIABLE} alone: GitHub Copilot's rows run when named, and a sign-out of its environment row withdraws what was chosen before it`)
  process.env.DEEPSEEK_API_KEY = 'fixture-deepseek-key-for-the-resume'
  process.env[VARIABLE] = standIn.shared![VARIABLE]!
  fresh()
  const named = await admit({ workspaceDir: project, modelKey: MODEL })
  check('premise: a session the user names on a Copilot row is born on it, on the variable', named.ok && named.modelId === MODEL && usage.choiceSignOuts(MODEL) === 0, `${said(named)} · counted ${String(usage.choiceSignOuts(MODEL))}`)
  const savedBefore = persistModelChoice(MODEL)
  check('premise: /model saves that row as the default, and the pick is recorded under the endpoint', savedBefore.outcome === 'saved' && getEngineModel() === MODEL && defaultPickCount(LEDGER) === 0 && !usage.savedDefaultWithdrawn(MODEL), `${savedBefore.sentence} · getEngineModel ${getEngineModel()}`)
  const namedId = ended(named)
  const row = environmentRow()
  const removal = row === undefined ? undefined : executeSlotRemoval(row)
  check('removing its environment row in /accounts says the variable is the user\'s to unset, and counts one sign-out of the endpoint', removal?.mutated === false && removal.note === `${VARIABLE} is set in your shell — unset it in your shell to remove; Mercury never edits your environment` && signOutCount(LEDGER) === 1 && signOutCount('openai-compat') === 0, `${removal?.note ?? 'GitHub Copilot has no environment row'} · ${signOutCount(LEDGER)} — routeSlotRemoval in src/models/roads/account-slots/removal.ts records signOutNameOf(slot)`)
  fresh()
  const resumed = await admit({ workspaceDir: project, resumeSessionId: namedId })
  check(`after it the resume of that session continues on the neutral default with the note, and not on the Copilot row (base: ${MODEL} with no note, so the next prompt runs on the variable)`, resumed.ok && resumed.modelId !== MODEL && (resumed.note ?? '').startsWith(`GitHub Copilot was signed out after the session's model ${MODEL} was chosen, and ${VARIABLE} is set, not a sign-in — it continues on `) && (resumed.note ?? '').includes('(the neutral default); /model chooses'), `${said(resumed)} — ${AT}`)
  const unnamed = await admit({ workspaceDir: project })
  check(`the default saved with /model before the sign-out does not outlive it: an unnamed launch is not born on the Copilot row (base: ${MODEL})`, unnamed.ok && unnamed.modelId !== MODEL && getEngineModel() !== MODEL && usage.savedDefaultWithdrawn(MODEL) && usage.passedOverDefaultWords(MODEL) === `${VARIABLE} is set, not a sign-in, and no pick of GitHub Copilot is recorded since it was signed out`, `${said(unnamed)} · getEngineModel ${getEngineModel()} · ${usage.passedOverDefaultWords(MODEL)} — savedDefaultWithdrawn in src/models/roads/providerUsage.ts`)
  const pins = await modelCheck().run()
  check('/health\'s model pins row says the saved default is passed over and names the word /defaultprovider takes', pins.status === 'info' && (pins.evidence ?? '').endsWith(`settings pin ${MODEL} is passed over: ${VARIABLE} is set, not a sign-in, and no pick of GitHub Copilot is recorded since it was signed out`) && pins.detail === '/model or /defaultprovider compat picks it again.', `${pins.status} · ${pins.evidence} · ${pins.detail} — modelCheck in src/platform/health/sections/settings/model.ts, defaultProviderWord in src/models/facts/defaultProviderRung.ts`)
  const stale = usage.runWithModelChoice(MODEL, 0, () => usage.withdrawnRequestFamily(MODEL))
  const current = usage.runWithModelChoice(MODEL, usage.choiceSignOuts(MODEL), () => usage.withdrawnRequestFamily(MODEL))
  check('a request under the choice made before the sign-out is withdrawn, and one under a choice made after it is not', stale === 'openai-compat' && current === undefined && usage.withdrawnChoiceWords(MODEL, MODEL) === `GitHub Copilot was signed out after ${MODEL} was chosen, and ${VARIABLE} is set, not a sign-in`, `${String(stale)} · ${String(current)} · ${usage.withdrawnChoiceWords(MODEL, MODEL)} — withdrawnRequestFamily in src/models/roads/providerUsage.ts, asked by compatCallModel in src/models/roads/openaicompat/compatCallModel.ts before any request`)
  const namedAfter = await admit({ workspaceDir: project, modelKey: MODEL })
  check('a session the user names on the Copilot row after the sign-out is born on it, as /model does', namedAfter.ok && namedAfter.modelId === MODEL, said(namedAfter))
  const namedResumed = await admit({ workspaceDir: project, resumeSessionId: ended(namedAfter) })
  check('and with no sign-out since, its resume continues on that row with no note', namedResumed.ok && namedResumed.modelId === MODEL && namedResumed.note === undefined, said(namedResumed))
  const savedAfter = persistModelChoice(MODEL)
  fresh()
  check('a default saved with /model after the sign-out stands', savedAfter.outcome === 'saved' && getEngineModel() === MODEL && defaultPickCount(LEDGER) === 1 && !usage.savedDefaultWithdrawn(MODEL), `${savedAfter.sentence} · getEngineModel ${getEngineModel()}`)

  console.log('\n2 · /defaultprovider compat is the user\'s word for the endpoints on a variable, and a sign-out withdraws it')
  const switched = switchDefaultProvider('openai-compat')
  fresh()
  const byWord = usage.anyProviderSignedIn() && !usage.namedOnlyFamilies().has('openai-compat')
  const rowAgain = environmentRow()
  if (rowAgain !== undefined) executeSlotRemoval(rowAgain)
  fresh()
  check('with the switch the compat family counts as signed in on the variable; after the sign-out it is a named-only family again, and the default saved before it is passed over', switched && byWord && signOutCount(LEDGER) === 2 && usage.namedOnlyFamilies().has('openai-compat') && usage.savedDefaultWithdrawn(MODEL) && getEngineModel() !== MODEL, `switched ${switched} · by word ${byWord} · ${signOutCount(LEDGER)} · named only ${[...usage.namedOnlyFamilies()].join(', ')} — recordSignOut in src/models/sign-in/account-ledger/signInLedger.ts stamps the openai-compat switch when it counts an endpoint`)
  const switchedAgain = switchDefaultProvider('openai-compat')
  fresh()
  check('a switch made after the sign-out is a new word: the saved default stands again', switchedAgain && !usage.savedDefaultWithdrawn(MODEL) && getEngineModel() === MODEL, `getEngineModel ${getEngineModel()}`)

  console.log('\n3 · a sign-in with a variable of its own, and a family, are counted as before')
  check('a key host and a sign-in that reads no variable of another tool have no count', usage.choiceSignOuts('compat/deepinfra/any') === undefined && usage.choiceSignOuts('compat/kilo/any') === undefined && usage.choiceSignOuts('deepseek-chat') === undefined, `${String(usage.choiceSignOuts('compat/deepinfra/any'))} · ${String(usage.choiceSignOuts('compat/kilo/any'))}`)
  check('Amazon Bedrock is counted under its family', usage.choiceSignOuts('bedrock/global.amazon.ergo-1.0') === signOutCount('bedrock'), String(usage.choiceSignOuts('bedrock/global.amazon.ergo-1.0')))
  check('nothing left loopback', stray.length === 0, stray.join(', '))
} finally {
  delete process.env[VARIABLE]
  delete process.env.DEEPSEEK_API_KEY
  globalThis.fetch = fetchBefore
  standIns.close()
}

console.log(failures === 0 ? `\nSIGN-OUT COUNTERS GREEN — a model chosen on a sign-in that stands on another tool's variable does not outlive its sign-out (${passes} checks; home ${proofHome})` : `\nSIGN-OUT COUNTERS RED — ${failures} failing of ${passes + failures}`)
process.exit(failures === 0 ? 0 : 1)
