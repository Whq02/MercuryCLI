import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'sakana',
  label: 'Sakana AI',
  baseUrl: 'https://api.sakana.ai/v1',
  dialect: 'responses',
  keyEnv: ['SAKANA_API_KEY', 'FUGU_API_KEY'],
  keyPage: 'https://console.sakana.ai/api-keys',
  keyPrefix: 'fish_',
  models: [
    { id: 'fugu', contextWindow: 1000000, images: true, efforts: ['high', 'xhigh'] },
    { id: 'fugu-max', contextWindow: 1000000, images: true, efforts: ['high', 'xhigh'] },
    { id: 'fugu-ultra', contextWindow: 1000000, images: true, efforts: ['high', 'xhigh'] },
    { id: 'fugu-ultra-v1.1', contextWindow: 1000000, images: true, efforts: ['high', 'xhigh', 'max'] },
  ],
  liveList: true,
  note: 'not served in the EU or EEA, the UK or Switzerland',
  sources: [
    { url: 'https://console.sakana.ai/get-started', read: '2026-12-04' },
    { url: 'https://console.sakana.ai/models', read: '2026-12-04' },
    { url: 'https://console.sakana.ai/pricing', read: '2026-12-04' },
    { url: 'https://sakana.ai/fugu/', read: '2026-12-04' },
  ],
}
