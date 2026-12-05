import type { SignInEnv, SignInIo } from '../signIn.js'
import type { AwsKeys } from './sigv4.js'

type Section = Readonly<Record<string, string>>

const AHEAD_OF_THE_FILE = ['role_arn', 'web_identity_token_file', 'sso_session', 'sso_start_url', 'login_session']

export function awsFilePaths(env: SignInEnv, home: string): [string, string] {
  const at = (name: string): string => (process.platform === 'win32' ? `${home}\\.aws\\${name}` : `${home}/.aws/${name}`)
  return [env.AWS_SHARED_CREDENTIALS_FILE?.trim() || at('credentials'), env.AWS_CONFIG_FILE?.trim() || at('config')]
}

function sectionOf(text: string | undefined, wanted: string): Section | undefined {
  if (text === undefined) return undefined
  let inside = false
  let found: Record<string, string> | undefined
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith(';')) continue
    const header = /^\[(.+)\]$/.exec(trimmed)?.[1]
    if (header !== undefined) {
      inside = header.trim().replace(/\s+/g, ' ') === wanted
      if (inside) found ??= {}
      continue
    }
    const at = trimmed.indexOf('=')
    if (!inside || found === undefined || /^\s/.test(line) || at <= 0) continue
    found[trimmed.slice(0, at).trim().toLowerCase()] = trimmed.slice(at + 1).trim()
  }
  return found
}

function keysOf(section: Section | undefined): AwsKeys | undefined {
  const accessKeyId = section?.aws_access_key_id
  const secretAccessKey = section?.aws_secret_access_key
  if (!accessKeyId || !secretAccessKey) return undefined
  const sessionToken = section?.aws_session_token
  return { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) }
}

export function readAwsProfile(io: SignInIo): { name: string; keys: AwsKeys; region?: string } | { refusal: string } {
  const name = io.env.AWS_PROFILE?.trim() || 'default'
  const files = awsFilePaths(io.env, io.home)
  const credentials = sectionOf(io.readFile(files[0]), name)
  const config = sectionOf(io.readFile(files[1]), name === 'default' ? name : `profile ${name}`)
  const setting = (key: string): string | undefined => credentials?.[key] || config?.[key] || undefined
  const fromCredentials = keysOf(credentials)
  const elsewhere = AHEAD_OF_THE_FILE.find(setting) ?? (fromCredentials === undefined && setting('credential_process') !== undefined ? 'credential_process' : undefined)
  if (elsewhere !== undefined) return { refusal: `The AWS profile ${name} gets its credentials through ${elsewhere}, which Mercury does not read: aws configure export-credentials --profile ${name} --format env prints them as AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_SESSION_TOKEN, which Mercury reads, or sign in with an Amazon Bedrock API key.` }
  const keys = fromCredentials ?? keysOf(config)
  if (keys === undefined) return { refusal: `Mercury found no access keys for the AWS profile ${name} in ${files.join(' or ')}: run aws configure, or sign in with an Amazon Bedrock API key.` }
  return { name, keys, ...(config?.region ? { region: config.region } : {}) }
}
