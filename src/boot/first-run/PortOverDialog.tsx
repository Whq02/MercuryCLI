import React from 'react'
import { Box, Text } from '../../screen/themedRenderer.js'
import { Select } from '../../screen/select/index.js'
import { SpinnerGlyph } from '../../screen/spinner/SpinnerGlyph.js'
import { useAnimationFrame } from '../../screen/renderer/bindings/use-animation-frame.js'
import { PermissionDialog } from '../../permissions/cards/PermissionDialog.js'
import { useFirstRunCardsCentred } from './MercurySetupFrame.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { newLineAtStart, portOver } from '../../platform/update-channel/portOver.js'

type Stage = { kind: 'looking' } | { kind: 'porting'; step: string; line: string } | { kind: 'stopped'; words: string[] }

function PortingLine({ step, line }: { step: string; line: string }): React.ReactNode {
  const [ref, time] = useAnimationFrame(120)
  return (
    <Box flexDirection="column">
      <Box ref={ref} gap={1}>
        <SpinnerGlyph frame={Math.floor(time / 120)} time={time} messageColor="systemSpinner" />
        <Text>{step}</Text>
      </Box>
      {line === '' ? null : <Text dimColor wrap="truncate-end">{line}</Text>}
    </Box>
  )
}

export function PortOverDialog({ onDone }: { onDone: (command: string | null) => void }): React.ReactNode {
  const tone = useFirstRunCardsCentred() ? 'cardBrown' : 'warning'
  const [stage, setStage] = React.useState<Stage>({ kind: 'looking' })

  React.useEffect(() => {
    const stopped = (words: string[]): void => setStage({ kind: 'stopped', words })
    newLineAtStart()
      .then(listed => {
        if (!listed) return onDone(null)
        setStage({ kind: 'porting', step: 'reading the release list', line: '' })
        return portOver({
          step: words => setStage(now => (now.kind === 'porting' ? { kind: 'porting', step: words, line: '' } : now)),
          output: line => setStage(now => (now.kind === 'porting' ? { ...now, line } : now)),
        }).then(outcome => {
          if (outcome.state === 'ported') return onDone(outcome.command)
          if (outcome.state === 'refused') return stopped([`The move stopped at ${outcome.stage}: ${outcome.reason}`, outcome.remedy])
          return onDone(null)
        })
      })
      .catch(error => stopped([`The move stopped: ${errorMessage(error)}`]))
  }, [])

  if (stage.kind === 'looking') return null

  if (stage.kind === 'porting') {
    return (
      <PermissionDialog title="Moving to the new Mercury" color={tone} titleColor={tone}>
        <Box flexDirection="column" gap={1} paddingTop={1}>
          <Text>Mercury {MACRO.VERSION} is the last version of this line. The new Mercury takes over your settings and sign-ins when it starts.</Text>
          <PortingLine step={stage.step} line={stage.line} />
        </Box>
      </PermissionDialog>
    )
  }

  return (
    <PermissionDialog title="Moving to the new Mercury" color={tone} titleColor={tone}>
      <Box flexDirection="column" gap={1} paddingTop={1}>
        <Box flexDirection="column">
          {stage.words.map(words => (
            <Text key={words}>{words}</Text>
          ))}
        </Box>
        <Select
          options={[{ label: `Continue on ${MACRO.VERSION}`, value: 'continue' }]}
          onChange={() => onDone(null)}
          onCancel={() => onDone(null)}
          scrollMovesFocus={false}
        />
      </Box>
    </PermissionDialog>
  )
}
