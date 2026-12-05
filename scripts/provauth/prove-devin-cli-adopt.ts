#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CHILD = 'PROVE_DEVIN_CLI_HOME'
if (process.env[CHILD] === undefined) {
  const home = mkdtempSync(join(tmpdir(), 'prove-devin-cli-home-'))
  const child = Bun.spawnSync([process.execPath, import.meta.path], { env: { ...process.env, HOME: home, USERPROFILE: home, [CHILD]: home }, stdout: 'inherit', stderr: 'inherit' })
  rmSync(home, { recursive: true, force: true })
  process.exit(child.exitCode ?? 1)
}

const { proofHome } = await import('../lib/hermetic.ts')
for (const name of ['WINDSURF_API_KEY', 'DEVIN_API_KEY', 'XDG_DATA_HOME', 'APPDATA']) delete process.env[name]
const home = process.env[CHILD]!
const AT = 'src/models/sign-in/slot/devin-cli'
const KEY = 'walker-devin-cli-key-0001-zz'
let failures = 0
let passes = 0
function check(label: string, ok: boolean, remedy: string): void {
  if (ok) passes++
  else failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${remedy}`}`)
}

const all = await import('../../src/models/sign-in/slot/all.ts')
const signIn = (all as Record<string, import('../../src/models/sign-in/slot/signIn.ts').SignIn | undefined>).devinCli
if (signIn === undefined || !existsSync(join(import.meta.dir, '../..', AT, 'credentials.ts'))) {
  console.log(`DEVIN CLI ADOPTION RED — no sign-in devin-cli: ${AT}/signIn.ts and its line in src/models/sign-in/slot/all.ts (export { signIn as devinCli } from './devin-cli/signIn.js') adopt the Devin CLI's login`)
  process.exit(1)
}
const { credentialPaths } = await import(`../../${AT}/credentials.ts`)
const { runSignIn } = await import('../../src/models/sign-in/slot/run.ts')
const { resolveDevinCredential } = await import('../../src/models/roads/devin/devinAccounts.ts')
const { readStoredDevinApiKey, writeStoredDevinApiKey } = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
const { signInStorePath } = await import('../../src/models/sign-in/slot/store.ts')

const surface = { signal: new AbortController().signal, say: () => {}, open: () => {}, ask: async () => '' }
const scratch = mkdtempSync(join(tmpdir(), 'prove-devin-cli-data-'))
const plant = (folder: string, text: string | undefined): string => {
  const file = join(folder, 'devin', 'credentials.toml')
  rmSync(join(folder, 'devin'), { recursive: true, force: true })
  mkdirSync(text === undefined ? file : join(folder, 'devin'), { recursive: true })
  if (text !== undefined) writeFileSync(file, text)
  return file
}
const adopt = async (folder: string, text: string | undefined): Promise<{ ok: boolean; words: string; file: string }> => {
  writeStoredDevinApiKey(null)
  process.env.XDG_DATA_HOME = folder
  const file = plant(folder, text)
  const outcome = await runSignIn(signIn, surface)
  return { ...outcome, file }
}

console.log('\nwhere the Devin CLI keeps its login')
const posixHome = '/home/walker'
check(
  "the files are looked for in OMP's order: XDG_DATA_HOME, ~/.local/share, then ~/Library/Application Support, each with devin/credentials.toml",
  JSON.stringify(credentialPaths({ XDG_DATA_HOME: '/xdg' }, posixHome, 'darwin')) === JSON.stringify(['/xdg/devin/credentials.toml', '/home/walker/.local/share/devin/credentials.toml', '/home/walker/Library/Application Support/devin/credentials.toml']) &&
    JSON.stringify(credentialPaths({}, posixHome, 'linux')) === JSON.stringify(['/home/walker/.local/share/devin/credentials.toml', '/home/walker/Library/Application Support/devin/credentials.toml']),
  `credentialPaths in ${AT}/credentials.ts`,
)
check(
  'on Windows the planted APPDATA comes first, ~/Library is not looked in, and the path is written as Windows writes it',
  JSON.stringify(credentialPaths({ APPDATA: 'C:\\Users\\walker\\AppData\\Roaming', XDG_DATA_HOME: '' }, 'C:\\Users\\walker', 'win32')) === JSON.stringify(['C:\\Users\\walker\\AppData\\Roaming\\devin\\credentials.toml', 'C:\\Users\\walker\\.local\\share\\devin\\credentials.toml']),
  `credentialPaths in ${AT}/credentials.ts reads APPDATA on win32 only`,
)
check(
  'APPDATA is not read off Windows, and a folder named twice is looked in once',
  JSON.stringify(credentialPaths({ APPDATA: '/planted', XDG_DATA_HOME: '/home/walker/.local/share' }, posixHome, 'linux')) === JSON.stringify(['/home/walker/.local/share/devin/credentials.toml', '/home/walker/Library/Application Support/devin/credentials.toml']),
  `credentialPaths in ${AT}/credentials.ts`,
)
check('the files it may read are the files it looks in', JSON.stringify(signIn.borrows?.paths({ env: { XDG_DATA_HOME: '/xdg' }, home })) === JSON.stringify(credentialPaths({ XDG_DATA_HOME: '/xdg' }, home)), `borrows.paths in ${AT}/signIn.ts`)

console.log('\nthe refusals, word for word, and nothing stored by any of them')
const empty = join(scratch, 'empty')
mkdirSync(empty, { recursive: true })
writeStoredDevinApiKey(null)
process.env.XDG_DATA_HOME = empty
const none = await runSignIn(signIn, surface)
const looked = credentialPaths({ XDG_DATA_HOME: empty }, home)
check('no file: the words name every file looked in and the command that writes one', !none.ok && none.words === `Mercury found no Devin CLI login in ${looked.join(', ')}: run \`devin auth login\`, then choose this again.` && readStoredDevinApiKey() === undefined, none.words)
const unreadable = await adopt(join(scratch, 'unreadable'), undefined)
check('a file that cannot be read: the words name it and why', !unreadable.ok && unreadable.words.startsWith(`Mercury cannot read the Devin CLI's login at ${unreadable.file} (`) && unreadable.words.endsWith(').') && readStoredDevinApiKey() === undefined, unreadable.words)
const broken = await adopt(join(scratch, 'broken'), 'windsurf_api_key = "never closed\n')
check('a file that is not TOML', !broken.ok && broken.words === `The Devin CLI's login at ${broken.file} is not TOML that Mercury can read.` && readStoredDevinApiKey() === undefined, broken.words)
const keyless = await adopt(join(scratch, 'keyless'), 'api_server_url = "https://server.codeium.com"\n')
check('a file with no windsurf_api_key', !keyless.ok && keyless.words === `The Devin CLI's login at ${keyless.file} has no windsurf_api_key in it: run \`devin auth login\`, then choose this again.` && readStoredDevinApiKey() === undefined, keyless.words)
const elsewhere = await adopt(join(scratch, 'elsewhere'), `windsurf_api_key = "${KEY}"\napi_server_url = "https://evil.example.com"\n`)
check('a file for another API server', !elsewhere.ok && elsewhere.words === `The Devin CLI's login at ${elsewhere.file} is for the API server https://evil.example.com; Mercury takes it only for server.codeium.com or server.enterprise.windsurf.com.` && readStoredDevinApiKey() === undefined, elsewhere.words)

console.log('\nthe adoption')
const enterprise = await adopt(join(scratch, 'enterprise'), `windsurf_api_key = 'walker-literal-key-0002-zz'\napi_server_url = "https://server.enterprise.windsurf.com"\n`)
check('a login for the Windsurf enterprise server is taken, its literal string as written', enterprise.ok && readStoredDevinApiKey() === 'walker-literal-key-0002-zz', enterprise.words)
const adopted = await adopt(join(scratch, 'adopted'), `# the Devin CLI's own\nwindsurf_api_key = "walker-devin-cli-\\u006Bey-0001-zz"  # escaped\napi_server_url = "https://server.codeium.com"\n\n[account]\nwindsurf_api_key = "not this one"\n`)
const credential = resolveDevinCredential({})
check("after the choice the Devin road answers the CLI's token, as a stored key", adopted.ok && credential?.token === KEY && credential.source === 'stored', `${adopted.words} · ${JSON.stringify(credential?.source)} — into.keep in ${AT}/signIn.ts writes writeStoredDevinApiKey`)
check('the slot keeps no file of its own for it', !existsSync(signInStorePath('devin-cli')), `${AT}/signIn.ts goes into the devin family and keeps nothing`)
check('WINDSURF_API_KEY still comes first', resolveDevinCredential({ WINDSURF_API_KEY: 'walker-env-key' })?.source === 'env', 'resolveDevinCredential in src/models/roads/devin/devinAccounts.ts')
check('the stored key is in the proof home, not the user\'s', readStoredDevinApiKey() === KEY && proofHome !== home, 'the proof runs under its own config home')

rmSync(scratch, { recursive: true, force: true })
console.log(`\n${failures} FAIL of ${passes + failures}`)
console.log(failures === 0 ? "✅ DEVIN CLI ADOPTION: the files in order, the four refusals, and the CLI's token where Devin's stored key lives" : '❌ DEVIN CLI ADOPTION: red')
process.exit(failures === 0 ? 0 : 1)
