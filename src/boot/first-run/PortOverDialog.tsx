import React from 'react'
import { Box, Text } from '../../screen/themedRenderer.js'
import { Select } from '../../screen/select/index.js'
import { ProgressBar } from '../../screen/theme/ProgressBar.js'
import { useAnimationFrame } from '../../screen/renderer/bindings/use-animation-frame.js'
import useInput from '../../screen/renderer/bindings/use-input.js'
import { useExitChord } from '../../screen/keys/useExitChord.js'
import { useTerminalSize } from '../../screen/fullscreen-layout/useTerminalSize.js'
import { PermissionDialog } from '../../permissions/cards/PermissionDialog.js'
import { useFirstRunCardsCentred } from './MercurySetupFrame.js'
import { startImmediate, startInterval, startTimeout, stopImmediate, stopInterval, stopTimeout } from '../../platform/async/timers.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { answerNo, anotherWindowWorks, movedWords, portOver, schedulesThatStay, staysWords, takenOver, versionOnTheList, type MoveStop, type NewMercuryAsked, type PortOverOutcome } from '../../platform/update-channel/portOver.js'

type Choice = 'yes' | 'later' | 'no'

type Download = { got: number; of: number | null }

type Stage =
  | { kind: 'asking' }
  | { kind: 'moving'; step: string; stop: MoveStop; line: string; download: Download | null }
  | { kind: 'stopped'; title: string; words: string[] }

const BAR_CELLS = 30
const BYTES_IN_MB = 1_000_000
const FIRST_SECOND_MS = 1000
const ROWS_SIDE_BY_SIDE_FROM = 66
const LOOKS_AGAIN_EVERY_MS = 2000
const STOPPED = 'The move stopped'
const MOVING_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const MOVING_FRAME_MS = 80

type Guard = 'early' | 'sure' | 'open'

function sentence(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function stopped(outcome: Exclude<PortOverOutcome, { state: 'ported' }>): Stage {
  if (outcome.state === 'this-line') return { kind: 'stopped', title: 'Update first', words: [`Mercury ${outcome.version} is out: type \`mercury update\`.`] }
  if (outcome.state === 'refused') return { kind: 'stopped', title: STOPPED, words: [`At ${outcome.stage}: ${outcome.reason}`, `${sentence(outcome.holds)}. The next start asks again.`] }
  return { kind: 'stopped', title: STOPPED, words: [sentence(outcome.note), `Mercury ${MACRO.VERSION} stays as it was. The next start asks again.`] }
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

function MovingLines({ step, answer, line, download }: { step: string; answer: string | null; line: string; download: Download | null }): React.ReactNode {
  const [ref, time] = useAnimationFrame(MOVING_FRAME_MS)
  return (
    <Box flexDirection="column">
      <Box ref={ref} gap={1}>
        <Box flexWrap="wrap" height={1} width={2}>
          <Text color="systemSpinner">{MOVING_FRAMES[Math.floor(time / MOVING_FRAME_MS) % MOVING_FRAMES.length]!}</Text>
        </Box>
        <Text>{sentence(step)}</Text>
      </Box>
      {download === null ? null : <DownloadBar got={download.got} of={download.of} />}
      {line === '' ? null : (
        <Text dimColor wrap="truncate-end">
          {line}
        </Text>
      )}
      {answer === null ? null : <Text dimColor>{answer}</Text>}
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

function goesOn(): void {}

export function PortOverDialog({ asked, onDone }: { asked: NewMercuryAsked; onDone: (moved: string | null) => void }): React.ReactNode {
  const tone = useFirstRunCardsCentred() ? 'cardBrown' : 'warning'
  const { columns } = useTerminalSize()
  const [stage, setStage] = React.useState<Stage>({ kind: 'asking' })
  const [stays, setStays] = React.useState<string | null>(null)
  const [working, setWorking] = React.useState(false)
  const [version, setVersion] = React.useState(asked.version)
  const asking = stage.kind === 'asking'
  const guard = useGuard(asking)
  const stops = stage.kind === 'moving' && stage.stop === 'open'
  const chord = useExitChord({ onExit: stops ? undefined : goesOn, isActive: stage.kind === 'moving' })

  React.useEffect(() => {
    void schedulesThatStay().then(waiting => setStays(staysWords(waiting)))
  }, [])

  React.useEffect(() => {
    if (!asked.installed) void versionOnTheList().then(listed => setVersion(now => listed ?? now))
  }, [asked.installed])

  React.useEffect(() => {
    if (!asking) return
    const look = (): void => void anotherWindowWorks().then(setWorking)
    look()
    const again = startInterval(look, LOOKS_AGAIN_EVERY_MS)
    return () => stopInterval(again)
  }, [asking])

  const choose = (choice: Choice): void => {
    if (choice === 'no') answerNo()
    if (choice !== 'yes') {
      onDone(null)
      return
    }
    setStage({ kind: 'moving', step: asked.installed ? 'asking the new Mercury on this machine' : 'reading the release list', stop: 'open', line: '', download: null })
    portOver({
      step: (words, stop = 'open') => setStage(now => (now.kind === 'moving' ? { kind: 'moving', step: words, stop, line: '', download: null } : now)),
      output: line => setStage(now => (now.kind === 'moving' ? { ...now, line } : now)),
      progress: (got, of) => setStage(now => (now.kind === 'moving' ? { ...now, download: { got, of } } : now)),
    }).then(
      outcome => (outcome.state === 'ported' ? onDone(movedWords(outcome)) : setStage(stopped(outcome))),
      error => setStage({ kind: 'stopped', title: STOPPED, words: [sentence(errorMessage(error)), 'The next start asks again.'] }),
    )
  }

  if (stage.kind === 'moving') {
    const key = chord.keyName === 'Ctrl-D' ? 'ctrl+d' : 'ctrl+c'
    const answer = !chord.pending ? null : stops ? `${key} again to stop` : 'finishing the install'
    return (
      <PermissionDialog title="Moving to the new Mercury" color={tone} titleColor={tone}>
        <Box paddingTop={1}>
          <MovingLines step={stage.step} answer={answer} line={stage.line} download={stage.download} />
        </Box>
      </PermissionDialog>
    )
  }

  if (stage.kind === 'stopped') {
    return (
      <PermissionDialog title={stage.title} color={tone} titleColor={tone}>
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

  const yes = asked.installed ? `Start this profile in Mercury ${version} from now on.` : `Download Mercury ${version} and install it. This window then closes.`
  return (
    <PermissionDialog title="Move to the new Mercury?" color={tone} titleColor={tone}>
      <Box flexDirection="column" gap={1} paddingTop={1}>
        <Text>
          Mercury {MACRO.VERSION} is the last version of this line. The new Mercury ({version}) takes over {takenOver(asked.chats)}.
        </Text>
        {stays === null && !working ? null : (
          <Box flexDirection="column">
            {stays === null ? null : <Text color="warning">{stays}</Text>}
            {working ? <Text color="warning">Another Mercury window is working: close it first.</Text> : null}
          </Box>
        )}
        <Select<Choice>
          options={[
            { label: 'Yes', value: 'yes', description: yes },
            { label: 'Later', value: 'later', description: guard === 'sure' ? 'Ask again at the next start.\nAre you sure?' : 'Ask again at the next start.', dimDescription: guard !== 'sure' },
            { label: 'No (the next mercury update moves you over)', value: 'no', description: `Stay on Mercury ${MACRO.VERSION}. This question does not come again.` },
          ]}
          defaultFocusValue="later"
          keysHeld={guard === 'early'}
          layout={columns < ROWS_SIDE_BY_SIDE_FROM ? 'compact-vertical' : 'compact'}
          onChange={choose}
          onCancel={() => choose('later')}
          scrollMovesFocus={false}
        />
      </Box>
    </PermissionDialog>
  )
}
