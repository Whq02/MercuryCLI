export const API = 'https://api2.cursor.sh'
export const LOGIN_PAGE = 'https://cursor.com/loginDeepControl'
export const RENEWAL_CLIENT = 'KbZUR41cY7W6zRSdpSUJ7I7mLYBKOCmB'
export const CLIENT_VERSION = 'cli-2026.09.02-c22c1a3'
export const ROUTES = {
  poll: '/auth/poll',
  token: '/oauth/token',
  me: '/aiserver.v1.DashboardService/GetMe',
  models: '/agent.v1.AgentService/GetUsableModels',
  run: '/agent.v1.AgentService/RunSSE',
  append: '/aiserver.v1.BidiService/BidiAppend',
} as const

export function clientHeaders(token: string, contentType: 'application/proto' | 'application/connect+proto'): Record<string, string> {
  return {
    'content-type': contentType,
    authorization: `Bearer ${token}`,
    'x-cursor-client-type': 'cli',
    'x-cursor-client-version': CLIENT_VERSION,
    'x-ghost-mode': 'true',
    'connect-protocol-version': '1',
  }
}

export function claims(token: string): { exp?: number; sub?: string } {
  const parts = token.split('.')
  if (parts.length !== 3) return {}
  try {
    const payload: unknown = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'))
    if (typeof payload !== 'object' || payload === null) return {}
    const { exp, sub } = payload as { exp?: unknown; sub?: unknown }
    return { ...(typeof exp === 'number' && Number.isFinite(exp) ? { exp } : {}), ...(typeof sub === 'string' && sub.trim() !== '' ? { sub: sub.trim() } : {}) }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return {}
  }
}
