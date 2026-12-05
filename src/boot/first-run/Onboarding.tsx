import React, { useMemo, useState } from 'react'
import { exitChordNoticeText } from '../../screen/composer/ExitChordNotice.js'
import { setupTerminal, shouldOfferTerminalSetup } from '../../commands/keysetup/keysetup.js'
import { usePublish } from '../../screen/effects/effects.js'
import { useExitChord } from '../../screen/keys/useExitChord.js'
import { useTerminalSize } from '../../screen/fullscreen-layout/useTerminalSize.js'
import { Box, Text, usePreviewTheme, useTheme, useThemeSetting } from '../../screen/themedRenderer.js'
import { isAnthropicAuthEnabled } from '../../models/sign-in/credentials/auth.js'
import { resolveProviderUsability } from '../../models/roads/providerUsability.js'
import { namedOnlyFamilies } from '../../models/roads/providerUsage.js'
import { normalizeApiKeyForConfig } from '../../models/sign-in/credentials/authPortable.js'
import { getCustomApiKeyStatus } from '../../platform/settings/config.js'
import { env } from '../../platform/environment/env.js'
import { gracefulShutdown } from '../../platform/processes/gracefulShutdown.js'
import { critterDefForKey } from '../../screen/cockpit/critterData.js'
import { DEFAULT_THEME_SETTING } from '../../screen/theme/systemTheme.js'
import type { ThemeSetting } from '../../screen/theme/theme.js'
import { bootNotes } from '../../platform/substrate/bootNotes.js'
import { ApproveApiKey } from '../../models/sign-in/flow-cards/ApproveApiKey.js'
import { ConsoleOAuthFlow } from '../../models/sign-in/flow-cards/SignInFlow.js'
import { AMBER, FAINT, IVORY, SECOND } from '../../screen/theme/mercuryPalette.js'
import { MercurySetupFrame, useFirstRunCardsCentred, type SetupRailStep } from './MercurySetupFrame.js'
import { getSyntaxTheme } from '../../screen/structured-diff/colorDiff.js'
import { StructuredDiff } from '../../screen/structured-diff/StructuredDiff.js'
import { CritterArt } from '../../screen/widgets/CritterArt.js'
import { GLYPH } from '../../screen/theme/glyphs.js'
import { InteractiveRow } from '../../screen/widgets/InteractiveRow.js'
import { useSessionAccent } from '../../screen/widgets/sessionAccent.js'
import { useInteractiveList } from '../../screen/widgets/useInteractiveList.js'
import { useMercuryTokens } from '../../screen/widgets/useMercuryTokens.js'
import { connectableLoginFamilyCount, type TensorFoldOffer } from '../../models/sign-in/flow-cards/loginFamilyRows.js'
import { firstRunLoginsLegend } from '../../models/sign-in/flow-cards/loginsSearch.js'
import { useTensorFoldOffer } from '../../screen/tensorfold/tensorfoldFacts.js'
import { logError } from '../../platform/logs/errorLog.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'


type StepId = 'theme' | 'provider' | 'api-key' | 'guardrails' | 'terminal'

const THEME_ROWS: { value: ThemeSetting; label: string }[] = [
  { value: 'dark', label: 'Oasis dark · Oasis background' },
  { value: 'true-black', label: 'True Black · the same palette on a pure black background' },
  { value: 'mono', label: 'Black and white · no colour at all' },
]

const THEME_WORDS = {
  bubble: 'Choose your theme',
  tagline: 'Your theme applies throughout Mercury. Status colours stay the same in the two colour themes; Black and white paints none.',
  fileName: 'helm.tsx',
}

const GUARDRAILS_WORDS = {
  title: 'Guardrails',
  mistakes: 'Mercury can be wrong.',
  mistakesTail: ' Check its edits, and read a command before you run it.',
  injection: 'What Mercury reads can carry instructions for the model.',
  injectionTail: ' Work in folders you know.',
  row: ' ▸ continue',
}

const TERMINAL_WORDS = {
  title: 'Terminal keys',
  appleTweak: "Mercury can make Option+Enter add a new line and silence Terminal's bell. Yes writes those two keys into Terminal's own settings for every profile, with a backup kept beside them; Terminal needs a restart afterwards.",
  tweak: "Mercury can bind Shift+Enter in this terminal so the key adds a new line. Yes writes one keybinding into this terminal's own settings file, with a backup kept beside it.",
  install: 'yes, set it up',
  later: 'not now; use /keysetup later',
}

function signInIntro(tensorfold: boolean): string {
  return `Use a Claude or OpenAI subscription, usage-based billing, or connect one of the ${connectableLoginFamilyCount(tensorfold)} other providers listed below.`
}

export const SIGN_IN_WORDS = {
  intro: signInIntro(false),
}

const FITTING_PATCH = {
  oldStart: 1,
  newStart: 1,
  oldLines: 3,
  newLines: 3,
  lines: [
    ' export function bootHelm() {',
    '-  render(<Splash theme="plain" />)',
    '+  render(<Helm critter="crab" />)',
    ' }',
  ],
}

function FittingMascot({ rows }: { rows: number }): React.ReactNode {
  const accent = useSessionAccent()
  const def = critterDefForKey(accent.key)
  if (rows < 29) return null
  return <CritterArt def={def} />
}

function ThemeFitting({
  onKeep,
  onExit,
}: {
  onKeep: (value: ThemeSetting) => void
  onExit: () => void
}): React.ReactNode {
  const { rows, columns } = useTerminalSize()
  const themeSetting = useThemeSetting()
  const { setPreviewTheme, savePreview, cancelPreview } = usePreviewTheme()
  const [, setTheme] = useTheme()
  const accent = useSessionAccent().accent

  const { selectedIndex, rowProps } = useInteractiveList({
    rows: THEME_ROWS,
    rowId: r => r.value,
    idNamespace: 'onboarding:theme',
    initialId: themeSetting,
    onClose: () => {
      cancelPreview()
      onExit()
    },
    actions: [
      {
        key: 'return',
        hint: '↵ keep',
        run: r => {
          if (!r) return ''
          savePreview()
          setTheme(r.value)
          onKeep(r.value)
          return ''
        },
      },
    ],
  })

  usePublish(() => {
    const row = THEME_ROWS[selectedIndex]
    if (row) setPreviewTheme(row.value)
  }, [selectedIndex, setPreviewTheme])

  const previewed = THEME_ROWS[selectedIndex]?.value ?? themeSetting
  const syntaxTheme = getSyntaxTheme(previewed)
  const syntaxLine = syntaxTheme
    ? `syntax · ${syntaxTheme.theme} · ctrl+t toggles`
    : 'syntax · off · ctrl+t enables'

  const showMascot = rows >= 29
  return (
    <Box flexDirection="column">
      <Box flexDirection="row">
        {showMascot ? (
          <Box flexShrink={0} marginRight={1}>
            <FittingMascot rows={rows} />
          </Box>
        ) : null}
        <Box flexDirection="column" justifyContent="center">
          <Box flexDirection="row" alignItems="center">
            <Text color={FAINT}>─</Text>
            <Box borderStyle="round" borderColor={FAINT} paddingX={1} flexShrink={0}>
              <Text italic color={SECOND}>
                {THEME_WORDS.bubble}
              </Text>
            </Box>
          </Box>
        </Box>
      </Box>
      <Text color={SECOND}>{THEME_WORDS.tagline}</Text>
      <Box flexDirection="column" marginTop={1}>
        {THEME_ROWS.map((r, i) => (
          <InteractiveRow key={r.value} {...rowProps(r, i)}>
            <Text>
              <Text color={i === selectedIndex ? accent : FAINT}>
                {i === selectedIndex ? ' ▸ ' : '   '}
              </Text>
              <Text color={i === selectedIndex ? IVORY : SECOND}>{r.label}</Text>
            </Text>
          </InteractiveRow>
        ))}
      </Box>
      <Box
        flexDirection="column"
        marginTop={1}
        borderTop
        borderBottom
        borderLeft={false}
        borderRight={false}
        borderStyle="dashed"
        borderColor="subtle"
      >
        <Text color={SECOND}>{THEME_WORDS.fileName}</Text>
        <StructuredDiff patch={FITTING_PATCH} dim={false} filePath={THEME_WORDS.fileName} firstLine={null} width={Math.min(columns - 8, 92)} />
      </Box>
      <Text color={FAINT}>{syntaxLine}</Text>
    </Box>
  )
}

function ProviderStation({
  onSignedIn,
  onSkip,
  onBack,
  onLegend,
  tensorfold,
}: {
  onSignedIn: () => void
  onSkip: () => void
  onBack: () => void
  onLegend: (legend: string | null) => void
  tensorfold: TensorFoldOffer | null | undefined
}): React.ReactNode {
  const [epoch, setEpoch] = useState(0)
  const [note, setNote] = useState<string | null>(null)
  return (
    <Box flexDirection="column">
      <ConsoleOAuthFlow
        key={epoch}
        startingMessage={tensorfold ? signInIntro(true) : SIGN_IN_WORDS.intro}
        tensorfold={tensorfold ?? null}
        onDone={onSignedIn}
        onCancel={onBack}
        onAbandonLeg={() => setEpoch(current => current + 1)}
        onOpenaiDone={result => {
          if (result.ok) {
            onSignedIn()
            return
          }
          setNote(result.receipt)
          setEpoch(current => current + 1)
        }}
        onSkip={onSkip}
        onLegend={onLegend}
      />
      {note !== null ? (
        <Text wrap="wrap">
          <Text color={AMBER}>{`${GLYPH.warn} `}</Text>
          <Text color={SECOND}>{note}</Text>
        </Text>
      ) : null}
    </Box>
  )
}

function Guardrails({ onContinue, onBack }: { onContinue: () => void; onBack: () => void }): React.ReactNode {
  const tokens = useMercuryTokens()
  const mark = useFirstRunCardsCentred() ? tokens.cardBrown : AMBER
  const rows = [{ id: 'continue', label: 'continue' }]
  const { rowProps, selectedIndex } = useInteractiveList({
    rows,
    rowId: r => r.id,
    idNamespace: 'onboarding:guardrails',
    onClose: onBack,
    actions: [
      {
        key: 'return',
        hint: '↵ continue',
        run: () => {
          onContinue()
          return ''
        },
      },
    ],
  })
  return (
    <Box flexDirection="column">
      <Text bold color={IVORY}>
        {GUARDRAILS_WORDS.title}
      </Text>
      <Box flexDirection="column" marginTop={1}>
        <Text wrap="wrap">
          <Text color={mark}>{`${GLYPH.warn} `}</Text>
          <Text color={IVORY}>{GUARDRAILS_WORDS.mistakes}</Text>
          <Text color={SECOND}>{GUARDRAILS_WORDS.mistakesTail}</Text>
        </Text>
        <Text wrap="wrap">
          <Text color={mark}>{`${GLYPH.warn} `}</Text>
          <Text color={IVORY}>{GUARDRAILS_WORDS.injection}</Text>
          <Text color={SECOND}>{GUARDRAILS_WORDS.injectionTail}</Text>
        </Text>
      </Box>
      <Box marginTop={1}>
        <InteractiveRow {...rowProps(rows[0]!, 0)}>
          <Text>
            <Text color={selectedIndex === 0 ? IVORY : SECOND}>{GUARDRAILS_WORDS.row}</Text>
          </Text>
        </InteractiveRow>
      </Box>
    </Box>
  )
}

export function runOnboardingTerminalSetup(
  runSetup: () => Promise<unknown>,
  onSuccess: () => void,
  onError: (sentence: string) => void,
): Promise<void> {
  return runSetup()
    .then(() => {
      onSuccess()
    })
    .catch(error => {
      logError(error)
      onError(
        `Terminal setup failed (${error instanceof Error ? error.message : String(error)}) — run /keysetup later; press Enter to continue`,
      )
    })
}

function TerminalKeys({
  theme,
  onDone,
  onBack,
}: {
  theme: ThemeSetting
  onDone: () => void
  onBack: () => void
}): React.ReactNode {
  const accent = useSessionAccent().accent
  const [setupError, setSetupError] = useState<string | null>(null)
  const rows = [
    { id: 'install', label: TERMINAL_WORDS.install },
    { id: 'no', label: TERMINAL_WORDS.later },
  ]
  const { selectedIndex, rowProps } = useInteractiveList({
    rows,
    rowId: r => r.id,
    idNamespace: 'onboarding:terminal',
    initialId: 'no',
    onClose: setupError !== null ? onDone : onBack,
    actions: [
      {
        key: 'return',
        hint: '↵ select',
        run: r => {
          if (setupError !== null) {
            onDone()
            return ''
          }
          if (r?.id === 'install') {
            void runOnboardingTerminalSetup(
              () => setupTerminal(theme === 'auto' ? DEFAULT_THEME_SETTING : theme),
              onDone,
              setSetupError,
            )
          } else {
            onDone()
          }
          return ''
        },
      },
    ],
  })
  const tweak = env.terminal === 'Apple_Terminal' ? TERMINAL_WORDS.appleTweak : TERMINAL_WORDS.tweak
  return (
    <Box flexDirection="column">
      <Text bold color={IVORY}>
        {TERMINAL_WORDS.title}
      </Text>
      <Text color={SECOND}>{tweak}</Text>
      <Box flexDirection="column" marginTop={1}>
        {rows.map((r, i) => (
          <InteractiveRow key={r.id} {...rowProps(r, i)}>
            <Text>
              <Text color={i === selectedIndex ? accent : FAINT}>
                {i === selectedIndex ? ' ▸ ' : '   '}
              </Text>
              <Text color={i === selectedIndex ? IVORY : SECOND}>{r.label}</Text>
            </Text>
          </InteractiveRow>
        ))}
      </Box>
      {setupError !== null ? (
        <Box marginTop={1}>
          <Text color={AMBER}>{setupError}</Text>
        </Box>
      ) : null}
    </Box>
  )
}

type Props = {
  onDone(completedRail: SetupRailStep[]): void
}

export function Onboarding({ onDone }: Props): React.ReactNode {
  const [stepIndex, setStepIndex] = useState(0)
  const [providerLegend, setProviderLegend] = useState<string | null>(null)
  const [oauthEnabled] = useState(() => {
    const namedOnly = namedOnlyFamilies()
    return isAnthropicAuthEnabled() && !Object.values(resolveProviderUsability()).some(lane => lane.provider !== 'local' && lane.usable && !namedOnly.has(lane.provider))
  })
  const [theme] = useTheme()
  const exitState = useExitChord(() => {
    void gracefulShutdown(0)
  })
  const notes = bootNotes()
  const tensorfold = useTensorFoldOffer()

  const apiKeyNeedingApproval = useMemo(() => {
    if (!hostEnv().ANTHROPIC_API_KEY) {
      return ''
    }
    const truncated = normalizeApiKeyForConfig(hostEnv().ANTHROPIC_API_KEY!)
    if (getCustomApiKeyStatus(truncated) === 'new') {
      return truncated
    }
    return ''
  }, [])

  const stepIds = useMemo(() => {
    const ids: StepId[] = ['theme']
    if (oauthEnabled) ids.push('provider')
    if (apiKeyNeedingApproval) ids.push('api-key')
    ids.push('guardrails')
    if (shouldOfferTerminalSetup()) ids.push('terminal')
    return ids
  }, [oauthEnabled, apiKeyNeedingApproval])

  const currentId = stepIds[stepIndex]

  function advance(): void {
    if (stepIndex < stepIds.length - 1) {
      setStepIndex(stepIndex + 1)
    } else {
      onDone(stepIds.map(id => ({ key: id, label: railLabels[id], state: 'done' as const })))
    }
  }

  function back(): void {
    if (stepIndex > 0) setStepIndex(stepIndex - 1)
  }

  const railLabels: Record<StepId, string> = {
    theme: 'theme',
    provider: 'sign in',
    'api-key': 'key',
    guardrails: 'guardrails',
    terminal: 'terminal',
  }
  const railSteps: SetupRailStep[] = [
    ...stepIds.map(
      (id, idx): SetupRailStep => ({
        key: id,
        label: railLabels[id],
        state: idx < stepIndex ? 'done' : idx === stepIndex ? 'current' : 'pending',
      }),
    ),
    { key: 'trust', label: 'trust', state: 'pending' },
  ]
  const totalTags = stepIds.length + 1
  const stepTag = `${railLabels[currentId ?? 'theme']} · ${stepIndex + 1}/${totalTags}`

  const footers: Record<StepId, string> = {
    theme: '↑↓ preview · ↵ keep · esc exits',
    provider: providerLegend ?? firstRunLoginsLegend(),
    'api-key': '↑↓ move · ↵ select',
    guardrails: '↵ continue · esc back',
    terminal: '↑↓ move · ↵ select · esc back',
  }
  const footer = exitState.pending
    ? exitChordNoticeText(exitState.keyName)
    : footers[currentId ?? 'theme']

  let body: React.ReactNode = null
  switch (currentId) {
    case 'theme':
      body = (
        <ThemeFitting
          onKeep={() => advance()}
          onExit={() => {
            void gracefulShutdown(0)
          }}
        />
      )
      break
    case 'provider':
      body = <ProviderStation onSignedIn={advance} onSkip={advance} onBack={back} onLegend={setProviderLegend} tensorfold={tensorfold} />
      break
    case 'api-key':
      body = (
        <ApproveApiKey
          customApiKeyTruncated={apiKeyNeedingApproval}
          onDone={() => advance()}
        />
      )
      break
    case 'guardrails':
      body = <Guardrails onContinue={advance} onBack={back} />
      break
    case 'terminal':
      body = <TerminalKeys theme={theme} onDone={advance} onBack={back} />
      break
  }

  return (
    <MercurySetupFrame
      title="first run"
      stepTag={stepTag}
      steps={railSteps}
      firstRunCard
      footer={footer}
      bootNotes={notes}
    >
      {body}
    </MercurySetupFrame>
  )
}
