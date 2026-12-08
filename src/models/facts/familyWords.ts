import type { LoginFamilyValue } from '../sign-in/flow-cards/loginFamilyRows.js'

export function familyOfWord(word: string): LoginFamilyValue | undefined {
  switch (word) {
    case 'anthropic':
    case 'claude':
    case 'claudeai':
      return 'anthropic'
    case 'openai':
    case 'chatgpt':
    case 'gpt':
      return 'openai'
    case 'openrouter':
      return 'openrouter'
    case 'gemini':
    case 'google':
      return 'gemini'
    case 'huggingface':
    case 'hf':
      return 'huggingface'
    case 'moonshot':
    case 'kimi':
      return 'moonshot'
    case 'zai':
    case 'z.ai':
    case 'glm':
      return 'zai'
    case 'deepseek':
      return 'deepseek'
    case 'xai':
    case 'x.ai':
    case 'grok':
      return 'xai'
    case 'meta':
    case 'muse':
      return 'meta'
    case 'mistral':
      return 'mistral'
    case 'nous':
    case 'nous-portal':
      return 'nous'
    case 'zen':
    case 'opencode':
      return 'zen'
    case 'minimax':
      return 'minimax'
    case 'together':
      return 'together'
    case 'cohere':
      return 'cohere'
    case 'groq':
      return 'groq'
    case 'melious':
      return 'melious'
    case 'orcarouter':
      return 'orcarouter'
    case 'cerebras':
      return 'cerebras'
    case 'fireworks':
      return 'fireworks'
    case 'qwen':
      return 'qwen'
    case 'devin':
      return 'devin'
    case 'bedrock':
      return 'bedrock'
    default:
      return undefined
  }
}
