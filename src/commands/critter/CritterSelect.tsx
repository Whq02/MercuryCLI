import * as React from 'react'
import { Box, Text, useInput } from '../../screen/themedRenderer.js'
import { SQUARE_DOCK_ART_LINES, critterDefForKey } from '../../screen/cockpit/critterData.js'
import { FAINT, TEAL } from '../../screen/theme/mercuryPalette.js'
import { CommandCenter, SectionHeader } from '../../screen/widgets/components.js'
import { AnimatedCritterArt } from '../../screen/widgets/AnimatedCritterArt.js'
import { InteractiveRow } from '../../screen/widgets/InteractiveRow.js'
import { GLYPH, padTo } from '../../screen/theme/glyphs.js'
import {
  ALL_CRITTERS,
  isCritterShown,
  setCritterShown,
  setSessionCritter,
  persistSessionCritter,
  useCritterShown,
  useSessionAccent,
  type Critter,
} from '../../screen/widgets/sessionAccent.js'
import { useInteractiveList } from '../../screen/widgets/useInteractiveList.js'
import { critterVisibilityReceipt } from './critter.js'

const NAME_CELL_WIDTH = 16

type CritterRow =
  | { kind: 'critter'; critter: Critter; index: number }
  | { kind: 'visibility' }

export function CritterSelect({ onClose }: { onClose: () => void }): React.ReactNode {
  const activeAccent = useSessionAccent()
  const shown = useCritterShown()
  const liveActive = activeAccent.key
  const liveActiveIndex = Math.max(
    0,
    ALL_CRITTERS.findIndex(c => c.key === liveActive),
  )
  const dockDefs = React.useMemo(() => ALL_CRITTERS.map(c => critterDefForKey(c.key)), [])
  const rows = React.useMemo<readonly CritterRow[]>(
    () => [
      ...ALL_CRITTERS.map((critter, index): CritterRow => ({ kind: 'critter', critter, index })),
      { kind: 'visibility' },
    ],
    [],
  )

  const nav = useInteractiveList({
    rows,
    rowId: row => (row.kind === 'critter' ? row.critter.key : 'visibility'),
    idNamespace: 'critter',
    initialId: ALL_CRITTERS[liveActiveIndex]?.key,
    orientation: 'vertical',
    onClose,
    actions: [
      {
        key: 'return',
        when: row => row.kind === 'critter',
        run: picked => {
          if (picked?.kind === 'critter') {
            setSessionCritter(picked.critter.key)
            persistSessionCritter(picked.critter.key)
            return `switched to ${picked.critter.name} — yours across relaunches (MERCURY_CRITTER overrides)`
          }
          return null
        },
        hint: 'pick',
      },
      {
        key: 'return',
        when: row => row.kind === 'visibility',
        run: () => {
          const next = !isCritterShown()
          setCritterShown(next)
          return critterVisibilityReceipt(next, true)
        },
        hint: 'toggle',
      },
      {
        key: 't',
        when: row => row.kind === 'critter',
        run: picked => {
          if (picked?.kind === 'critter') {
            setSessionCritter(picked.critter.key)
            return `trying ${picked.critter.name} — this session only (↵ to keep it)`
          }
          return null
        },
        hint: 'try once',
      },
    ],
  })

  useInput((input, key) => {
    if (key.leftArrow) {
      nav.moveTo(Math.max(0, nav.selectedIndex - 1))
      return
    }
    if (key.rightArrow) {
      nav.moveTo(Math.min(rows.length - 1, nav.selectedIndex + 1))
      return
    }
    const n = Number(input)
    if (Number.isInteger(n) && n >= 1 && n <= ALL_CRITTERS.length) nav.moveTo(n - 1)
  })

  const sel = nav.selectedIndex
  const selectedRow = rows[sel]
  const previewIndex = selectedRow?.kind === 'critter' ? selectedRow.index : liveActiveIndex

  return (
    <CommandCenter
      view="critter"
      onClose={onClose}
      captureInput={false}
      footer={(nav.hints ? nav.hints + ' · ' : '') + `${nav.motionHint} / click move`}
    >
      <SectionHeader>Session theme</SectionHeader>
      <Box flexDirection="row">
        <Box flexDirection="column" width={27} flexShrink={0}>
          {rows.map((row, i) => {
            const on = i === sel
            if (row.kind === 'visibility') {
              return (
                <InteractiveRow key="visibility" {...nav.rowProps(row, i)} height={1}>
                  <Text wrap="truncate-end">
                    <Text color={on ? activeAccent.accent : FAINT}>{on ? `${GLYPH.prompt} ` : '  '}</Text>
                    <Text bold={on}>{padTo('show critter', NAME_CELL_WIDTH)}</Text>
                    <Text color={shown ? TEAL : FAINT}>{shown ? 'on' : 'off'}</Text>
                  </Text>
                </InteractiveRow>
              )
            }
            const c = row.critter
            const active = c.key === liveActive
            return (
              <InteractiveRow key={c.key} {...nav.rowProps(row, i)} height={1}>
                <Text wrap="truncate-end">
                  <Text color={on ? c.accent : FAINT}>{on ? `${GLYPH.prompt} ` : '  '}</Text>
                  <Text bold={on} color={c.accent}>{padTo(`[${row.index + 1}] ${c.name}`, NAME_CELL_WIDTH)}</Text>
                  {active ? <Text color={TEAL}>current</Text> : null}
                </Text>
              </InteractiveRow>
            )
          })}
        </Box>
        <Box marginLeft={4} height={SQUARE_DOCK_ART_LINES} flexDirection="column" justifyContent="flex-end" flexShrink={0}>
          <AnimatedCritterArt def={dockDefs[previewIndex]!} square specimen />
        </Box>
      </Box>
      {nav.note ? (
        <Box marginTop={1}>
          <Text color={TEAL}>{nav.note}</Text>
        </Box>
      ) : null}
    </CommandCenter>
  )
}
