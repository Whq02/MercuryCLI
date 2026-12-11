import type { ReactNode } from 'react'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import type { FrameEvent } from './frame.js'
import ScreenInstance, { type Options as ScreenInstanceOptions } from './screenInstance.js'
import instances from './instances.js'
import { terminalIsOurs } from './launcherAltHold.js'

export type RenderOptions = {
  stdout?: NodeJS.WriteStream
  stdin?: NodeJS.ReadStream
  stderr?: NodeJS.WriteStream
  exitOnCtrlC?: boolean
  patchConsole?: boolean
  onFrame?: (event: FrameEvent) => void
}

export type Instance = {
  rerender: (node: ReactNode) => void
  unmount: (error?: Error | number | null) => void
  waitUntilExit: () => Promise<void>
  cleanup: () => void
  lastFrame: () => string
}

export type Root = {
  render: (node: ReactNode) => void
  renderCard: (node: ReactNode) => void
  unmount: (error?: Error | number | null) => void
  waitUntilExit: () => Promise<void>
}

const isStream = (value: unknown): value is NodeJS.WriteStream => typeof value === 'object' && value !== null && 'write' in value

const processKnobs = (stdout: NodeJS.WriteStream): ScreenInstanceOptions => ({ stdout, stdin: process.stdin, stderr: process.stderr, exitOnCtrlC: true, patchConsole: true })

function knobsFor(options: NodeJS.WriteStream | RenderOptions = {}): ScreenInstanceOptions {
  if (isStream(options)) return processKnobs(options)
  const given = Object.fromEntries(Object.entries(options).filter(([, value]) => value != null)) as Partial<ScreenInstanceOptions>
  return { ...processKnobs(process.stdout), ...given }
}

type Seat = 'reuse' | 'fresh'

function mount(options: NodeJS.WriteStream | RenderOptions | undefined, seat: Seat): { engine: ScreenInstance; stdout: NodeJS.WriteStream } {
  const knobs = knobsFor(options)
  const engine = (seat === 'reuse' ? instances.get(knobs.stdout) : undefined) ?? new ScreenInstance(knobs)
  instances.set(knobs.stdout, engine)
  return { engine, stdout: knobs.stdout }
}

const rootDoors = (engine: ScreenInstance): Root => ({ render: engine.render.bind(engine), renderCard: engine.renderCard.bind(engine), unmount: engine.unmount, waitUntilExit: engine.waitUntilExit.bind(engine) })

function renderSync(node: ReactNode, options?: NodeJS.WriteStream | RenderOptions): Instance {
  const { engine, stdout } = mount(options, 'reuse')
  engine.render(node)
  const { render, unmount, waitUntilExit } = rootDoors(engine)
  const forgetOwnSeat = (): void => {
    if (instances.get(stdout) === engine) instances.delete(stdout)
  }
  return { rerender: render, unmount, waitUntilExit, cleanup: forgetOwnSeat, lastFrame: engine.lastFrameText.bind(engine) }
}

const sinceProcessStartMs = (): number => Math.round(process.uptime() * 1000)

export default async function render(
  node: ReactNode,
  options?: NodeJS.WriteStream | RenderOptions,
): Promise<Instance> {
  await terminalIsOurs()
  const instance = renderSync(node, options)
  logForDebugging(`ink render mounted ${sinceProcessStartMs()}ms after process start`)
  return instance
}

export async function createRoot(options?: RenderOptions): Promise<Root> {
  await terminalIsOurs()
  return rootDoors(mount(options, 'fresh').engine)
}
