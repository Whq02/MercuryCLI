import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'modal',
  label: 'Modal',
  baseUrl: 'https://inference.us-west.modal.direct/v1',
  otherAddresses: ['https://inference.eu-west.modal.direct/v1'],
  dialect: 'chat-completions',
  keyEnv: ['MODAL_PROXY_TOKEN'],
  keyPage: 'https://modal.com/settings/proxy-auth-tokens',
  keyPrefix: 'wk-',
  sessionAffinityHeader: 'Modal-Routing-Affinity-Key',
  models: [],
  liveList: true,
  skip: ['embed'],
  note: 'create a Model API in Modal first',
  sources: [
    { url: 'https://modal.com/docs/guide/endpoint-integrations', read: '2026-12-04' },
    { url: 'https://modal.com/docs/guide/endpoints', read: '2026-12-04' },
    { url: 'https://modal.com/docs/guide/model-apis', read: '2026-12-04' },
    { url: 'https://modal.com/docs/guide/model-api-pricing', read: '2026-12-04' },
  ],
}
