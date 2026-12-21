import React from 'react'
import { Box, Text } from '../../screen/themedRenderer.js'
import { Select } from '../../screen/select/index.js'
import { SpinnerGlyph } from '../../screen/spinner/SpinnerGlyph.js'
import { ProgressBar } from '../../screen/theme/ProgressBar.js'
import { useAnimationFrame } from '../../screen/renderer/bindings/use-animation-frame.js'
import useInput from '../../screen/renderer/bindings/use-input.js'
import { PermissionDialog } from '../../permissions/cards/PermissionDialog.js'
import { useFirstRunCardsCentred } from './MercurySetupFrame.js'
import { startImmediate, startTimeout, stopImmediate, stopTimeout } from '../../platform/async/timers.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { answerNo, movedWords, newMercuryAtStart, portOver, type PortOverOutcome } from '../../platform/update-channel/portOver.js'

type Choice = 'yes' | 'later' | 'no'

type Download = { got: number; of: number | null }

type Stage =
  | { kind: 'looking' }
  | { kind: 'asking'; version: string }
  | { kind: 'moving'; step: string; line: string; download: Download | null }
  | { kind: 'stopped'; words: string[] }

const BAR_CELLS = 30
const BYTES_IN_MB = 1_000_000
const FIRST_SECOND_MS = 1000

type Guard = 'early' | 'sure' | 'open'

function sentence(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function stoppedWords(outcome: Exclude<PortOverOutcome, { state: 'ported' }>): string[] {
  const stays = `Mercury ${MACRO.VERSION} stays as it was`
  return outcome.state === 'refused' ? [`The move stopped at ${outcome.stage}: ${outcome.reason}`, `${sentence(outcome.holds)}. The next start asks again.`] : [sentence(outcome.note), `${stays}. The next start asks again.`]
}

function DownloadBar({ got, of }: Download): React.ReactNode {
  const megabytes = (bytes: number): string => String(Math.round(bytes / BYTES_IN_MB))
  if (of === null) return <Text dimColor>{megabytes(got)} MB</Text>
  return (
    <Box gap={2}>
      <ProgressBar ratio={got / of} width={BAR_CELLS} />
      <Text>{Math.floor((got / of) * 100)}%</Text>
      <Text dimColor>
        {megabytes(got)} of {megabytes(of)} MB
      </Text>
    </Box>
  )
}

function MovingLines({ step, line, download }: { step: string; line: string; download: Download | null }): React.ReactNode {
  const [ref, time] = useAnimationFrame(120)
  return (
    <Box flexDirection="column">
      <Box ref={ref} gap={1}>
        <SpinnerGlyph frame={Math.floor(time / 120)} time={time} messageColor="systemSpinner" />
        <Text>{sentence(step)}</Text>
      </Box>
      {download === null ? null : <DownloadBar got={download.got} of={download.of} />}
      {line === '' ? null : (
        <Text dimColor wrap="truncate-end">
          {line}
        </Text>
      )}
    </Box>
  )
}

function useGuard(asked: boolean): Guard {
  const [guard, setGuard] = React.useState<Guard>('early')
  useInput(
    (_input, key) => {
      if (key.return) setGuard('sure')
    },
    { isActive: asked && guard === 'early' },
  )
  React.useEffect(() => {
    if (!asked || guard !== 'early') return
    let turn: NodeJS.Immediate | undefined
    const second = startTimeout(() => {
      turn = startImmediate(() => {
        turn = startImmediate(() => setGuard(now => (now === 'early' ? 'open' : now)))
      })
    }, FIRST_SECOND_MS)
    return () => {
      stopTimeout(second)
      stopImmediate(turn)
    }
  }, [asked, guard])
  return guard
}

export function PortOverDialog({ onDone }: { onDone: (moved: string | null) => void }): React.ReactNode {
  const tone = useFirstRunCardsCentred() ? 'cardBrown' : 'warning'
  const [stage, setStage] = React.useState<Stage>({ kind: 'looking' })
  const guard = useGuard(stage.kind === 'asking')

  React.useEffect(() => {
    newMercuryAtStart().then(
      version => (version === null ? onDone(null) : setStage({ kind: 'asking', version })),
      () => onDone(null),
    )
  }, [])

  const choose = (choice: Choice): void => {
    if (choice === 'no') answerNo()
    if (choice !== 'yes') {
      onDone(null)
      return
    }
    setStage({ kind: 'moving', step: 'reading the release list', line: '', download: null })
    portOver({
      step: words => setStage(now => (now.kind === 'moving' ? { kind: 'moving', step: words, line: '', download: null } : now)),
      output: line => setStage(now => (now.kind === 'moving' ? { ...now, line } : now)),
      progress: (got, of) => setStage(now => (now.kind === 'moving' ? { ...now, download: { got, of } } : now)),
    }).then(
      outcome => (outcome.state === 'ported' ? onDone(movedWords(outcome)) : setStage({ kind: 'stopped', words: stoppedWords(outcome) })),
      error => setStage({ kind: 'stopped', words: [`The move stopped: ${errorMessage(error)}`, 'The next start asks again.'] }),
    )
  }

  if (stage.kind === 'looking') return null

  if (stage.kind === 'moving') {
    return (
      <PermissionDialog title="Moving to the new Mercury" color={tone} titleColor={tone}>
        <Box paddingTop={1}>
          <MovingLines step={stage.step} line={stage.line} download={stage.download} />
        </Box>
      </PermissionDialog>
    )
  }

  if (stage.kind === 'stopped') {
    return (
      <PermissionDialog title="The move stopped" color={tone} titleColor={tone}>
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
          Mercury {MACRO.VERSION} is the last version of this line. The new Mercury ({stage.version}) takes over your settings and sign-ins when it starts.
        </Text>
        <Select<Choice>
          options={[
            { label: 'Yes', value: 'yes', description: `Download Mercury ${stage.version} and install it. This window then closes.` },
            { label: 'Later', value: 'later', description: guard === 'sure' ? 'Ask again at the next start.\nAre you sure?' : 'Ask again at the next start.', dimDescription: guard !== 'sure' },
            { label: 'No (the next mercury update moves you over)', value: 'no', description: `Stay on Mercury ${MACRO.VERSION}. This question does not come again.` },
          ]}
          defaultFocusValue="later"
          keysHeld={guard === 'early'}
          onChange={choose}
          onCancel={() => choose('later')}
          scrollMovesFocus={false}
        />
      </Box>
    </PermissionDialog>
  )
}
