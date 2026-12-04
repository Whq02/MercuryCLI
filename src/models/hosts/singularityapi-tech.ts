import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'singularityapi-tech',
  label: 'Singularity API Reserved Lanes',
  baseUrl: 'https://api.singularityapi.tech/v1',
  dialect: 'chat-completions',
  keyEnv: ['SINGULARITYAPI_TECH_API_KEY'],
  keyPage: 'https://app.singularityapi.tech/compute/billing',
  models: [
    { id: 'deepseek-ai/DeepSeek-V4.1-Flash', contextWindow: 1000000, images: true, efforts: ['low', 'high', 'xhigh', 'max'] },
  ],
  liveList: true,
  note: 'answers only in the hours you have booked a lane',
  sources: [
    { url: 'https://www.singularityapi.tech', read: '2026-12-04' },
    { url: 'https://github.com/can1357/oh-my-pi/blob/d9cccc82ec376441caf3e4b9ebbbdfc4852e7bb3/packages/catalog/src/compat/rules/auth/singularityapi-tech.kdl', read: '2026-12-04' },
    { url: 'https://github.com/can1357/oh-my-pi/blob/d9cccc82ec376441caf3e4b9ebbbdfc4852e7bb3/packages/catalog/src/compat/rules/providers/singularityapi-tech.kdl', read: '2026-12-04' },
  ],
}
