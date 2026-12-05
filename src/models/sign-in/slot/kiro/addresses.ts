export const API_KEY_PREFIX = 'ksk_'
export const SOCIAL_AUTH = 'https://prod.us-east-1.auth.desktop.kiro.dev'
export const BUILDER_ID_START_URL = 'https://view.awsapps.com/start'
export const BUILDER_ID_REGION = 'us-east-1'
export const BOOTSTRAP_REGIONS: readonly string[] = ['us-east-1', 'eu-central-1']

const GOVCLOUD_REGIONS: readonly string[] = ['us-gov-west-1', 'us-gov-east-1']
const REGION = /^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/
const PROFILE_ARN = /^arn:aws(?:-us-gov)?:codewhisperer:([a-z]{2}(?:-[a-z0-9]+)+-\d+):\d+:profile\/[A-Za-z0-9_-]+$/

export function isRegion(value: unknown): value is string {
  return typeof value === 'string' && REGION.test(value)
}

export function profileRegion(arn: unknown): string | undefined {
  return typeof arn === 'string' ? PROFILE_ARN.exec(arn)?.[1] : undefined
}

export function profileRegions(oidcRegion: string): readonly string[] {
  return oidcRegion.startsWith('us-gov-') ? GOVCLOUD_REGIONS : BOOTSTRAP_REGIONS
}

export function oidcBase(region: string): string {
  return `https://oidc.${region}.amazonaws.com`
}

export function runtimeBase(region: string): string {
  return `https://runtime.${region}.kiro.dev`
}

export function managementUrl(region: string): string {
  return `https://management.${region}.kiro.dev/`
}

export function portalHost(startUrl: string | undefined): string | undefined {
  if (startUrl === undefined || !URL.canParse(startUrl)) return undefined
  const url = new URL(startUrl)
  const plain = url.protocol === 'https:' && url.username === '' && url.password === '' && url.port === ''
  return plain && (url.hostname.endsWith('.awsapps.com') || url.hostname.endsWith('.app.aws')) ? url.hostname : undefined
}

export function kiroHosts(fields: Readonly<Record<string, string>>): readonly string[] {
  const regions = new Set([...BOOTSTRAP_REGIONS, ...GOVCLOUD_REGIONS])
  const oidcRegions = new Set([BUILDER_ID_REGION])
  const portals = new Set([new URL(BUILDER_ID_START_URL).hostname])
  if (isRegion(fields.region)) regions.add(fields.region)
  if (isRegion(fields.oidcRegion)) oidcRegions.add(fields.oidcRegion)
  const portal = portalHost(fields.startUrl)
  if (portal !== undefined) portals.add(portal)
  return [
    new URL(SOCIAL_AUTH).hostname,
    'app.kiro.dev',
    ...portals,
    ...[...oidcRegions].flatMap(region => [`oidc.${region}.amazonaws.com`, `device.sso.${region}.amazonaws.com`]),
    ...[...regions].flatMap(region => [`management.${region}.kiro.dev`, `runtime.${region}.kiro.dev`]),
  ]
}
