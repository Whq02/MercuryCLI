import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'qianfan',
  label: 'Baidu Qianfan',
  baseUrl: 'https://qianfan.baidubce.com/v2',
  dialect: 'chat-completions',
  keyEnv: ['QIANFAN_API_KEY'],
  keyPage: 'https://console.bce.baidu.com/iam/#/iam/apikey/list',
  keyPrefix: 'bce-v3/ALTAK-',
  models: [
    { id: 'deepseek-v4-pro', contextWindow: 1000000, maxOutputTokens: 131072, efforts: ['high', 'max'] },
    { id: 'deepseek-v4.1-flash', contextWindow: 1000000, maxOutputTokens: 131072, efforts: ['high', 'max'] },
    { id: 'glm-5.4', contextWindow: 1000000, maxOutputTokens: 128000 },
    { id: 'kimi-k2.6', contextWindow: 256000, maxOutputTokens: 256000 },
    { id: 'ernie-5.5-flash-preview', contextWindow: 1000000, maxOutputTokens: 1000000, efforts: ['low', 'medium', 'high'] },
    { id: 'minimax-m4', contextWindow: 1000000, maxOutputTokens: 262144 },
  ],
  needsReplyCap: true,
  liveList: true,
  skip: ['embedding', 'rerank', '^bge-', '^tao-', 'image', 'ocr', 'wizshot'],
  note: 'needs a key made for all apps, or one naming the app it calls',
  sources: [
    { url: 'https://cloud.baidu.com/doc/qianfan-api/s/ym9chdsy5', read: '2026-12-04' },
    { url: 'https://cloud.baidu.com/doc/qianfan-api/s/wmwbl48n4', read: '2026-12-06' },
    { url: 'https://cloud.baidu.com/doc/qianfan-api/s/Dmba8k71y', read: '2026-12-04' },
    { url: 'https://cloud.baidu.com/doc/qianfan-docs/s/7m95lyy43', read: '2026-12-09' },
    { url: 'https://cloud.baidu.com/doc/qianfan-docs/s/Wm95lyynv', read: '2026-12-09' },
  ],
}
