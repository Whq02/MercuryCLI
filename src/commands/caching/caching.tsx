import * as React from 'react'
import { Box, Text, useInput, type DOMElement } from '../../screen/themedRenderer.js'
import { popupPageRows, usePopupListNavigation } from '../../screen/select/popup-list.js'
import { CursorRow } from '../../screen/widgets/CursorRow.js'
import { CommandCenter } from '../../screen/widgets/components.js'
import { useMercuryTokens } from '../../screen/widgets/useMercuryTokens.js'
import {
  COMMAND_SETTINGS_ROWS,
  menuRowChoices,
  readBootDefaultsProfileStrict,
  readBootEnvChoicesStrict,
  realEnvPin,
  writeBootEnvChoice,
  type MenuChoice,
} from '../../platform/substrate/startupMenu.js'
import { flagSpellings } from '../../platform/substrate/flagRegistry.js'
import { CACHE_COST } from '../../platform/cache-clock/cacheClockCore.js'
import { getInitialSettings } from '../../platform/settings/settings.js'
import { providerDisplayName, type CallModelRoute } from '../../models/roads/routeLaw.js'
import { DEEPSEEK_DISPLAY_PINS } from '../../models/facts/pins/deepseekPins.js'
import { KIMI_DISPLAY_PINS } from '../../models/facts/pins/kimiPins.js'
import type { LocalJSXCommandCall, LocalJSXCommandOnDone } from '../catalogue/command.js'


const TTL_ROW = COMMAND_SETTINGS_ROWS.find(r => r.env === 'MERCURY_CACHE_TTL')!

function readDialState(): {
  saved: string | null
  envPin: { spelling: string; value: string } | null
  readError: string | null
} {
  const res = readBootEnvChoicesStrict()
  if (!res.ok) {
    return {
      saved: null,
      envPin: realEnvPin(TTL_ROW.env),
      readError: `could not be read (${res.reason})`,
    }
  }
  const saved = res.env
  const savedSpelling = flagSpellings(TTL_ROW.env).find(sp => saved[sp] !== undefined)
  return {
    saved: savedSpelling !== undefined ? (saved[savedSpelling] ?? null) : null,
    envPin: realEnvPin(TTL_ROW.env),
    readError: null,
  }
}

interface FamilyCachingRow {
  route: CallModelRoute
  lines: string[]
  dial?: boolean
}

function pinnedCacheHitLines(
  pins: ReadonlyArray<{ displayName: string; observedAt: string; costInPerMtok?: number; cachedInPerMtok?: number }>,
): string[] | null {
  const withCache = pins.filter(p => p.cachedInPerMtok !== undefined)
  if (withCache.length === 0) return null
  const observed = withCache[0]!.observedAt
  return [
    `automatic on the provider side — recorded cache-hit input pricing (observed ${observed}):`,
    ...withCache.map(p =>
      p.costInPerMtok !== undefined
        ? `${p.displayName}: $${p.cachedInPerMtok}/M cache-hit vs $${p.costInPerMtok}/M miss`
        : `${p.displayName}: $${p.cachedInPerMtok}/M cache-hit`,
    ),
  ]
}

function familyRows(): FamilyCachingRow[] {
  return [
    {
      route: 'anthropic',
      dial: true,
      lines: [
        'how long Anthropic keeps your conversation cached between prompts — Anthropic calls only',
        `adaptive picks per session from how you actually work · 1h is explicit billing consent`,
        `cache economy: reads ${CACHE_COST.read}× input price · 5m writes ${CACHE_COST.write5m}× · 1h writes ${CACHE_COST.write1h}×`,
      ],
    },
    {
      route: 'openai',
      lines: [
        'automatic for prompts ≥1,024 tokens — no code changes',
        getInitialSettings().routing?.openai?.promptCacheTtl === '12h'
          ? 'GPT-5.6+ with an API key: shared prefix marked, kept 12h (routing.openai.promptCacheTtl) · writes 2.5×'
          : 'GPT-5.6+ with an API key: shared prefix marked, kept 30m · routing.openai.promptCacheTtl 12h keeps it 12h',
        'cached input 0.1× (GPT-6.3 Astra, 6.2 Astra/Sol and 6.1 Sol/Terra: 0.05×) · GPT-5.6+ cache writes 1.25× for 30m, 2.5× for 12h (observed 2026-12-12)',
      ],
    },
    {
      route: 'gemini',
      lines: [
        "context caching, Google's own mechanism (observed 2026-08-24):",
        'implicit caching automatic on Gemini 2.5+ · minimum 2,048–4,096 tokens by model',
        'explicit cache objects exist for manual reuse · savings pass on automatically',
      ],
    },
    {
      route: 'deepseek',
      lines: pinnedCacheHitLines(DEEPSEEK_DISPLAY_PINS) ?? ['no caching mechanism recorded — nothing to adjust'],
    },
    {
      route: 'moonshot',
      lines: pinnedCacheHitLines(KIMI_DISPLAY_PINS) ?? ['no caching mechanism recorded — nothing to adjust'],
    },
    { route: 'zai', lines: ['no caching mechanism recorded for GLM — nothing to adjust'] },
    {
      route: 'openrouter',
      lines: ['GPT-6.3 Astra: Mercury marks shared instructions on Chat and Responses. The provider sets the cache lifetime.'],
    },
    {
      route: 'zen',
      lines: ['GPT-6.3 Astra: Mercury sends reusable instructions first. Zen decides what to cache.'],
    },
    {
      route: 'openai-compat',
      lines: ['the operator-named endpoint decides — nothing recorded, nothing to adjust here'],
    },
    { route: 'huggingface', lines: ['no caching mechanism recorded — nothing to adjust'] },
    { route: 'local', lines: ['your own server — no API-side prompt caching to tune'] },
  ]
}

function CachingSurface({ onDone }: { onDone: LocalJSXCommandOnDone }): React.ReactNode {
  const t = useMercuryTokens()
  const rows = React.useMemo(familyRows, [])
  const choices: MenuChoice[] = React.useMemo(() => menuRowChoices(TTL_ROW), [])
  const rowNodes = React.useRef(new Map<number, DOMElement>())
  const [cursor, setCursor] = React.useState(0)
  const [dial, setDial] = React.useState(readDialState)
  const [receipt, setReceipt] = React.useState<string | null>(null)
  const [note, setNote] = React.useState<string | null>(null)

  usePopupListNavigation(cursor, rows.length, () => popupPageRows(rowNodes.current.values()), setCursor)
  const close = (): void => onDone(undefined, { display: 'skip' })

  const cycle = (direction: 1 | -1): void => {
    if (!rows[cursor]?.dial) return
    if (dial.envPin !== null) {
      setNote(
        `pinned by the environment (${dial.envPin.spelling}=${dial.envPin.value}) — explicit env always wins; unset it to dial from here`,
      )
      return
    }
    const currentIndex = choices.findIndex(c => c.value === dial.saved)
    const nextIndex =
      (Math.max(0, currentIndex) + direction + choices.length) % choices.length
    const next = choices[nextIndex]!
    const written = writeBootEnvChoice(TTL_ROW.env, next.value)
    if (!written.ok) {
      setNote(written.reason)
      return
    }
    setNote(null)
    setDial(readDialState())
    const prof = readBootDefaultsProfileStrict()
    setReceipt(prof.ok ? (prof.profile?.receipt ?? null) : null)
    if (!prof.ok) setNote(`could not be read (${prof.reason})`)
  }

  useInput((input, key) => {
    if (key.escape) return close()
    if (key.return || input === ' ' || key.rightArrow) return cycle(1)
    if (key.leftArrow) return cycle(-1)
  })

  const dialLabel = (c: MenuChoice): string => c.label
  const currentValue = dial.envPin !== null ? dial.envPin.value : dial.saved

  return (
    <CommandCenter
      view="caching"
      bodyOwnsPageKeys
      subtitle="every family's prompt-caching truth"
      footer="↑↓ family · pgup/pgdn page · ↵/space/←→ turn the dial where a row has one · esc close"
      onClose={close}
      captureInput={false}
      closeKeys="esc"
    >
      <Box flexDirection="column" gap={0}>
        {rows.map((row, i) => {
          const focused = i === cursor
          const marker = focused ? '▸' : ' '
          return (
            <Box key={row.route} ref={node => { if (node) rowNodes.current.set(i, node); else rowNodes.current.delete(i) }} flexDirection="column">
            <CursorRow selected={focused} flexDirection="column">
              <Box>
                <Text color={focused ? t.accent : t.textPrimary} bold={focused}>
                  {marker} {providerDisplayName(row.route)}
                </Text>
                {row.dial ? (
                  <Text color={t.textInstruction}>
                    {'  '}
                    {choices.map((c, ci) => {
                      const active =
                        dial.envPin === null
                          ? c.value === dial.saved
                          : c.value === dial.envPin.value
                      return (
                        <Text
                          key={ci}
                          color={active ? t.accent : t.textInstruction}
                          bold={active}
                        >
                          {ci > 0 ? ' · ' : ''}
                          {dialLabel(c)}
                        </Text>
                      )
                    })}
                    {dial.envPin !== null ? (
                      <Text color={t.warning}> (env-pinned)</Text>
                    ) : null}
                  </Text>
                ) : null}
              </Box>
              {}
              {row.lines.map((line, li) => (
                <Box key={li} paddingLeft={3}>
                  <Text color={t.textInstruction}>{line}</Text>
                </Box>
              ))}
              {row.dial && receipt !== null ? (
                <Box paddingLeft={3}>
                  <Text color={t.success}>{receipt}</Text>
                </Box>
              ) : null}
              {row.dial && (note ?? dial.readError) !== null ? (
                <Box paddingLeft={3}>
                  <Text color={t.warning}>{note ?? dial.readError}</Text>
                </Box>
              ) : null}
            </CursorRow>
            </Box>
          )
        })}
        {currentValue === '1h' ? (
          <Text color={t.textInstruction}>
            1h doubles every cache write — the saved choice is the consent
          </Text>
        ) : null}
      </Box>
    </CommandCenter>
  )
}

export const call: LocalJSXCommandCall = async (onDone, _context) => {
  return <CachingSurface onDone={onDone} />
}
