#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { gitSubcommandArgv } from '../lib/git.ts'
import { mountOffscreen, pinScratchHome, releaseScratchHome, settle, waitFor } from '../lib/settingsPopupHarness.js'

const home = pinScratchHome('activity-panel-git-fresh')
delete process.env.MERCURY_HOME
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC = '1'
process.env.MERCURY_BOOT_PREFLIGHT = '0'

const REAL_GIT = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
const REPO = join(home, 'repo')
const NON_REPO = join(home, 'not-a-repo')
const SHIM_DIR = join(home, 'git-shim')
const SHIM_LOG = join(home, 'git-shim.log')
mkdirSync(REPO, { recursive: true })
mkdirSync(NON_REPO, { recursive: true })
mkdirSync(SHIM_DIR, { recursive: true })
writeFileSync(SHIM_LOG, '')
writeFileSync(
  join(SHIM_DIR, 'git'),
  ['#!/bin/sh', `printf '%s\\n' "$*" >> "${SHIM_LOG}"`, `exec "${REAL_GIT}" "$@"`, ''].join('\n'),
)
chmodSync(join(SHIM_DIR, 'git'), 0o755)

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(REAL_GIT, ['-c', 'user.email=prover@example.invalid', '-c', 'user.name=prover', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

git(REPO, 'init', '-q', '-b', 'master')
writeFileSync(join(REPO, 'app.txt'), 'alpha\nbeta\n')
git(REPO, 'add', 'app.txt')
git(REPO, 'commit', '-qm', 'seed')

process.env.PATH = `${SHIM_DIR}${delimiter}${process.env.PATH ?? ''}`
process.chdir(REPO)

function shimRows(): string[] {
  return readFileSync(SHIM_LOG, 'utf8').split('\n').filter(Boolean)
}
function countShape(rows: string[], head: string): number {
  return rows.filter(row => gitSubcommandArgv(row.split(' ')).join(' ').startsWith(head)).length
}

const React = await import('react')
const { enableConfigs } = await import('../../src/platform/settings/config.js')
enableConfigs()
const bootstrap = await import('../../src/boot/process-state/processState.js')
bootstrap.setOriginalCwd(REPO)
bootstrap.setCwdState(REPO)
bootstrap.setProjectRoot(REPO)

const { App } = await import('../../src/boot/App.js')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.js')
const { CompactSessionOverview } = await import('../../src/screen/tasks/background-tasks/overview.js')
const { getVitals, pokeVitals, subscribeVitals } = await import('../../src/screen/app-state/vitalsBus.js')
const { regroundGitWatch } = await import('../../src/platform/git/gitFilesystem.js')
const { NoSessionConnector } = await import('../../src/engine/connector/noSessionConnector.js')
const { setFocusedSessionConnector, releaseFocusedSessionConnector } = await import('../../src/engine/connector/focusedConnector.js')

class CounterConnector extends NoSessionConnector {
  private added = 0
  private removed = 0
  private readonly modelListeners = new Set<() => void>()

  override workspace() {
    return { ...super.workspace(), cwd: process.cwd(), projectRoot: process.cwd() }
  }

  override usage() {
    return { ...super.usage(), totalLinesAdded: this.added, totalLinesRemoved: this.removed }
  }

  override subscribeModel(listener?: () => void): () => void {
    if (listener === undefined) return () => {}
    this.modelListeners.add(listener)
    return () => {
      this.modelListeners.delete(listener)
    }
  }
  setFileCounters(added: number, removed: number): void {
    this.added = added
    this.removed = removed
    for (const listener of this.modelListeners) listener()
  }
}

let failures = 0
let checks = 0
function check(label: string, good: boolean, detail = ''): void {
  checks++
  if (!good) failures++
  console.log(`[${good ? 'PASS' : 'FAIL'}] ${label}${!good && detail ? ` — ${detail}` : ''}`)
}

const connector = new CounterConnector()
setFocusedSessionConnector(connector)
const unsubWindow = subscribeVitals(() => {}, true)

const h = React.createElement
const state = getDefaultAppState()
const mountPanel = () =>
  mountOffscreen(h(App, { initialState: state, getFpsMetrics: () => undefined, children: h(CompactSessionOverview) }), 80, 24)
const repoLineOf = (lines: string[]): string | undefined => lines.find(line => /^repository\s/.test(line))

try {
  const warmed = await waitFor(() => getVitals().git?.isClean === true, 5000)
  check('window initial git probe caches clean', warmed, JSON.stringify(getVitals().git))

  const closedBefore = shimRows().length
  writeFileSync(join(REPO, 'app.txt'), 'alpha edited\nbeta\n')
  pokeVitals()
  await settle(350)
  const closedAfter = shimRows().length
  check('panel closed: editing a tracked file spawns zero extra git probes', closedAfter === closedBefore, `before=${closedBefore} after=${closedAfter}`)
  check('panel closed: vitals cache stays clean while unopened', getVitals().git?.isClean === true, JSON.stringify(getVitals().git))

  {
    const statusBefore = countShape(shimRows(), 'status --porcelain')
    const panel = await mountPanel()
    try {
      const changed = await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · changed · 0 unpushed'), 5000)
      check('panel opened after tracked-file edit reads changed', changed, repoLineOf(panel.lines()) ?? panel.lines().join(' | '))
      const statusAfter = countShape(shimRows(), 'status --porcelain')
      check('opening the panel ran one fresh git status probe', statusAfter === statusBefore + 1, `before=${statusBefore} after=${statusAfter}`)
    } finally {
      panel.unmount()
    }
  }

  git(REPO, 'add', 'app.txt')
  git(REPO, 'commit', '-qm', 'clean again')
  {
    const panel = await mountPanel()
    try {
      const clean = await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · clean · 0 unpushed'), 5000)
      check('panel opened after commit reads clean', clean, repoLineOf(panel.lines()) ?? panel.lines().join(' | '))
      const statusIdleStart = countShape(shimRows(), 'status --porcelain')
      writeFileSync(join(REPO, 'app.txt'), 'alpha edited\nbeta\ngamma\n')
      await settle(350)
      const statusIdleEnd = countShape(shimRows(), 'status --porcelain')
      check('panel open and idle: no polling runs before file counters move', statusIdleEnd === statusIdleStart, `before=${statusIdleStart} after=${statusIdleEnd}`)
      connector.setFileCounters(3, 1)
      const flipped = await waitFor(
        () =>
          panel.lines().some(line => line.includes('+3 / -1 lines')) &&
          (repoLineOf(panel.lines()) ?? '').includes('master · changed · 0 unpushed'),
        5000,
      )
      check('panel open: moving file counters re-reads git fresh and paints changed', flipped, panel.lines().join(' | '))
      const statusAfterMove = countShape(shimRows(), 'status --porcelain')
      check('moving file counters ran one fresh git status probe', statusAfterMove === statusIdleEnd + 1, `before=${statusIdleEnd} after=${statusAfterMove}`)
    } finally {
      panel.unmount()
    }
  }

  git(REPO, 'add', 'app.txt')
  git(REPO, 'commit', '-qm', 'before untracked')
  {
    const panel = await mountPanel()
    try {
      await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · clean · 0 unpushed'), 5000)
    } finally {
      panel.unmount()
    }
  }

  writeFileSync(join(REPO, 'untracked.txt'), 'new file\n')
  {
    const panel = await mountPanel()
    try {
      const changed = await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · changed · 0 unpushed'), 5000)
      check('untracked new file only: panel opened reads changed', changed, repoLineOf(panel.lines()) ?? panel.lines().join(' | '))
    } finally {
      panel.unmount()
    }
  }

  git(REPO, 'add', 'untracked.txt')
  {
    const panel = await mountPanel()
    try {
      const changed = await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · changed · 0 unpushed'), 5000)
      check('staged change inside floor window: panel opened reads changed', changed, repoLineOf(panel.lines()) ?? panel.lines().join(' | '))
    } finally {
      panel.unmount()
    }
  }

  git(REPO, 'commit', '-qm', 'committed untracked')
  {
    const panel = await mountPanel()
    try {
      const clean = await waitFor(() => (repoLineOf(panel.lines()) ?? '').includes('master · clean · 0 unpushed'), 5000)
      check('committed tree inside floor window: panel opened reads clean', clean, repoLineOf(panel.lines()) ?? panel.lines().join(' | '))
    } finally {
      panel.unmount()
    }
  }

  process.chdir(NON_REPO)
  bootstrap.setOriginalCwd(NON_REPO)
  bootstrap.setCwdState(NON_REPO)
  bootstrap.setProjectRoot(NON_REPO)
  regroundGitWatch()
  {
    const panel = await mountPanel()
    try {
      const painted = await waitFor(() => panel.lines().some(line => line.includes('Session statistics')) && repoLineOf(panel.lines()) === undefined, 5000)
      await settle(250)
      check('folder that is no repository: panel paints no repository row', painted && repoLineOf(panel.lines()) === undefined, panel.lines().join(' | '))
    } finally {
      panel.unmount()
    }
  }
} finally {
  unsubWindow()
  releaseFocusedSessionConnector()
  await releaseScratchHome(home)
}

console.log(`\nactivity-panel-git-fresh: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
