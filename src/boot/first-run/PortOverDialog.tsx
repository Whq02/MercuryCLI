import React from 'react'
import { Box, Text } from '../../screen/themedRenderer.js'
import { Select } from '../../screen/select/index.js'
import { SpinnerGlyph } from '../../screen/spinner/SpinnerGlyph.js'
import { useAnimationFrame } from '../../screen/renderer/bindings/use-animation-frame.js'
import { PermissionDialog } from '../../permissions/cards/PermissionDialog.js'
import { useFirstRunCardsCentred } from './MercurySetupFrame.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { choosePortOver, portOver, type PortOverOutcome } from '../../platform/update-channel/portOver.js'

type Choice = 'stay' | 'later' | 'port-over'

type Stage = { kind: 'asking' } | { kind: 'porting'; step: string; line: string } | { kind: 'stopped'; words: string[] }

function stoppedWords(outcome: Exclude<PortOverOutcome, { state: 'ported' }>): string[] {
  return outcome.state === 'refused' ? [`Port over stopped at ${outcome.stage}: ${outcome.reason}`, outcome.remedy] : [outcome.note]
}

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
  const [stage, setStage] = React.useState<Stage>({ kind: 'asking' })

  const choose = (choice: Choice): void => {
    if (choice === 'later') {
      onDone(null)
      return
    }
    choosePortOver(choice)
    if (choice === 'stay') {
      onDone(null)
      return
    }
    setStage({ kind: 'porting', step: 'Porting over', line: '' })
    portOver({
      step: words => setStage(now => (now.kind === 'porting' ? { kind: 'porting', step: words, line: '' } : now)),
      output: line => setStage(now => (now.kind === 'porting' ? { ...now, line } : now)),
    }).then(
      outcome => (outcome.state === 'ported' ? onDone(outcome.command) : setStage({ kind: 'stopped', words: stoppedWords(outcome) })),
      error => setStage({ kind: 'stopped', words: [`Port over stopped: ${errorMessage(error)}`] }),
    )
  }

  if (stage.kind === 'porting') {
    return (
      <PermissionDialog title="Porting over" color={tone} titleColor={tone}>
        <Box paddingTop={1}>
          <PortingLine step={stage.step} line={stage.line} />
        </Box>
      </PermissionDialog>
    )
  }

  if (stage.kind === 'stopped') {
    return (
      <PermissionDialog title="Port over" color={tone} titleColor={tone}>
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

  return (
    <PermissionDialog title="Move to the new Mercury?" color={tone} titleColor={tone}>
      <Box flexDirection="column" gap={1} paddingTop={1}>
        <Text>
          Mercury {MACRO.VERSION} is the last version of this line. The new Mercury takes over your settings and sign-ins on its first start.
        </Text>
        <Select<Choice>
          options={[
            { label: 'Stay', value: 'stay', description: 'Updates stop and this version is kept.' },
            { label: 'Ask me later', value: 'later', description: 'Nothing changes; this asks again at the next start.' },
            { label: 'Port over', value: 'port-over', description: 'This install becomes the new Mercury and takes its updates from the new line.' },
          ]}
          defaultFocusValue="later"
          onChange={choose}
          onCancel={() => choose('later')}
          scrollMovesFocus={false}
        />
      </Box>
    </PermissionDialog>
  )
}
