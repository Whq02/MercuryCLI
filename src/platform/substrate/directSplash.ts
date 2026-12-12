
import { registerSyncExit } from '../processes/syncExit.js'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { constants as osConstants } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { runningBundlePayloadDir } from '../update-channel/vendoredRuntime.js'
import { flagEnv, flagPair, setFlagEnv, stampFlagOnEnv } from './flagRegistry.js'
import { passedOver } from '../errors/passedOver.js'
import { hostEnv } from '../environment/hostEnv.js'
import { killSignalForChild } from '../host-os/processes.js'
import { adoptLauncherFrame, releaseLauncherFrame, SCREEN_RESTORE } from './launcherFrame.js'
import { splashPlaysBeside } from './splashBeside.js'
import type { SplashTruecolorAnswer } from './splashHandover.js'

const SPLASH_EXIT = {
  HANDOFF_HELD: 0,
  HANDOFF_RESTORED: 20,
  CANCEL: 130,
} as const

const SPLASH_ABNORMAL_HEAL = SCREEN_RESTORE

const SPLASH_DRIVER = 'splash.mjs'
const SPLASH_CORE = 'splash-core.mjs'

type DirectSplashSkip =
  | 'argv'
  | 'not-a-tty'
  | 'launcher-handed-over'
  | 'splash-off'
  | 'splash-static'
  | 'no-banner'
  | 'asset-absent'

interface DirectSplashFacts {
  args: readonly string[]
  delegated: boolean
  stdinTTY: boolean
  stdoutTTY: boolean
  env: Readonly<Record<string, string | undefined>>
}

type DirectSplashDecision = { run: true } | { run: false; reason: DirectSplashSkip }

export function decideDirectSplash(f: DirectSplashFacts): DirectSplashDecision {
  if (f.args.length > 0 && !f.delegated) return { run: false, reason: 'argv' }
  if (!f.stdinTTY || !f.stdoutTTY) return { run: false, reason: 'not-a-tty' }
  if (flagEnv('MERCURY_SPLASH_HANDOFF', f.env) !== undefined || flagEnv('MERCURY_ALT_HELD', f.env) !== undefined) {
    return { run: false, reason: 'launcher-handed-over' }
  }
  if (flagEnv('MERCURY_SPLASH', f.env) === 'off') return { run: false, reason: 'splash-off' }
  if (flagEnv('MERCURY_SPLASH', f.env) === 'static') return { run: false, reason: 'splash-static' }
  if (flagEnv('MERCURY_NO_BANNER', f.env) === '1') return { run: false, reason: 'no-banner' }
  return { run: true }
}

type SplashAssetRung = 'payload' | 'source'

export interface SplashAssetHit {
  driver: string
  rung: SplashAssetRung
}

export function resolveSplashAsset(f: {
  bundleDir: string | null
  exists?: (path: string) => boolean
}): SplashAssetHit | null {
  const exists = f.exists ?? existsSync
  const rungs: Array<{ rung: SplashAssetRung; driver: string; core: string } | null> = [
    f.bundleDir
      ? { rung: 'payload', driver: join(f.bundleDir, SPLASH_DRIVER), core: join(f.bundleDir, SPLASH_CORE) }
      : null,
    f.bundleDir
      ? {
          rung: 'source',
          driver: join(f.bundleDir, '..', 'assets', 'splash', 'mercury-splash.mjs'),
          core: join(f.bundleDir, '..', 'assets', 'splash', SPLASH_CORE),
        }
      : null,
  ]
  for (const candidate of rungs) {
    if (candidate === null) continue
    if (exists(candidate.driver) && exists(candidate.core)) {
      return { driver: candidate.driver, rung: candidate.rung }
    }
  }
  return null
}

type SplashHandoverVerdict = 'boot' | 'cancel'

export function applySplashExit(
  code: number | null,
  env: Record<string, string | undefined>,
  write: (bytes: string) => void,
): SplashHandoverVerdict {
  if (code === SPLASH_EXIT.CANCEL) return 'cancel'
  if (code === SPLASH_EXIT.HANDOFF_HELD || code === SPLASH_EXIT.HANDOFF_RESTORED) {
    stampFlagOnEnv(env, 'MERCURY_SPLASH_HANDOFF', '1')
  } else {
    write(SPLASH_ABNORMAL_HEAL)
  }
  if (code === SPLASH_EXIT.HANDOFF_HELD && flagEnv('MERCURY_FULLSCREEN', env) !== '0') {
    stampFlagOnEnv(env, 'MERCURY_ALT_HELD', '1')
  }
  return 'boot'
}

function shellExitCodeOf(r: { status: number | null; signal: NodeJS.Signals | null; error?: Error }): number {
  if (r.error) return 127
  if (r.status !== null) return r.status
  if (r.signal !== null) {
    const n = (osConstants.signals as Record<string, number | undefined>)[r.signal]
    if (typeof n === 'number') return 128 + n
  }
  return 127
}

type SplashSettled = { verdict: 'boot'; typed: string } | { verdict: 'cancel'; code: number }

type SplashBeside = { settled: Promise<SplashSettled>; ready: () => void; playsAlone: Promise<boolean> }

export type SplashLeft = { typed: string; truecolor: SplashTruecolorAnswer | undefined }

export type DirectSplashStart = { verdict: 'skipped'; reason: DirectSplashSkip } | ({ verdict: 'started'; asset: SplashAssetHit } & SplashBeside)

function writeToTerminal(bytes: string): void {
  try {
    process.stdout.write(bytes)
  } catch (error) {
    passedOver(error)
  }
}

function skipped(reason: DirectSplashSkip): DirectSplashStart {
  releaseLauncherFrame()
  return { verdict: 'skipped', reason }
}

export function startDirectSplash(opts: { delegated: boolean }): DirectSplashStart {
  const decision = decideDirectSplash({
    args: process.argv.slice(2),
    delegated: opts.delegated,
    stdinTTY: Boolean(process.stdin.isTTY),
    stdoutTTY: Boolean(process.stdout.isTTY),
    env: hostEnv(),
  })
  if (!decision.run) return skipped(decision.reason)
  const asset = resolveSplashAsset({ bundleDir: runningBundlePayloadDir() })
  if (asset === null) return skipped('asset-absent')
  if (!flagEnv('MERCURY_LAUNCH_ID')) {
    setFlagEnv('MERCURY_LAUNCH_ID', `direct-${process.pid}-${Date.now()}`)
  }
  return { verdict: 'started', asset, ...runSplashBeside(asset.driver, opts.delegated) }
}

const PASSED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

const READINESS_FD = 3
const TELL_FD = 4

export function runSplashBeside(driver: string, delegated: boolean): SplashBeside {
  const frame = adoptLauncherFrame()
  try {
    process.stdin.setRawMode?.(true)
  } catch (error) {
    passedOver(error)
  }
  const child = spawn(process.execPath, [driver], {
    stdio: ['inherit', 'inherit', 'inherit', 'pipe', 'pipe'],
    env: {
      ...hostEnv(),
      ...(delegated ? flagPair('MERCURY_SPLASH_DELEGATED', '1') : {}),
      ...(frame === null ? {} : flagPair('MERCURY_LAUNCH_FRAME', frame)),
      ...flagPair('MERCURY_SPLASH_TELL_FD', String(TELL_FD)),
    },
    windowsHide: false,
  })
  let received: NodeJS.Signals | null = null
  let stopped = false
  let left = false
  const pass = (signal: NodeJS.Signals): void => {
    received ??= signal
    const forwarded = killSignalForChild(signal)
    if (forwarded !== undefined) child.kill(forwarded)
  }
  const stop = (): void => {
    if (stopped || left) return
    stopped = true
    child.kill('SIGKILL')
    writeToTerminal(SPLASH_ABNORMAL_HEAL)
  }
  for (const signal of PASSED_SIGNALS) process.on(signal, pass)
  const unregisterExit = registerSyncExit(stop)
  splashPlaysBeside(stop)
  const readiness = child.stdio[READINESS_FD] as Writable | null | undefined
  readiness?.on('error', passedOver)
  const ready = (): void => {
    if (readiness !== null && readiness !== undefined && !readiness.destroyed) readiness.write('\n')
  }
  const told: Buffer[] = []
  const telling = child.stdio[TELL_FD] as Readable | null | undefined
  telling?.on('error', passedOver)
  const playsAlone = new Promise<boolean>(resolve => {
    telling?.on('data', (bytes: Buffer) => {
      told.push(bytes)
      resolve(true)
    })
    child.once('error', () => resolve(false))
    child.once('close', () => resolve(false))
  })
  const settled = new Promise<SplashSettled>(resolve => {
    const settle = (r: { status: number | null; signal: NodeJS.Signals | null; error?: Error }): void => {
      if (left) return
      left = true
      for (const signal of PASSED_SIGNALS) process.removeListener(signal, pass)
      unregisterExit()
      splashPlaysBeside(null)
      const code = shellExitCodeOf(r)
      if (received !== null && (received !== 'SIGINT' || r.status !== SPLASH_EXIT.CANCEL)) {
        if (received !== 'SIGHUP' && !stopped && r.status !== SPLASH_EXIT.CANCEL && r.status !== SPLASH_EXIT.HANDOFF_RESTORED) writeToTerminal(SPLASH_ABNORMAL_HEAL)
        resolve({ verdict: 'cancel', code: shellExitCodeOf({ status: null, signal: received }) })
        return
      }
      if (stopped) {
        resolve({ verdict: 'boot', typed: '' })
        return
      }
      const verdict = applySplashExit(code, hostEnv(), writeToTerminal)
      resolve(verdict === 'cancel' ? { verdict, code: 0 } : { verdict, typed: Buffer.concat(told).subarray(1).toString('utf8') })
    }
    child.once('error', error => settle({ status: null, signal: null, error }))
    child.once('close', (status, signal) => settle({ status, signal }))
  })
  return { settled, ready, playsAlone }
}
