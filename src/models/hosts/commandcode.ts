import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'commandcode',
  label: 'Command Code',
  baseUrl: 'https://api.commandcode.ai/provider/v1',
  dialect: 'chat-completions',
  keyEnv: ['COMMAND_CODE_API_KEY', 'COMMANDCODE_API_KEY'],
  keyPage: 'https://commandcode.ai/studio',
  models: [
    { id: 'deepseek/deepseek-v4.1-flash', contextWindow: 1000000, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek/deepseek-v4-pro', contextWindow: 1000000, images: false, efforts: ['high', 'max'] },
    { id: 'moonshotai/Kimi-K3', contextWindow: 1000000, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'zai-org/GLM-5.3', contextWindow: 1000000, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'Qwen/Qwen3.8-Max', contextWindow: 1000000, images: true, efforts: ['low', 'medium', 'xhigh'] },
    { id: 'gpt-6-sol', contextWindow: 1050000, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  ],
  liveList: true,
  skip: ['^claude-'],
  note: 'bills API calls to bought credits or a GOAT-or-higher plan, never the Go plan',
  sources: [
    { url: 'https://commandcode.ai/docs/provider', read: '2026-12-04' },
    { url: 'https://commandcode.ai/docs/reference/cli/models', read: '2026-12-04' },
    { url: 'https://commandcode.ai/docs/studio', read: '2026-12-04' },
    { url: 'https://api.commandcode.ai/provider/v1/models', read: '2026-12-04' },
  ],
}
