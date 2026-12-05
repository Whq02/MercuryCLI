import { passedOverAs } from '../../../../platform/errors/passedOver.js'
import type { SignIn } from '../signIn.js'

const VSCODE_APP = '36f2a70cddeb5a0889d4fd8295c241b7e9848e89cf9e599d0eed2d8e5350fbf5'
const GITLAB = 'https://gitlab.com'
const TOKEN_URL = `${GITLAB}/oauth/token`
const REDIRECT = 'vscode://gitlab.gitlab-workflow/authentication'

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

export const signIn: SignIn = {
  id: 'gitlab-duo-agent',
  label: 'GitLab Duo Agent',
  how: 'browser sign-in, finished by pasting the vscode:// address',
  hosts: () => ['gitlab.com', '*.runway.gitlab.net'],
  plainEnv: ['GITLAB_DUO_NAMESPACE_ID', 'GITLAB_DUO_PROJECT_ID'],
  note: 'turns on GitLab Duo Agent Platform settings in your GitLab group',
  sources: [
    { url: 'https://docs.gitlab.com/api/oauth2/', read: '2026-12-04' },
    { url: 'https://docs.gitlab.com/administration/gitlab_duo_self_hosted/', read: '2026-12-04' },
    { url: 'https://docs.gitlab.com/subscriptions/subscription-add-ons/', read: '2026-12-04' },
    { url: 'https://about.gitlab.com/pricing/', read: '2026-12-04' },
  ],
  start: async (_ui, io, flows) => {
    const { login } = await flows.browser({ authorizeUrl: `${GITLAB}/oauth/authorize`, tokenUrl: TOKEN_URL, clientId: VSCODE_APP, scope: 'api', redirect: { uri: REDIRECT } })
    const user = await io.fetch(`${GITLAB}/api/v4/user`, { headers: { accept: 'application/json', authorization: `Bearer ${login.accessToken}` } })
    const who = user.ok ? text(((await user.json().catch(passedOverAs(undefined))) as { username?: unknown } | undefined)?.username) : undefined
    if (!user.ok) await user.body?.cancel()
    return { ...login, ...(who !== undefined ? { who } : {}) }
  },
  refresh: (login, _io, flows) => flows.renew({ tokenUrl: TOKEN_URL, clientId: VSCODE_APP, tokenParams: { redirect_uri: REDIRECT } }, login),
  wire: login => ({
    baseUrl: `${GITLAB}/api/v4/ai/duo_workflows`,
    dialect: 'chat-completions',
    models: [{ id: 'claude_sonnet_4_6_vertex', contextWindow: 1_000_000 }],
    liveList: true,
    list: async io => {
      const { duoModels } = await import('./workflow.js')
      return duoModels(io, login.accessToken)
    },
    stream: (options, messages, io) =>
      (async function* () {
        const { duoTurn } = await import('./workflow.js')
        yield* duoTurn(options, messages, io, options.apiKey ?? login.accessToken)
      })(),
  }),
}
