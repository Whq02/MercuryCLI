import { createHash, createHmac } from 'node:crypto'
import type { SignInRequest } from '../signIn.js'

export interface AwsKeys {
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
}

const ALGORITHM = 'AWS4-HMAC-SHA256'

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')
const hmac = (key: string | Buffer, text: string): Buffer => createHmac('sha256', key).update(text, 'utf8').digest()
const uriEncode = (text: string): string => encodeURIComponent(text).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
const byNameThenValue = (a: readonly [string, string], b: readonly [string, string]): number => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1)

function canonicalQuery(query: URLSearchParams): string {
  const pairs = [...query].map(([name, value]): [string, string] => [uriEncode(name), uriEncode(value)])
  return pairs.sort(byNameThenValue).map(([name, value]) => `${name}=${value}`).join('&')
}

const canonicalPath = (path: string): string => path.replace(/[^/]+/g, segment => uriEncode(segment)) || '/'

export function signedHeaders(request: SignInRequest & { contentType?: string }, keys: AwsKeys, scope: { region: string; service: string }, nowMs: number): Record<string, string> {
  const url = new URL(request.url)
  const stamp = new Date(nowMs).toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '')
  const credentialScope = `${stamp.slice(0, 8)}/${scope.region}/${scope.service}/aws4_request`
  const payload = sha256(request.body ?? '')
  const signed: Record<string, string> = {
    host: url.host,
    'x-amz-content-sha256': payload,
    'x-amz-date': stamp,
    ...(request.body === undefined ? {} : { 'content-type': request.contentType ?? 'application/json' }),
    ...(keys.sessionToken === undefined ? {} : { 'x-amz-security-token': keys.sessionToken }),
  }
  const names = Object.keys(signed).sort()
  const canonical = [request.method.toUpperCase(), canonicalPath(url.pathname), canonicalQuery(url.searchParams), names.map(name => `${name}:${signed[name]}\n`).join(''), names.join(';'), payload].join('\n')
  const key = [stamp.slice(0, 8), scope.region, scope.service, 'aws4_request'].reduce<string | Buffer>(hmac, `AWS4${keys.secretAccessKey}`)
  const signature = hmac(key, [ALGORITHM, stamp, credentialScope, sha256(canonical)].join('\n')).toString('hex')
  const { host: _fromTheAddress, ...sent } = signed
  return { ...sent, authorization: `${ALGORITHM} Credential=${keys.accessKeyId}/${credentialScope}, SignedHeaders=${names.join(';')}, Signature=${signature}` }
}
