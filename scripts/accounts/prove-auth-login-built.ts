#!/usr/bin/env bun
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { builtAuthLogin, startAnthropicStandIn } from '../lib/builtProduct.ts'
import { rootVars, textOf, visitAsTab, type TabVisit } from '../lib/signInTab.ts'
import { skipProof } from '../lib/captureDriver.ts'

const FIX = 'change the save step `mercury auth login` hands the flow (`settle` in authLogin, src/commands/verbs/auth.ts) or the flow that awaits it (src/models/sign-in/oauth/index.ts); the head and ground come from signInPageLook in src/screen/widgets/signInPageLook.ts'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = '', fix = FIX): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${[detail, fix].filter(part => part !== '').join(' | ')}`}`)
}

if (process.platform === 'win32') {
  skipProof('auth-login-built', 'the browser this proof hands the product is a POSIX shell script; the loopback rows of scripts/accounts/prove-sign-in-listeners-answer.ts cover Windows')
}

const standIn = startAnthropicStandIn()

type Login = { tab: TabVisit; storedAtPage: string; status: number | null; stdout: string; stderr: string }
async function login(config: Record<string, unknown>): Promise<Login> {
  const run = await builtAuthLogin(standIn, { config })
  const tab = run.address === '' ? { hops: [], url: '', status: 0, headers: new Headers(), body: '' } : await visitAsTab(run.address)
  const credentials = join(run.configDir, '.credentials.json')
  const store = existsSync(credentials) ? (JSON.parse(readFileSync(credentials, 'utf8')) as { claudeAiOauth?: { refreshToken?: unknown } }) : {}
  const storedAtPage = typeof store.claudeAiOauth?.refreshToken === 'string' ? store.claudeAiOauth.refreshToken : '(none)'
  return { tab, storedAtPage, ...(await run.ended) }
}

const titleOf = (visit: TabVisit): string => /<title>(.*?)<\/title>/.exec(visit.body)?.[1] ?? `(no page, status ${visit.status})`
const rowOf = (visit: TabVisit, label: string): string => textOf(new RegExp(`<dt>${label}</dt><dd>(.*?)</dd>`).exec(visit.body)?.[1] ?? '(no row)').replace(/\s+/g, ' ').trim()
const headOf = (visit: TabVisit): string => {
  const heads = (['light', 'dark'] as const).map(prefers => {
    const vars = rootVars(visit.body, prefers)
    return [vars['--bg'], vars['--h-main'], vars['--terra'], vars['--claw']].join(' ')
  })
  return heads[0] === heads[1] ? heads[0]! : heads.join(' | ')
}

try {
  console.log('`mercury auth login` on the built bundle, against a loopback stand-in for the provider')
  const configured = await login({ theme: 'dark', defaultCritter: 'jellyfish' })
  check('the verb saves the credentials before the tab is told connected and saved, then says it is signed in', configured.status === 0 && configured.stdout.includes('Signed in') && configured.tab.status === 200 && titleOf(configured.tab) === 'Connected - Anthropic - Mercury' && rowOf(configured.tab, 'Credentials') === 'Saved locally for Mercury CLI' && configured.storedAtPage === standIn.refreshToken, `exit ${configured.status} | ${titleOf(configured.tab)} | Credentials: ${rowOf(configured.tab, 'Credentials')} | store when the page came: ${configured.storedAtPage} | ${configured.stderr.slice(-300)}`)
  check("with no screen running, the verb's page takes the configured theme and variant: the jellyfish band on the dark ground, whatever the browser prefers", headOf(configured.tab) === '#0D181B #EDE8DD #6FC7E8 #3F7E96' && configured.tab.body.includes('<meta name="color-scheme" content="dark">'), headOf(configured.tab))
  const plain = await login({})
  check("with no theme and no variant configured, the verb's page takes the default head on the dark ground", plain.status === 0 && headOf(plain.tab) === '#0D181B #EDE8DD #DD4444 #7B3232', `exit ${plain.status} | ${headOf(plain.tab)} | ${plain.stderr.slice(-300)}`)
  standIn.modes.roles = 'hold'
  const rolesBefore = standIn.asked.roles
  const held = await builtAuthLogin(standIn)
  let exited = false
  void held.ended.then(() => { exited = true })
  const noPage: TabVisit = { hops: [], url: '', status: 0, headers: new Headers(), body: '' }
  const tab = await Promise.race([visitAsTab(held.address), new Promise<TabVisit>(resume => setTimeout(() => resume(noPage), 5_000))])
  for (const deadline = Date.now() + 10_000; standIn.asked.roles === rolesBefore && Date.now() < deadline; ) await new Promise(resume => setTimeout(resume, 25))
  const waitedOnRoles = standIn.asked.roles > rolesBefore && !exited
  standIn.release()
  standIn.modes.roles = 'absent'
  const heldEnd = await held.ended
  check("the verb's tab is answered once the credentials are saved, while the roles request is still unanswered; the verb answers it before it exits", tab.status === 200 && titleOf(tab) === 'Connected - Anthropic - Mercury' && waitedOnRoles && heldEnd.status === 0 && heldEnd.stdout.includes('Signed in'), `${tab.status === 0 ? 'no page 5 s after the callback, with the roles request held' : `${tab.status} ${titleOf(tab)}`} | roles asked ${standIn.asked.roles - rolesBefore}, the verb ${waitedOnRoles ? 'still running' : 'already gone'} then | exit ${heldEnd.status}`)
} catch (error) {
  check('the built bundle can be driven', false, error instanceof Error ? error.message : String(error), '')
} finally {
  standIn.stop()
}

console.log(`\n ${checks} checks, ${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
