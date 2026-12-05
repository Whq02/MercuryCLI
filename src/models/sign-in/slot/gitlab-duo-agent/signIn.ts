import { passedOverAs } from '../../../../platform/errors/passedOver.js'
import type { SignIn } from '../signIn.js'

const VSCODE_APP = '36f2a70cddeb5a0889d4fd8295c241b7e9848e89cf9e599d0eed2d8e5350fbf5'
const GITLAB = 'https://gitlab.com'
const TOKEN_URL = `${GITLAB}/oauth/token`
const REDIRECT = 'vscode://gitlab.gitlab-workflow/authentication'
const CHANGE = 'yes'

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

export const signIn: SignIn = {
  id: 'gitlab-duo-agent',
  label: 'GitLab Duo Agent',
  how: 'browser sign-in and a pasted address',
  hosts: () => ['gitlab.com', '*.runway.gitlab.net'],
  plainEnv: ['GITLAB_DUO_NAMESPACE_ID', 'GITLAB_DUO_PROJECT_ID'],
  sources: [
    { url: 'https://docs.gitlab.com/api/oauth2/', read: '2026-12-04' },
    { url: 'https://docs.gitlab.com/administration/gitlab_duo_self_hosted/', read: '2026-12-04' },
    { url: 'https://docs.gitlab.com/subscriptions/subscription-add-ons/', read: '2026-12-04' },
    { url: 'https://about.gitlab.com/pricing/', read: '2026-12-04' },
    { url: 'https://docs.gitlab.com/user/duo_agent_platform/turn_on_off/', read: '2026-12-05' },
  ],
  start: async (ui, io, flows) => {
    const groupSettings = await ui.ask({
      name: 'groupSettings',
      label: "GitLab Duo Agent needs three settings on in the top-level GitLab group it runs in: GitLab Duo Agent Platform; external MCP tools; and experiment and beta GitLab Duo features, which GitLab puts under its Testing Agreement. They change for the whole group, and only the group's Owner can change them. Turn them on?",
      choices: [{ value: CHANGE, label: 'Yes, turn them on for the whole group' }, { value: 'no', label: 'No, change nothing in GitLab' }],
      unasked: 'no',
    })
    const { login } = await flows.browser({ authorizeUrl: `${GITLAB}/oauth/authorize`, tokenUrl: TOKEN_URL, clientId: VSCODE_APP, scope: 'api', redirect: { uri: REDIRECT } })
    const user = await io.fetch(`${GITLAB}/api/v4/user`, { headers: { accept: 'application/json', authorization: `Bearer ${login.accessToken}` } })
    const who = user.ok ? text(((await user.json().catch(passedOverAs(undefined))) as { username?: unknown } | undefined)?.username) : undefined
    if (!user.ok) await user.body?.cancel()
    ui.say(groupSettings === CHANGE ? 'The first turn asks GitLab to turn the three settings on.' : 'Nothing in your GitLab group will be changed.')
    return { ...login, ...(who !== undefined ? { who } : {}), fields: { ...login.fields, groupSettings } }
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
        yield* duoTurn(options, messages, io, options.apiKey ?? login.accessToken, login.fields?.groupSettings === CHANGE)
      })(),
  }),
}
