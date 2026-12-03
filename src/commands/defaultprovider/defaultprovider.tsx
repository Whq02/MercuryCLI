import * as React from 'react'
import { Box, Text, wrapText } from '../../screen/themedRenderer.js'
import { useModalOrTerminalSize } from '../../screen/overlays/modalContext.js'
import { useTerminalSize } from '../../screen/fullscreen-layout/useTerminalSize.js'
import { PopupForm } from '../../screen/overlays/PopupForm.js'
import { Select } from '../../screen/select/index.js'
import { useMercuryTokens } from '../../screen/widgets/useMercuryTokens.js'
import { providerDisplayName } from '../../models/roads/routeLaw.js'
import { presenceIdentityWords, presenceSignedIn, providerFamilyPresences, type ProviderFamilyPresence } from '../../models/roads/providerUsage.js'
import {
  knownDefaultProviderFamilies,
  switchDefaultProvider,
} from '../../models/facts/defaultProviderRung.js'
import {
  computedDefault,
  describeComputedDefault,
  type ComputedDefault,
} from '../../models/catalogue/computedDefault.js'
import type {
  LocalJSXCommandCall,
  LocalJSXCommandOnDone,
} from '../catalogue/command.js'


export function parseDefaultProviderWord(token: string | undefined): string | undefined {
  switch ((token ?? '').toLowerCase()) {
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
    case 'local':
      return 'local'
    case 'compat':
    case 'openai-compat':
    case 'custom':
      return 'openai-compat'
    default:
      return undefined
  }
}

function loginsWord(family: string): string {
  return family === 'openai-compat' ? 'compat' : family
}

export function defaultProviderRowWords(id: string, presence: ProviderFamilyPresence | undefined): string {
  if (presence?.credentialed !== true) return `not connected — /logins ${loginsWord(id)} signs it in first`
  if (!presenceSignedIn(presence)) return `${presence.credentialLabel ?? 'a key'} is set, not a sign-in until you pick it here`
  return presenceIdentityWords(presence) ?? 'signed in'
}

function standing(decision: ComputedDefault): string {
  return decision.provider === null
    ? decision.row
    : `${decision.row} (${decision.setting}) on ${providerDisplayName(decision.provider)}`
}

function switchReceipt(family: string, recorded: boolean): string {
  const name = providerDisplayName(family)
  if (!recorded) {
    return `Default provider NOT switched — the sign-in ledger could not record ${name}; the default stays ${standing(computedDefault())}.`
  }
  const decision = computedDefault()
  if (decision.provider === family) {
    return `Default provider set to ${name} — default model now ${decision.setting} (${decision.row}); fresh sessions start there. Recorded in the sign-in ledger; a later sign-in moves it.`
  }
  const considered = decision.considered.find(c => c.family === family)
  if (considered === undefined) {
    return `Default provider set to ${name} — it holds no credential yet, so the default stays ${standing(decision)}; /logins ${loginsWord(family)} signs it in and the switch takes effect then. Recorded in the sign-in ledger.`
  }
  const why = considered.verdict.usable ? 'its row was not chosen' : considered.verdict.why
  return `Default provider set to ${name} — it offers no usable row yet (${why}), so the default stays ${standing(decision)}. Recorded in the sign-in ledger.`
}

function currentLine(decision: ComputedDefault): string {
  return `Default: ${describeComputedDefault(decision, providerDisplayName)}.`
}

function DefaultProviderPicker({ onDone }: { onDone: LocalJSXCommandOnDone }): React.ReactNode {
  const tokens = useMercuryTokens()
  const { rows, columns } = useModalOrTerminalSize(useTerminalSize())
  const width = Math.max(1, columns - 1)
  const decision = computedDefault()
  const current = decision.provider ?? undefined
  const presences = providerFamilyPresences()
  const options = knownDefaultProviderFamilies().map(id => {
    const presence = presences.find(p => p.id === id)
    const marks: string[] = []
    if (id === current) marks.push('current')
    marks.push(defaultProviderRowWords(id, presence))
    return { label: `${providerDisplayName(id)} — ${marks.join(' · ')}`, value: id }
  })
  const explanation = `${currentLine(decision)} The default is the provider of the most recent sign-in; a switch here is your word that a provider is the most recent, and the next sign-in moves it again. Explicit /model picks always win.`
  const hint = '↑↓ move · pgup/pgdn page · ↵ sets · esc closes'
  const lineCount = (text: string, span = width) => wrapText(text, Math.max(1, span), 'wrap').split('\n').length
  const listRows = Math.max(1, rows - 4 - lineCount(explanation) - lineCount(hint))
  const rowHeight = Math.max(1, ...options.map(option => lineCount(option.label, width - 8)))
  return (
    <Box flexDirection="column" gap={1} paddingLeft={1} flexShrink={0}>
      <Text bold>Default provider</Text>
      <Text dimColor>{explanation}</Text>
      <PopupForm width={width} rows={listRows}>
      <Select
        visibleOptionCount={Math.max(1, Math.floor(listRows / rowHeight))}
        options={options}
        {...(current !== undefined ? { defaultFocusValue: current } : {})}
        onChange={value => {
          onDone(switchReceipt(value, switchDefaultProvider(value)))
        }}
        onCancel={() => onDone(undefined, { display: 'skip' })}
      />
      </PopupForm>
      <Text color={tokens.textSecondary}>{hint}</Text>
    </Box>
  )
}

export const call: LocalJSXCommandCall = async (onDone, _context, args) => {
  const token = (args ?? '').trim().split(/\s+/).filter(Boolean)[0]
  if (token !== undefined) {
    const family = parseDefaultProviderWord(token)
    if (family === undefined) {
      onDone(
        `Unknown provider '${token}' — the vocabulary: anthropic · openai · openrouter · gemini · huggingface · moonshot · zai · deepseek · xai · meta · mistral · compat · local · nous · zen · minimax · together · cohere · groq · orcarouter · melious · cerebras · fireworks · qwen · devin · bedrock.`,
      )
      return null
    }
    onDone(switchReceipt(family, switchDefaultProvider(family)))
    return null
  }
  return <DefaultProviderPicker onDone={onDone} />
}
