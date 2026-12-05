#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'prove-mantle-sigv4-home-'))
process.env.HOME = home
process.env.USERPROFILE = home
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const { proofHome } = await import('../lib/hermetic.ts')
const AWS_NAMES = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK', 'AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_PROFILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_CONFIG_FILE']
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
  console.log(`BEDROCK MANTLE SIGV4 RED — ${AT}/sigv4.ts is missing: bedrock-mantle signs with AWS access keys through its own signer, from the environment and from the AWS CLI's files`)
  process.exit(1)
}
type Wired = import('../../src/models/sign-in/slot/signIn.ts').SignIn & { wire: NonNullable<import('../../src/models/sign-in/slot/signIn.ts').SignIn['wire']> }
const { signedHeaders } = await import(`../../${AT}/sigv4.ts`)
const { signIn } = (await import(`../../${AT}/signIn.ts`)) as { signIn: Wired }
const { AWS_KEYS, standIn } = await import('./fixtures/sign-ins/bedrock-mantle.ts')
const { startStandInServer } = await import('./lib/signInStandIn.ts')
const { runSignIn } = await import('../../src/models/sign-in/slot/run.ts')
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
const aws = join(home, '.aws')
mkdirSync(aws, { recursive: true })
const credentialsFile = join(aws, 'credentials')
const configFile = join(aws, 'config')
const files = (credentials: string, config: string): void => {
  writeFileSync(credentialsFile, credentials)
  writeFileSync(configFile, config)
}
const surface = (typed: Readonly<Record<string, string>>) => ({ signal: new AbortController().signal, say: () => {}, open: () => {}, ask: async (field: { name: string }) => typed[field.name] ?? '' })
const signInWith = async (typed: Readonly<Record<string, string>> = { road: 'aws', region: '' }): Promise<{ ok: boolean; words: string; sent: typeof standIns.log }> => {
  forgetSignIn('bedrock-mantle')
  const before = standIns.log.length
  const outcome = await runSignIn(signIn, surface(typed))
  return { ...outcome, sent: standIns.log.slice(before) }
}
const sigv4 = (seen: { headers: Headers }): boolean => (seen.headers.get('authorization') ?? '').startsWith('AWS4-HMAC-SHA256 Credential=')
const holding = (secret: string): string[] => readdirSync(proofHome, { recursive: true, encoding: 'utf8' }).filter(name => statSync(join(proofHome, name)).isFile() && readFileSync(join(proofHome, name), 'utf8').includes(secret))

console.log("\nthe signer against AWS's published examples (https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sig-v4-header-based-auth.html)")
const EXAMPLE = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' }
const example = (url: string): Record<string, string> => signedHeaders({ url, method: 'GET' }, EXAMPLE, { region: REGION, service: 's3' }, Date.UTC(2013, 4, 24))
const listObjects = example('https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J')
const lifecycle = example('https://examplebucket.s3.amazonaws.com/?lifecycle')
check('GET ?max-keys=2&prefix=J: the credential, the signed headers and the signature are the ones AWS prints', listObjects.authorization === 'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7' && listObjects['x-amz-date'] === '20130524T000000Z' && listObjects['x-amz-content-sha256'] === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', `${JSON.stringify(listObjects)} — signedHeaders in ${AT}/sigv4.ts`)
check('GET ?lifecycle, a query name with no value: the signature AWS prints', lifecycle.authorization.endsWith('Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543'), `${lifecycle.authorization} — canonicalQuery in ${AT}/sigv4.ts writes lifecycle=`)
const url = `https://${HOST}/openai/v1/responses`
const keys = { accessKeyId: AWS_KEYS.id, secretAccessKey: AWS_KEYS.secret }
const posted = signedHeaders({ url, method: 'POST', body: '{"model":"openai.gpt-6.2-sol"}' }, keys, { region: REGION, service: 'bedrock-mantle' }, Date.now())
const changed = await fetch(`${standIns.origin}/${HOST}/openai/v1/responses`, { method: 'POST', headers: posted, body: '{"model":"openai.gpt-6.2-astra"}' })
const elsewhere = await fetch(`${standIns.origin}/${HOST}/openai/v1/responses`, { method: 'POST', headers: signedHeaders({ url, method: 'POST', body: '{}' }, { ...keys, secretAccessKey: 'walker-another-secret' }, { region: REGION, service: 'bedrock-mantle' }, Date.now()), body: '{}' })
check("the stand-in refuses a body changed after it was signed, and a signature made with another secret: it signs again with the secret it knows", changed.status === 403 && elsewhere.status === 403 && posted['content-type'] === 'application/json', `${changed.status} · ${elsewhere.status} — signatureFault in scripts/provauth/fixtures/sign-ins/bedrock-mantle.ts`)

console.log("\nthe AWS CLI's files: the profile, the order of the files, the Region")
files(
  `# the AWS CLI's own\n[default]\naws_access_key_id = AKIAWALKERNOTTHIS000\naws_secret_access_key = walker-not-this-secret\n\n[walker]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = ${AWS_KEYS.secret}\n`,
  `[default]\nregion = eu-west-1\n\n[profile walker]\nregion = ${REGION}\naws_access_key_id = AKIAWALKERCONFIG0000\naws_secret_access_key = walker-config-not-this\ns3 =\n  max_concurrent_requests = 20\n`,
)
process.env.AWS_PROFILE = 'walker'
const fromFiles = await signInWith()
const stored = storedSignIn('bedrock-mantle')
check('AWS_PROFILE names the profile; its keys come from the credentials file ahead of the config file, its Region from the config file', fromFiles.ok && stored?.login.accessToken === AWS_KEYS.id && stored.login.secrets?.secretAccessKey === AWS_KEYS.secret && stored.login.secrets.sessionToken === undefined && JSON.stringify(stored.login.fields) === JSON.stringify({ road: 'aws', region: REGION, profile: 'walker' }), `${fromFiles.words} · ${JSON.stringify(stored?.login.fields)} — readAwsProfile in ${AT}/awsFiles.ts`)
check("the sign-in is the AWS CLI's login, kept mode 600, and its check was signed, with no bearer", stored?.borrowed === true && (process.platform === 'win32' || (statSync(join(proofHome, readdirSync(proofHome).find(name => name.includes('bedrock-mantle')) ?? '')).mode & 0o777) === 0o600) && fromFiles.sent.length === 1 && fromFiles.sent[0]!.path === '/v1/models' && sigv4(fromFiles.sent[0]!), `${JSON.stringify(fromFiles.sent.map(seen => `${seen.method} ${seen.path} ${seen.headers.get('authorization')?.slice(0, 24)}`))} — profileLogin in ${AT}/signIn.ts`)
let before = standIns.log.length
const reading = await signInReading(signIn)
const listed = standIns.log.slice(before)
check('its models are listed by a signed GET /v1/models', reading.models.includes('openai.gpt-6.1-terra') && !reading.models.includes('openai.gpt-oss-120b') && listed.length === 1 && sigv4(listed[0]!), `${reading.models.join(', ')} — wire.list in ${AT}/signIn.ts signs through sign`)
before = standIns.log.length
const send = signInTurn(signIn, 'openai.gpt-6.2-sol', new AbortController().signal).wrapFetch(globalThis.fetch)
const turned = await send(url, { method: 'POST', headers: { authorization: `Bearer ${AWS_KEYS.id}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'openai.gpt-6.2-sol', input: 'hello', stream: true }) })
const turnSent = standIns.log.slice(before)
check("a turn's request is signed with its body, and the bearer the road writes never leaves", turned.status === 200 && turnSent.length === 1 && sigv4(turnSent[0]!) && !turnSent.some(seen => [...seen.headers].some(([, value]) => value.includes('Bearer') || value.includes(AWS_KEYS.secret))), `${turned.status} ${await turned.text()} — signedFetch in src/models/sign-in/slot/reach.ts with wire.sign`)
forgetSignIn('bedrock-mantle')
check("signing out removes Mercury's copy and leaves the AWS CLI's files as they were", holding(AWS_KEYS.secret).length === 0 && readFileSync(credentialsFile, 'utf8').includes(AWS_KEYS.secret) && standingSignIn(signIn, {}).state === 'absent', holding(AWS_KEYS.secret).join(', '))

files(`[walker]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = ${AWS_KEYS.secret}\naws_session_token = ${AWS_KEYS.session}\n`, '')
const withSession = await signInWith({ road: 'aws', region: ' US-East-1 ' })
check('a session token in the profile is kept beside the secret and rides every request, signed', withSession.ok && storedSignIn('bedrock-mantle')?.login.secrets?.sessionToken === AWS_KEYS.session && withSession.sent.every(seen => seen.headers.get('x-amz-security-token') === AWS_KEYS.session), `${withSession.words} — awsLogin in ${AT}/signIn.ts`)
const elsewhereFiles = join(home, 'elsewhere')
mkdirSync(elsewhereFiles, { recursive: true })
writeFileSync(join(elsewhereFiles, 'keys'), `[default]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = ${AWS_KEYS.secret}\n`)
writeFileSync(join(elsewhereFiles, 'settings'), `[default]\nregion = ${REGION}\n`)
delete process.env.AWS_PROFILE
process.env.AWS_SHARED_CREDENTIALS_FILE = join(elsewhereFiles, 'keys')
process.env.AWS_CONFIG_FILE = join(elsewhereFiles, 'settings')
const moved = await signInWith()
check('AWS_SHARED_CREDENTIALS_FILE and AWS_CONFIG_FILE move both files, and with no AWS_PROFILE the profile is default', moved.ok && storedSignIn('bedrock-mantle')?.login.fields?.profile === 'default' && JSON.stringify(signIn.borrows?.paths({ env: { AWS_SHARED_CREDENTIALS_FILE: join(elsewhereFiles, 'keys'), AWS_CONFIG_FILE: join(elsewhereFiles, 'settings') }, home })) === JSON.stringify([join(elsewhereFiles, 'keys'), join(elsewhereFiles, 'settings')]), `${moved.words} — awsFilePaths in ${AT}/awsFiles.ts`)
delete process.env.AWS_SHARED_CREDENTIALS_FILE
delete process.env.AWS_CONFIG_FILE

console.log('\nthe refusals, word for word, with nothing stored and nothing sent')
process.env.AWS_PROFILE = 'walker'
const refusedBy = async (credentials: string, config: string, typed?: Readonly<Record<string, string>>): Promise<{ ok: boolean; words: string; sent: typeof standIns.log }> => {
  files(credentials, config)
  const outcome = await signInWith(typed)
  return { ...outcome, ok: outcome.ok || storedSignIn('bedrock-mantle') !== undefined }
}
const exported = 'which Mercury does not read: aws configure export-credentials --profile walker --format env prints them as AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_SESSION_TOKEN, which Mercury reads, or sign in with an Amazon Bedrock API key.'
const role = await refusedBy(`[walker]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = ${AWS_KEYS.secret}\n`, '[profile walker]\nrole_arn = arn:aws:iam::123456789012:role/walker\nsource_profile = default\n')
check('a profile that assumes a role is not read for its keys (the role comes ahead of the credentials file)', !role.ok && role.words === `The AWS profile walker gets its credentials through role_arn, ${exported}` && role.sent.length === 0, role.words)
const sso = await refusedBy('', '[profile walker]\nsso_session = walker-sso\nsso_account_id = 123456789012\n')
check('a profile of IAM Identity Center', !sso.ok && sso.words === `The AWS profile walker gets its credentials through sso_session, ${exported}` && sso.sent.length === 0, sso.words)
const processOnly = await refusedBy('', '[profile walker]\ncredential_process = /opt/bin/walker-creds\n')
const processBehind = await refusedBy(`[walker]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = ${AWS_KEYS.secret}\n`, `[profile walker]\nregion = ${REGION}\ncredential_process = /opt/bin/walker-creds\n`)
check('credential_process is refused, and keys in the credentials file come ahead of it', !processOnly.ok && processOnly.words === `The AWS profile walker gets its credentials through credential_process, ${exported}` && processOnly.sent.length === 0 && processBehind.ok, `${processOnly.words} · ${processBehind.words}`)
forgetSignIn('bedrock-mantle')
const none = await refusedBy('[default]\naws_access_key_id = AKIAWALKERNOTTHIS000\naws_secret_access_key = walker-not-this-secret\n', '')
check('a profile with no keys in either file', !none.ok && none.words === `Mercury found no access keys for the AWS profile walker in ${credentialsFile} or ${configFile}: run aws configure, or sign in with an Amazon Bedrock API key.` && none.sent.length === 0, none.words)
const wrong = await refusedBy(`[walker]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = walker-another-secret\n`, `[profile walker]\nregion = ${REGION}\n`)
check('keys AWS refuses: the words name the profile, the Region and the two actions', !wrong.ok && wrong.words === `Amazon Bedrock refused the access keys of the AWS profile walker in ${REGION} (HTTP 403): their IAM principal needs bedrock-mantle:ListModels to list the models and bedrock-mantle:CreateInference to run one; check the keys and the Region, and sign in again.` && wrong.sent.length === 1 && holding('walker-another-secret').length === 0, wrong.words)
const typo = await refusedBy(`[walker]\naws_access_key_id = ${AWS_KEYS.id}\naws_secret_access_key = ${AWS_KEYS.secret}\n`, '', { road: 'aws', region: 'Virginia' })
check('a typed Region that is no Region', !typo.ok && typo.words === 'Virginia is not an AWS Region: type its code, such as us-east-1, and sign in again.' && typo.sent.length === 0, typo.words)
delete process.env.AWS_PROFILE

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
console.log(failures === 0 ? "✅ BEDROCK MANTLE SIGV4: AWS's examples, the stand-in signing again, the AWS CLI's files and their refusals, and the environment's order" : '❌ BEDROCK MANTLE SIGV4: red')
process.exit(failures === 0 ? 0 : 1)
