#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'prove-mantle-sigv4-home-'))
process.env.HOME = home
process.env.USERPROFILE = home
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const { proofHome } = await import('../lib/hermetic.ts')
const AWS_NAMES = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK', 'AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_PROFILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_CONFIG_FILE', 'AWS_ROLE_ARN', 'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_ROLE_SESSION_NAME']
for (const name of AWS_NAMES) delete process.env[name]
const AT = 'src/models/sign-in/slot/bedrock-mantle'
let failures = 0
let passes = 0
function check(label: string, ok: boolean, remedy: string): void {
  if (ok) passes++
  else failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${remedy}`}`)
}

if (!existsSync(join(import.meta.dir, '../..', AT, 'sigv4.ts'))) {
  console.log(`BEDROCK MANTLE SIGV4 RED — ${AT}/sigv4.ts is missing: bedrock-mantle signs with AWS credentials through its own signer, from the environment and from the AWS CLI's chain`)
  process.exit(1)
}
type Wired = import('../../src/models/sign-in/slot/signIn.ts').SignIn & { wire: NonNullable<import('../../src/models/sign-in/slot/signIn.ts').SignIn['wire']> }
const { signedHeaders } = await import(`../../${AT}/sigv4.ts`)
const { signIn } = (await import(`../../${AT}/signIn.ts`)) as { signIn: Wired }
const { AWS_KEYS, KEY, ROLE_ARN, SSO, WEB_IDENTITY_TOKEN, standIn } = await import('./fixtures/sign-ins/bedrock-mantle.ts')
const { startStandInServer } = await import('./lib/signInStandIn.ts')
const { runSignIn } = await import('../../src/models/sign-in/slot/run.ts')
const { freshSignIn } = await import('../../src/models/sign-in/slot/refresh.ts')
const { forgetSignIn, standingSignIn, storedSignIn } = await import('../../src/models/sign-in/slot/store.ts')
const { signInReading, signInTurn } = await import('../../src/models/sign-in/slot/road.ts')

const fetchBefore = globalThis.fetch
const stray: string[] = []
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const address = typeof input === 'string' || input instanceof URL ? String(input) : input.url
  if (['127.0.0.1', 'localhost', '[::1]'].includes(new URL(address).hostname)) return fetchBefore(input, init)
  stray.push(address)
  return new Response('the proof stays on loopback', { status: 599 })
}) as typeof fetch
const standIns = startStandInServer(async () => Response.json({ id: 'resp_walker', object: 'response', status: 'completed', output: [] }))
standIns.serve(standIn)
process.env.MERCURY_SIGN_IN_STAND_IN = standIns.origin

const REGION = 'us-east-1'
const HOST = `bedrock-mantle.${REGION}.api.aws`
const STS = `sts.${REGION}.amazonaws.com`
const aws = join(home, '.aws')
const cache = join(aws, 'sso', 'cache')
mkdirSync(cache, { recursive: true })
const credentialsFile = join(aws, 'credentials')
const configFile = join(aws, 'config')
const SOURCE = `[walker-source]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = ${AWS_KEYS.secret}\n`
const files = (credentials: string, config: string): void => {
  writeFileSync(credentialsFile, credentials)
  writeFileSync(configFile, config)
}
const surface = (typed: Readonly<Record<string, string>>) => ({ signal: new AbortController().signal, say: () => {}, open: () => {}, ask: async (field: { name: string }) => typed[field.name] ?? '' })
type Sent = typeof standIns.log
const signInWith = async (env: Readonly<Record<string, string>>, typed: Readonly<Record<string, string>> = { road: 'aws', region: '' }): Promise<{ ok: boolean; words: string; sent: Sent }> => {
  forgetSignIn('bedrock-mantle')
  for (const name of AWS_NAMES) delete process.env[name]
  Object.assign(process.env, env)
  const before = standIns.log.length
  const outcome = await runSignIn(signIn, surface(typed))
  return { ...outcome, ok: outcome.ok && storedSignIn('bedrock-mantle') !== undefined, sent: standIns.log.slice(before) }
}
const credentialOf = (seen: { headers: Headers }): string => /^AWS4-HMAC-SHA256 Credential=([^/]+)\/\d{8}\/[^/]+\/([^/]+)\//.exec(seen.headers.get('authorization') ?? '')?.slice(1, 3).join('/') ?? ''
const formOf = (seen: { body: string }): URLSearchParams => new URLSearchParams(seen.body)
const holding = (secret: string): string[] => readdirSync(proofHome, { recursive: true, encoding: 'utf8' }).filter(name => statSync(join(proofHome, name)).isFile() && readFileSync(join(proofHome, name), 'utf8').includes(secret))
const login = () => storedSignIn('bedrock-mantle')?.login

console.log("\nthe signer against AWS's published examples (https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sig-v4-header-based-auth.html)")
const EXAMPLE = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' }
const example = (url: string): Record<string, string> => signedHeaders({ url, method: 'GET' }, EXAMPLE, { region: REGION, service: 's3' }, Date.UTC(2013, 4, 24))
const listObjects = example('https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J')
check('GET ?max-keys=2&prefix=J: the credential, the signed headers and the signature are the ones AWS prints', listObjects.authorization === 'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7' && listObjects['x-amz-date'] === '20130524T000000Z', `${JSON.stringify(listObjects)} — signedHeaders in ${AT}/sigv4.ts`)
check('GET ?lifecycle, a query name with no value: the signature AWS prints', example('https://examplebucket.s3.amazonaws.com/?lifecycle').authorization.endsWith('Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543'), `canonicalQuery in ${AT}/sigv4.ts writes lifecycle=`)
const url = `https://${HOST}/openai/v1/responses`
const keys = { accessKeyId: AWS_KEYS.id, secretAccessKey: AWS_KEYS.secret }
const posted = signedHeaders({ url, method: 'POST', body: '{"model":"openai.gpt-6.2-sol"}' }, keys, { region: REGION, service: 'bedrock-mantle' }, Date.now())
const changed = await fetch(`${standIns.origin}/${HOST}/openai/v1/responses`, { method: 'POST', headers: posted, body: '{"model":"openai.gpt-6.2-astra"}' })
const elsewhere = await fetch(`${standIns.origin}/${HOST}/openai/v1/responses`, { method: 'POST', headers: signedHeaders({ url, method: 'POST', body: '{}' }, { ...keys, secretAccessKey: 'walker-another-secret' }, { region: REGION, service: 'bedrock-mantle' }, Date.now()), body: '{}' })
check('the stand-in refuses a body changed after it was signed, and a signature made with another secret: it signs again with the secret it knows', changed.status === 403 && elsewhere.status === 403 && posted['content-type'] === 'application/json', `${changed.status} · ${elsewhere.status} — signatureFault in scripts/provauth/fixtures/sign-ins/bedrock-mantle.ts`)

console.log('\nan Amazon Bedrock API key, typed')
const typedKey = await signInWith({}, { road: 'key', region: ' US-East-1 ', key: KEY })
const keyed = login()
const renewedKey = await freshSignIn(signIn, { force: true })
check('the key is checked as a bearer, kept with its Region, and a renewal hands the same key back', typedKey.ok && keyed?.accessToken === KEY && JSON.stringify(keyed.fields) === JSON.stringify({ region: REGION }) && typedKey.sent.length === 1 && typedKey.sent[0]!.headers.get('authorization') === `Bearer ${KEY}` && 'login' in renewedKey && renewedKey.login.accessToken === KEY, `${typedKey.words} — keyLogin and refresh in ${AT}/signIn.ts`)

console.log("\nthe AWS CLI's files: keys, their order, the Region, a renewal")
files(`# the AWS CLI's own\n[default]\naws_access_key_id = AKIAWALKERNOTTHIS000\naws_secret_access_key = walker-not-this-secret\n\n[walker]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = ${AWS_KEYS.secret}\n`, `[default]\nregion = eu-west-1\n\n[profile walker]\nregion = ${REGION}\naws_access_key_id = AKIAWALKERCONFIG0000\naws_secret_access_key = walker-config-not-this\ns3 =\n  max_concurrent_requests = 20\n`)
const fromFiles = await signInWith({ AWS_PROFILE: 'walker' })
const stored = storedSignIn('bedrock-mantle')
check('AWS_PROFILE names the profile; its keys come from the credentials file ahead of the config file, its Region from the config file', fromFiles.ok && stored?.login.accessToken === AWS_KEYS.id && stored.login.secrets?.secretAccessKey === AWS_KEYS.secret && stored.login.expiresAtMs === undefined && JSON.stringify(stored.login.fields) === JSON.stringify({ road: 'aws', region: REGION, profile: 'walker' }), `${fromFiles.words} · ${JSON.stringify(stored?.login.fields)} — awsProfile in ${AT}/awsFiles.ts`)
check("the sign-in is the AWS CLI's login, kept mode 600, and its check was signed, with no bearer", stored?.borrowed === true && (process.platform === 'win32' || (statSync(join(proofHome, readdirSync(proofHome).find(name => name.includes('bedrock-mantle')) ?? '')).mode & 0o777) === 0o600) && fromFiles.sent.length === 1 && credentialOf(fromFiles.sent[0]!) === `${AWS_KEYS.id}/bedrock-mantle`, `${JSON.stringify(fromFiles.sent.map(seen => `${seen.method} ${seen.path} ${seen.headers.get('authorization')?.slice(0, 40)}`))} — profileLogin in ${AT}/signIn.ts`)
let before = standIns.log.length
const reading = await signInReading(signIn)
const listed = standIns.log.slice(before)
check('its models are listed by a signed GET /v1/models', reading.models.includes('openai.gpt-6.1-terra') && !reading.models.includes('openai.gpt-oss-120b') && listed.length === 1 && credentialOf(listed[0]!) === `${AWS_KEYS.id}/bedrock-mantle`, `${reading.models.join(', ')} — wire.list in ${AT}/signIn.ts signs through sign`)
before = standIns.log.length
const turned = await signInTurn(signIn, 'openai.gpt-6.2-sol', new AbortController().signal).wrapFetch(globalThis.fetch)(url, { method: 'POST', headers: { authorization: `Bearer ${AWS_KEYS.id}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'openai.gpt-6.2-sol', input: 'hello', stream: true }) })
const turnSent = standIns.log.slice(before)
check("a turn's request is signed with its body, and the bearer the road writes never leaves", turned.status === 200 && turnSent.length === 1 && credentialOf(turnSent[0]!) === `${AWS_KEYS.id}/bedrock-mantle` && !turnSent.some(seen => [...seen.headers].some(([, value]) => value.includes('Bearer') || value.includes(AWS_KEYS.secret))), `${turned.status} ${await turned.text()} — signedFetch in src/models/sign-in/slot/reach.ts with wire.sign`)
files(`[walker]\naws_access_key_id = AKIAWALKERROTATED001\naws_secret_access_key = walker-rotated-secret\n`, `[profile walker]\nregion = ${REGION}\n`)
before = standIns.log.length
const rotated = await freshSignIn(signIn, { force: true })
check('a renewal reads the files again: keys rotated there stand in Mercury with no second sign-in and no request', 'login' in rotated && rotated.login.accessToken === 'AKIAWALKERROTATED001' && login()?.secrets?.secretAccessKey === 'walker-rotated-secret' && standIns.log.length === before, `${JSON.stringify('login' in rotated ? rotated.login.fields : rotated)} — refresh in ${AT}/signIn.ts`)
files('', '')
const gone = await freshSignIn(signIn, { force: true })
check('a profile gone from the files ends the sign-in, in words that say so', 'refusal' in gone && gone.refusal.includes('Mercury found no access keys for the AWS profile walker') && standingSignIn(signIn, {}).state === 'ended', JSON.stringify(gone))
forgetSignIn('bedrock-mantle')
check("signing out removes Mercury's copy and leaves the AWS CLI's files as they were", holding('walker-rotated-secret').length === 0 && standingSignIn(signIn, {}).state === 'absent', holding('walker-rotated-secret').join(', '))
files(`[walker]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = ${AWS_KEYS.secret}\naws_session_token = ${AWS_KEYS.session}\n`, '')
const withSession = await signInWith({ AWS_PROFILE: 'walker' }, { road: 'aws', region: ' US-East-1 ' })
check('a session token in the profile is kept beside the secret and rides every request, signed', withSession.ok && login()?.secrets?.sessionToken === AWS_KEYS.session && withSession.sent.every(seen => seen.headers.get('x-amz-security-token') === AWS_KEYS.session), withSession.words)
const elsewhereFiles = join(home, 'elsewhere')
mkdirSync(elsewhereFiles, { recursive: true })
writeFileSync(join(elsewhereFiles, 'keys'), `[default]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = ${AWS_KEYS.secret}\n`)
writeFileSync(join(elsewhereFiles, 'settings'), `[default]\nregion = ${REGION}\n`)
const movedEnv = { AWS_SHARED_CREDENTIALS_FILE: join(elsewhereFiles, 'keys'), AWS_CONFIG_FILE: join(elsewhereFiles, 'settings') }
const moved = await signInWith(movedEnv)
check('AWS_SHARED_CREDENTIALS_FILE and AWS_CONFIG_FILE move both files, and with no AWS_PROFILE the profile is default', moved.ok && login()?.fields?.profile === 'default' && JSON.stringify(signIn.borrows?.paths({ env: movedEnv, home, fields: {} })) === JSON.stringify([join(elsewhereFiles, 'keys'), join(elsewhereFiles, 'settings')]), `${moved.words} — awsFilePaths in ${AT}/awsFiles.ts`)

console.log('\nroles through STS AssumeRole')
const ROLE = `[profile walker-role]\nrole_arn = ${ROLE_ARN}\nsource_profile = walker-source\nrole_session_name = walker-session\nduration_seconds = 1800\nexternal_id = walker-external\nregion = ${REGION}\n`
files(SOURCE, ROLE)
const role = await signInWith({ AWS_PROFILE: 'walker-role' })
const assumed = role.sent.find(seen => seen.host === STS)
const roleForm = assumed === undefined ? new URLSearchParams() : formOf(assumed)
const roleLogin = login()
check('role_arn with source_profile: AssumeRole is signed for sts with the source keys and names the role, the session, the duration and the external id', role.ok && credentialOf(assumed!) === `${AWS_KEYS.id}/sts` && roleForm.get('Action') === 'AssumeRole' && roleForm.get('RoleArn') === ROLE_ARN && roleForm.get('RoleSessionName') === 'walker-session' && roleForm.get('DurationSeconds') === '1800' && roleForm.get('ExternalId') === 'walker-external' && assumed!.headers.get('content-type') === 'application/x-www-form-urlencoded', `${role.words} · ${assumed?.body} — assumeRole in ${AT}/sts.ts`)
check("the role's credentials are stored with their expiry, the source keys are not, and the check is signed with the role's", roleLogin?.accessToken.startsWith('ASIAWALKER') === true && Math.abs((roleLogin.expiresAtMs ?? 0) - Date.now() - 3_600_000) < 60_000 && typeof roleLogin.secrets?.sessionToken === 'string' && !JSON.stringify(roleLogin).includes(AWS_KEYS.secret) && credentialOf(role.sent.at(-1)!) === `${roleLogin.accessToken}/bedrock-mantle`, JSON.stringify(roleLogin?.fields))
const renewedRole = await freshSignIn(signIn, { force: true })
check('a renewal assumes the role again from the files and stores the new credentials', 'login' in renewedRole && renewedRole.login.accessToken !== roleLogin?.accessToken && renewedRole.login.accessToken.startsWith('ASIAWALKER'), JSON.stringify('login' in renewedRole ? renewedRole.login.fields : renewedRole))
files(SOURCE, `${ROLE}\n[profile walker-chain]\nrole_arn = ${ROLE_ARN}\nsource_profile = walker-role\nregion = ${REGION}\n`)
const chain = await signInWith({ AWS_PROFILE: 'walker-chain' })
const chained = chain.sent.filter(seen => seen.host === STS)
check('a chain of roles assumes each in turn, the second signed with the first one\'s credentials', chain.ok && chained.length === 2 && credentialOf(chained[0]!) === `${AWS_KEYS.id}/sts` && credentialOf(chained[1]!).startsWith('ASIAWALKER'), `${chain.words} · ${chained.map(credentialOf).join(' then ')}`)
files(`[walker-self]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = ${AWS_KEYS.secret}\n`, `[profile walker-self]\nrole_arn = ${ROLE_ARN}\nsource_profile = walker-self\nregion = ${REGION}\n`)
const self = await signInWith({ AWS_PROFILE: 'walker-self' })
check('a profile that is its own source_profile assumes the role with its own keys', self.ok && self.sent.filter(seen => seen.host === STS).length === 1 && credentialOf(self.sent.find(seen => seen.host === STS)!) === `${AWS_KEYS.id}/sts`, self.words)
files(SOURCE, `[profile walker-role]\nrole_arn = arn:aws:iam::111122223333:role/someone-else\nsource_profile = walker-source\nregion = ${REGION}\n`)
const refusedRole = await signInWith({ AWS_PROFILE: 'walker-role' })
check('STS refusing the role: the user reads who refused what and the two things to check, and nothing is stored', !refusedRole.ok && refusedRole.words === "AWS STS refused to let the AWS profile walker-role assume arn:aws:iam::111122223333:role/someone-else (HTTP 403, AccessDenied: the walker will not let these credentials assume arn:aws:iam::111122223333:role/someone-else): check the role's trust policy and that the profile's source credentials may call sts:AssumeRole on it, then sign in again.", refusedRole.words)

console.log('\nweb identity from the environment (AWS_ROLE_ARN, AWS_WEB_IDENTITY_TOKEN_FILE)')
const tokenFile = join(home, 'web-identity-token')
writeFileSync(tokenFile, `${WEB_IDENTITY_TOKEN}\n`)
files(`[walker]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = ${AWS_KEYS.secret}\n`, '')
const identityEnv = { AWS_PROFILE: 'walker', AWS_REGION: REGION, AWS_ROLE_ARN: ROLE_ARN, AWS_WEB_IDENTITY_TOKEN_FILE: tokenFile, AWS_ROLE_SESSION_NAME: 'walker-identity' }
const identity = await signInWith(identityEnv)
const exchanged = identity.sent.find(seen => seen.host === STS)
const identityForm = exchanged === undefined ? new URLSearchParams() : formOf(exchanged)
check("the token file's token goes to AssumeRoleWithWebIdentity unsigned, ahead of the profile's keys, and its credentials are stored", identity.ok && identityForm.get('Action') === 'AssumeRoleWithWebIdentity' && identityForm.get('WebIdentityToken') === WEB_IDENTITY_TOKEN && identityForm.get('RoleSessionName') === 'walker-identity' && !exchanged!.headers.has('authorization') && login()?.accessToken.startsWith('ASIAWALKER') === true && JSON.stringify(signIn.borrows?.paths({ env: identityEnv, home, fields: {} })).includes(tokenFile), `${identity.words} — assumeRoleWithWebIdentity in ${AT}/sts.ts`)
writeFileSync(tokenFile, 'walker-a-token-the-provider-no-longer-takes\n')
const staleToken = await freshSignIn(signIn, { force: true })
check('a renewal reads the token file again; a token STS refuses ends the sign-in', 'refusal' in staleToken && staleToken.refusal.includes('AWS STS refused the web identity token') && staleToken.refusal.includes('InvalidIdentityToken') && standingSignIn(signIn, {}).state === 'ended', JSON.stringify(staleToken))

console.log('\nIAM Identity Center, from the AWS CLI\'s cache')
const sha1 = (text: string): string => createHash('sha1').update(text, 'utf8').digest('hex')
const ssoConfig = `[profile walker-sso]\nsso_session = walker-sso\nsso_account_id = ${SSO.account}\nsso_role_name = ${SSO.role}\nregion = ${REGION}\n\n[sso-session walker-sso]\nsso_start_url = https://walker.awsapps.com/start\nsso_region = ${REGION}\n\n[profile walker-legacy]\nsso_start_url = https://walker-legacy.awsapps.com/start\nsso_region = ${REGION}\nsso_account_id = ${SSO.account}\nsso_role_name = ${SSO.role}\nregion = ${REGION}\n`
files('', ssoConfig)
const cacheOf = (key: string, token: string, expiresAt: string): void => writeFileSync(join(cache, `${sha1(key)}.json`), JSON.stringify({ startUrl: key, region: REGION, accessToken: token, expiresAt }))
const later = new Date(Date.now() + 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')
cacheOf('walker-sso', SSO.token, later)
const sso = await signInWith({ AWS_PROFILE: 'walker-sso' })
const fetched = sso.sent.find(seen => seen.path === '/federation/credentials')
check("an sso-session profile reads the cache file named by the session, and GetRoleCredentials gives the role's credentials", sso.ok && fetched?.host === `portal.sso.${REGION}.amazonaws.com` && fetched.headers.get('x-amz-sso_bearer_token') === SSO.token && fetched.query.get('account_id') === SSO.account && fetched.query.get('role_name') === SSO.role && login()?.accessToken.startsWith('ASIAWALKER') === true, `${sso.words} — ssoCredentials in ${AT}/sso.ts`)
cacheOf('https://walker-legacy.awsapps.com/start', SSO.token, later)
const legacy = await signInWith({ AWS_PROFILE: 'walker-legacy' })
check('a legacy profile reads the cache file named by its start URL', legacy.ok, legacy.words)
check('the cache file is one a field names, by its pattern only', JSON.stringify(signIn.borrows?.paths({ env: {}, home, fields: { ssoCache: `${sha1('walker-sso')}.json` } })).includes(join(cache, `${sha1('walker-sso')}.json`)) && !JSON.stringify(signIn.borrows?.paths({ env: {}, home, fields: { ssoCache: '../../credentials' } })).includes('credentials"]') && signIn.borrows?.paths({ env: {}, home, fields: { ssoCache: '../../credentials' } }).length === 2, `awsFilePaths in ${AT}/awsFiles.ts`)
cacheOf('walker-sso', SSO.token, new Date(Date.now() - 60_000).toISOString())
const ranOut = await signInWith({ AWS_PROFILE: 'walker-sso' })
check('a cached token that has run out says to sign in to IAM Identity Center again, and sends nothing', !ranOut.ok && ranOut.words === "IAM Identity Center's sign-in for https://walker.awsapps.com/start has run out: run aws sso login --profile walker-sso, then sign in again." && ranOut.sent.length === 0, ranOut.words)
rmSync(join(cache, `${sha1('walker-sso')}.json`))
const uncached = await signInWith({ AWS_PROFILE: 'walker-sso' })
check('no cached sign-in says where it looked', !uncached.ok && uncached.words === `IAM Identity Center has no sign-in cached at ${join(cache, `${sha1('walker-sso')}.json`)}: run aws sso login --profile walker-sso, then sign in again.`, uncached.words)

console.log('\nthe refusals, word for word, with nothing stored and nothing sent')
const exportedWords = (name: string): string => `which Mercury does not read: aws configure export-credentials --profile ${name} --format env prints them as AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_SESSION_TOKEN, which Mercury reads, or sign in with an Amazon Bedrock API key.`
const refusals: [string, string, string, string][] = [
  ['mfa_serial', SOURCE, `[profile walker]\nrole_arn = ${ROLE_ARN}\nsource_profile = walker-source\nmfa_serial = arn:aws:iam::111122223333:mfa/walker\n`, `The AWS profile walker gets its credentials through mfa_serial, ${exportedWords('walker')}`],
  ['credential_source', '', `[profile walker]\nrole_arn = ${ROLE_ARN}\ncredential_source = Ec2InstanceMetadata\n`, `The AWS profile walker gets its credentials through credential_source, ${exportedWords('walker')}`],
  ['a web identity token file named in the config', '', `[profile walker]\nrole_arn = ${ROLE_ARN}\nweb_identity_token_file = /var/run/walker/token\n`, 'The AWS profile walker names its web identity token file in the AWS config, which Mercury does not read: set AWS_ROLE_ARN and AWS_WEB_IDENTITY_TOKEN_FILE, then sign in again.'],
  ['credential_process with no keys in the credentials file', '', '[profile walker]\ncredential_process = /opt/bin/walker-creds\n', `The AWS profile walker gets its credentials through credential_process, ${exportedWords('walker')}`],
  ["aws login's login_session", '', '[profile walker]\nlogin_session = arn:aws:iam::111122223333:user/walker\n', `The AWS profile walker gets its credentials through login_session, ${exportedWords('walker')}`],
  ['an IAM Identity Center profile that names no role', '', '[profile walker]\nsso_session = walker-sso\nsso_account_id = 111122223333\n\n[sso-session walker-sso]\nsso_start_url = https://walker.awsapps.com/start\nsso_region = us-east-1\n', 'The AWS profile walker signs in through IAM Identity Center but names no sso_role_name: run aws configure sso --profile walker, then sign in again.'],
  ['a loop of source profiles', '', `[profile walker]\nrole_arn = ${ROLE_ARN}\nsource_profile = walker-back\n\n[profile walker-back]\nrole_arn = ${ROLE_ARN}\nsource_profile = walker\n`, 'The AWS profile walker-back names source_profile walker, which leads back to it: break the loop in the AWS config, then sign in again.'],
  ['a profile with no keys in either file', '[default]\naws_access_key_id = AKIAWALKERNOTTHIS000\naws_secret_access_key = walker-not-this-secret\n', '', `Mercury found no access keys for the AWS profile walker in ${credentialsFile} or ${configFile}: run aws configure, or sign in with an Amazon Bedrock API key.`],
]
for (const [what, credentials, config, words] of refusals) {
  files(credentials, config)
  const refused = await signInWith({ AWS_PROFILE: 'walker', AWS_REGION: REGION })
  check(what, !refused.ok && refused.words === words && refused.sent.length === 0, refused.words)
}
files(`[walker]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = walker-another-secret\n`, `[profile walker]\nregion = ${REGION}\n`)
const wrong = await signInWith({ AWS_PROFILE: 'walker' })
check('credentials AWS refuses: the words name the profile, the Region and the two actions', !wrong.ok && wrong.words === `Amazon Bedrock refused the credentials of the AWS profile walker in ${REGION} (HTTP 403): their IAM principal needs bedrock-mantle:ListModels to list the models and bedrock-mantle:CreateInference to run one; check the profile and the Region, and sign in again.` && wrong.sent.length === 1 && holding('walker-another-secret').length === 0, wrong.words)
files(`[walker]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = ${AWS_KEYS.secret}\n`, '')
const typo = await signInWith({ AWS_PROFILE: 'walker' }, { road: 'aws', region: 'Virginia' })
check('a typed Region that is no Region', !typo.ok && typo.words === 'Virginia is not an AWS Region: type its code, such as us-east-1, and sign in again.' && typo.sent.length === 0, typo.words)
for (const name of AWS_NAMES) delete process.env[name]

console.log('\nthe environment, ahead of anything stored')
const bothSet = standingSignIn(signIn, { AWS_BEARER_TOKEN_BEDROCK: 'walker-bearer', AWS_ACCESS_KEY_ID: AWS_KEYS.id, AWS_SECRET_ACCESS_KEY: AWS_KEYS.secret, AWS_REGION: REGION })
const keysOnly = standingSignIn(signIn, { AWS_ACCESS_KEY_ID: AWS_KEYS.id, AWS_SECRET_ACCESS_KEY: AWS_KEYS.secret, AWS_SESSION_TOKEN: AWS_KEYS.session, AWS_DEFAULT_REGION: REGION })
check('AWS_BEARER_TOKEN_BEDROCK comes ahead of the access keys; the keys alone sign in as AWS_ACCESS_KEY_ID with the session token kept', bothSet.state === 'signed-in' && bothSet.source === 'env' && bothSet.envName === 'AWS_BEARER_TOKEN_BEDROCK' && signIn.wire(bothSet.login).sign === undefined && keysOnly.state === 'signed-in' && keysOnly.source === 'env' && keysOnly.envName === 'AWS_ACCESS_KEY_ID' && keysOnly.login.secrets?.sessionToken === AWS_KEYS.session && signIn.wire(keysOnly.login).sign !== undefined, `${JSON.stringify(bothSet.state === 'signed-in' ? bothSet.login.fields : bothSet)} — ambient in ${AT}/signIn.ts`)
const noSecret = standingSignIn(signIn, { AWS_ACCESS_KEY_ID: AWS_KEYS.id, AWS_REGION: REGION })
const noRegion = standingSignIn(signIn, { AWS_ACCESS_KEY_ID: AWS_KEYS.id, AWS_SECRET_ACCESS_KEY: AWS_KEYS.secret })
check('an access key with no secret, or with no Region, says what it lacks', noSecret.state === 'absent' && noSecret.unused?.lacks === 'AWS_SECRET_ACCESS_KEY with the secret of that access key' && noRegion.state === 'absent' && noRegion.unused?.lacks === 'AWS_REGION with the Region of Amazon Bedrock to use', `${JSON.stringify(noSecret)} · ${JSON.stringify(noRegion)}`)
check('nothing left loopback', stray.length === 0, stray.join(', '))

standIns.close()
console.log(`\n${failures} FAIL of ${passes + failures}`)
console.log(failures === 0 ? "✅ BEDROCK MANTLE SIGV4: AWS's examples, the stand-in signing again, the API key, the AWS CLI's files, roles, web identity, IAM Identity Center, their refusals and renewals, and the environment's order" : '❌ BEDROCK MANTLE SIGV4: red')
process.exit(failures === 0 ? 0 : 1)
