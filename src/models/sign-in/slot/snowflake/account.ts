const SUFFIX = '.snowflakecomputing.com'
const CHINA_SUFFIX = '.snowflakecomputing.cn'
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/
const LEGACY_SNOWSIGHT_REGION = /^[a-z]{2}(?:-gov)?-[a-z]+-\d+$/
const UNREAD = 'Type your Snowflake account identifier (orgname-accountname) or its account URL, such as https://myorg-myaccount.snowflakecomputing.com.'

type SnowflakeAccount = { host: string } | { refused: string }

function isDnsLabel(label: string): boolean {
  return label.length <= 63 && DNS_LABEL.test(label)
}

function hostOf(value: string): string | { refused: string } {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value)
  if (scheme !== null && scheme[1]!.toLowerCase() !== 'https') return { refused: 'A Snowflake account URL begins https://; type it so, or type the account identifier (orgname-accountname).' }
  if (value.includes('\\')) return { refused: UNREAD }
  if (scheme === null) {
    if (/[/?#]/.test(value)) return { refused: UNREAD }
    const host = value.toLowerCase().replaceAll('_', '-').replace(/:443$/, '')
    return host.endsWith(SUFFIX) || host.endsWith(CHINA_SUFFIX) ? host : `${host}${SUFFIX}`
  }
  const url = /^https:\/\/([^/?#]+)(.*)$/i.exec(value)
  if (url === null) return { refused: UNREAD }
  const host = url[1]!.toLowerCase().replaceAll('_', '-').replace(/:443$/, '')
  if (host !== 'app.snowflake.com') return host
  const [, org = '', account = ''] = (/^\/([^/]*)\/?([^/]*)/.exec(url[2]!.split(/[?#]/, 1)[0]!) ?? []).map(segment => segment.toLowerCase().replaceAll('_', '-'))
  if (!isDnsLabel(org) || !isDnsLabel(account)) return { refused: UNREAD }
  if (LEGACY_SNOWSIGHT_REGION.test(org)) return { refused: 'A legacy Snowsight link does not name the account; type the account identifier (orgname-accountname) or the account URL instead.' }
  return `${org}-${account}${SUFFIX}`
}

export function snowflakeAccount(typed: string): SnowflakeAccount {
  const value = typed.trim()
  if (value === '') return { refused: UNREAD }
  const host = hostOf(value)
  if (typeof host !== 'string') return host
  if (host.endsWith(CHINA_SUFFIX)) return { refused: "Snowflake's Cortex REST API is not served to China-region accounts (.snowflakecomputing.cn); sign in with an account outside China." }
  return host.endsWith(SUFFIX) && host.length > SUFFIX.length && host.split('.').every(isDnsLabel) ? { host } : { refused: UNREAD }
}
