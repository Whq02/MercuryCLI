import type { SignInEnv, SignInIo } from '../signIn.js'
import type { AwsKeys } from './sigv4.js'
import { SSO_CACHE, ssoCacheName, ssoCredentials, type Sso } from './sso.js'
import { assumeRole, assumeRoleWithWebIdentity, type Minted } from './sts.js'

type Section = Readonly<Record<string, string>>
type Refusal = { refusal: string }
type Plan =
  | { kind: 'keys'; keys: AwsKeys }
  | { kind: 'role'; arn: string; source: Plan; sessionName?: string; duration?: string; externalId?: string }
  | { kind: 'web-identity'; arn: string; tokenFile: string; sessionName?: string }
  | ({ kind: 'sso' } & Sso)
interface AwsFiles {
  paths: readonly string[]
  credentials: ReadonlyMap<string, Section>
  config: ReadonlyMap<string, Section>
}

const at = (home: string, ...parts: string[]): string => [home, ...parts].join(process.platform === 'win32' ? '\\' : '/')
const filesOf = (env: SignInEnv, home: string): [string, string] => [env.AWS_SHARED_CREDENTIALS_FILE?.trim() || at(home, '.aws', 'credentials'), env.AWS_CONFIG_FILE?.trim() || at(home, '.aws', 'config')]

export function awsFilePaths(env: SignInEnv, home: string, fields: Readonly<Record<string, string>>): string[] {
  const token = env.AWS_WEB_IDENTITY_TOKEN_FILE?.trim()
  const cache = fields.ssoCache
  return [...filesOf(env, home), ...(token ? [token] : []), ...(cache !== undefined && SSO_CACHE.test(cache) ? [at(home, '.aws', 'sso', 'cache', cache)] : [])]
}

function sectionsOf(text: string | undefined): Map<string, Section> {
  const sections = new Map<string, Record<string, string>>()
  let current: Record<string, string> | undefined
  for (const line of (text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith(';')) continue
    const header = /^\[(.+)\]$/.exec(trimmed)?.[1]?.trim().replace(/\s+/g, ' ')
    if (header !== undefined) {
      current = sections.get(header) ?? {}
      sections.set(header, current)
      continue
    }
    const equals = trimmed.indexOf('=')
    if (current === undefined || /^\s/.test(line) || equals <= 0) continue
    current[trimmed.slice(0, equals).trim().toLowerCase()] = trimmed.slice(equals + 1).trim()
  }
  return sections
}

function keysOf(section: Section | undefined): AwsKeys | undefined {
  const accessKeyId = section?.aws_access_key_id
  const secretAccessKey = section?.aws_secret_access_key
  if (!accessKeyId || !secretAccessKey) return undefined
  const sessionToken = section?.aws_session_token
  return { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) }
}

const unread = (name: string, setting: string): Refusal => ({ refusal: `The AWS profile ${name} gets its credentials through ${setting}, which Mercury does not read: aws configure export-credentials --profile ${name} --format env prints them as AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_SESSION_TOKEN, which Mercury reads, or sign in with an Amazon Bedrock API key.` })

function keysPlan(files: AwsFiles, name: string): Plan | Refusal {
  const credentials = files.credentials.get(name)
  const config = files.config.get(name === 'default' ? name : `profile ${name}`)
  const fromCredentials = keysOf(credentials)
  if (fromCredentials !== undefined) return { kind: 'keys', keys: fromCredentials }
  if (credentials?.credential_process || config?.credential_process) return unread(name, 'credential_process')
  const fromConfig = keysOf(config)
  return fromConfig !== undefined ? { kind: 'keys', keys: fromConfig } : { refusal: `Mercury found no access keys for the AWS profile ${name} in ${files.paths.join(' or ')}: run aws configure, or sign in with an Amazon Bedrock API key.` }
}

function ssoPlan(files: AwsFiles, name: string, setting: (key: string) => string | undefined): Plan | Refusal {
  const sessionName = setting('sso_session')
  const session = sessionName === undefined ? undefined : files.config.get(`sso-session ${sessionName}`)
  const startUrl = session?.sso_start_url ?? setting('sso_start_url')
  const ssoRegion = session?.sso_region ?? setting('sso_region')
  const accountId = setting('sso_account_id')
  const roleName = setting('sso_role_name')
  if (!startUrl || !ssoRegion || !accountId || !roleName) {
    const missing = Object.entries({ sso_start_url: startUrl, sso_region: ssoRegion, sso_account_id: accountId, sso_role_name: roleName }).filter(([, value]) => !value).map(([key]) => key)
    return { refusal: `The AWS profile ${name} signs in through IAM Identity Center but names no ${missing.join(' or ')}: run aws configure sso --profile ${name}, then sign in again.` }
  }
  return { kind: 'sso', startUrl, ssoRegion, accountId, roleName, cache: ssoCacheName(sessionName ?? startUrl) }
}

function planOf(files: AwsFiles, env: SignInEnv, name: string, seen: readonly string[]): Plan | Refusal {
  const credentials = files.credentials.get(name)
  const config = files.config.get(name === 'default' ? name : `profile ${name}`)
  const setting = (key: string): string | undefined => credentials?.[key] || config?.[key] || undefined
  const arn = setting('role_arn')
  const sourceName = setting('source_profile')
  if (arn !== undefined && sourceName !== undefined) {
    if (setting('mfa_serial') !== undefined) return unread(name, 'mfa_serial')
    const source = sourceName === name ? keysPlan(files, name) : seen.includes(sourceName) ? { refusal: `The AWS profile ${name} names source_profile ${sourceName}, which leads back to it: break the loop in the AWS config, then sign in again.` } : planOf(files, env, sourceName, [...seen, name])
    if ('refusal' in source) return source
    const sessionName = setting('role_session_name')
    const duration = setting('duration_seconds')
    const externalId = setting('external_id')
    return { kind: 'role', arn, source, ...(sessionName === undefined ? {} : { sessionName }), ...(duration === undefined ? {} : { duration }), ...(externalId === undefined ? {} : { externalId }) }
  }
  const identityArn = env.AWS_ROLE_ARN?.trim()
  const tokenFile = env.AWS_WEB_IDENTITY_TOKEN_FILE?.trim()
  const identitySession = env.AWS_ROLE_SESSION_NAME?.trim()
  if (seen.length === 0 && identityArn && tokenFile) return { kind: 'web-identity', arn: identityArn, tokenFile, ...(identitySession ? { sessionName: identitySession } : {}) }
  if (arn !== undefined) {
    if (setting('web_identity_token_file') !== undefined) return { refusal: `The AWS profile ${name} names its web identity token file in the AWS config, which Mercury does not read: set AWS_ROLE_ARN and AWS_WEB_IDENTITY_TOKEN_FILE, then sign in again.` }
    return unread(name, setting('credential_source') !== undefined ? 'credential_source' : 'role_arn without source_profile')
  }
  if (setting('sso_session') !== undefined || setting('sso_start_url') !== undefined) return ssoPlan(files, name, setting)
  if (setting('login_session') !== undefined) return unread(name, 'login_session')
  return keysPlan(files, name)
}

export function awsProfile(io: SignInIo, name: string): { plan: Plan; region?: string } | Refusal {
  const paths = filesOf(io.env, io.home)
  const files: AwsFiles = { paths, credentials: sectionsOf(io.readFile(paths[0])), config: sectionsOf(io.readFile(paths[1])) }
  const plan = planOf(files, io.env, name, [])
  if ('refusal' in plan) return plan
  const region = files.config.get(name === 'default' ? name : `profile ${name}`)?.region
  return { plan, ...(region ? { region } : {}) }
}

export async function awsCredentials(plan: Plan, io: SignInIo, region: string, name: string): Promise<Minted> {
  if (plan.kind === 'keys') {
    io.secret(plan.keys.secretAccessKey)
    if (plan.keys.sessionToken !== undefined) io.secret(plan.keys.sessionToken)
    return plan.keys
  }
  if (plan.kind === 'role') return assumeRole(io, region, await awsCredentials(plan.source, io, region, name), plan, name)
  if (plan.kind === 'web-identity') return assumeRoleWithWebIdentity(io, region, plan)
  return ssoCredentials(io, plan, at(io.home, '.aws', 'sso', 'cache', plan.cache), name)
}
