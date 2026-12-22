import { readCurrentVersionState, reconcileManagedShims, resolveLayoutRoots, type LayoutRoots } from 'src/platform/update-channel/installLayout.js'
import { reconcileManagedCommands } from 'src/platform/profiles/profiles.js'
import { commandOnPath, commandOnPathWarning, npmWrapperOnPath } from 'src/platform/update-channel/installPath.js'
import {
  askYesNo,
  installerConsentQuestion,
  installerRoadWords,
  readVersionAfterUpgrade,
  runInstallerUpgrade,
} from 'src/platform/update-channel/installerUpgrade.js'
import {
  foreignInstallerOf,
  NIX_UPDATE_WORDS,
  NPM_WRAPPER_ROAD_WORDS,
  resolveInstallProvenance,
  type ForeignInstaller,
  type InstallProvenanceV1,
} from 'src/platform/update-channel/installProvenance.js'
import {
  channelStatus,
  checkForUpdate,
  performRollback,
  performUpdate,
  statusRuntimeLine,
  statusStableCommandLine,
  type Progress,
} from 'src/platform/update-channel/updateService.js'
import { channelListWords, describeChannelRoad } from 'src/platform/update-channel/channelTransport.js'
import { checkNewLine, heldWords, portOver, portOverRoad, portsOver, schedulesThatStay, staysOnThisLine, staysWords, takenOver, wayBack } from 'src/platform/update-channel/portOver.js'
import { holdInterrupt } from 'src/platform/processes/gracefulShutdown.js'
import { updateReinstallCommand } from 'src/platform/update-channel/updateRemedy.js'
import { formatBootResidueWarning, readBootAttemptResidue } from 'src/platform/substrate/bootBeacon.js'
import { machineJsonText } from 'src/platform/text/machineJson.js'
import { cliError, cliJsonError, cliOk } from './exit.js'
import { passedOver } from '../../platform/errors/passedOver.js'

interface UpdateCliOptions {
  check?: boolean
  status?: boolean
  rollback?: boolean
  allowUnsigned?: boolean
  yes?: boolean
  json?: boolean
}

const progressToStderr: Progress = (state, detail) => {
  console.error(detail ? `${state}: ${detail}` : state)
}

const emitJson = (value: unknown): never => cliOk(machineJsonText(value, 1))
const failJson = (value: unknown): never => cliJsonError(machineJsonText(value, 1))

function refusalExits(reinstallCommand: string): {
  cliError: (message: string) => never
  failJson: (value: object) => never
} {
  return {
    cliError: message => cliError(`${message}\n${reinstallCommand}`),
    failJson: value => failJson({ ...value, reinstallCommand }),
  }
}

async function moveDaemonAfterUpdate(): Promise<{ state: string; line: string } | null> {
  try {
    const { moveDaemonToDeployedBuild } = await import('../../daemon/control/handshake.js')
    return await moveDaemonToDeployedBuild({ by: 'mercury update' })
  } catch (error) {
    return { state: 'unknown', line: `background daemon: not moved — ${error instanceof Error ? error.message : String(error)}` }
  }
}

const OPEN_WINDOWS_LINE = 'any Mercury window still open keeps working on the version it started with until it is closed and opened again'

async function moveDaemonAfterInstallerUpgrade(to: string): Promise<{ state: string; line: string } | null> {
  try {
    const { deployedRuntime } = await import('../../daemon/control/handover.js')
    if (deployedRuntime() !== null) return await moveDaemonAfterUpdate()
    const { absentDaemonMoveLine, handshakeDaemon, liveNoun, finishVerb } = await import('../../daemon/control/handshake.js')
    const first = await handshakeDaemon()
    if (first.state === 'absent') return { state: 'absent', line: absentDaemonMoveLine(`v${to}`) }
    const d = first.daemon
    if (first.state === 'starting' || d === null) {
      return { state: 'unknown', line: `background daemon: still starting — \`mercury daemon restart\` moves it to v${to} once it answers` }
    }
    const old = `v${d.version}${d.pid !== null ? ` (pid ${d.pid})` : ''}`
    if (d.version === to) return { state: 'current', line: `background daemon: already on v${to} (${old})` }
    const stopLine = (why: string): { state: string; line: string } => ({
      state: 'stop',
      line: `background daemon: ${old} could not be moved — ${why}; \`mercury daemon stop\` ends it and the next session starts one on v${to}`,
    })
    const { hostedCallerOf, restartEndsHostedCaller } = await import('../../daemon/control/hostedCaller.js')
    const { helperPidsOfHome } = await import('../../daemon/control/status.js')
    if ((await hostedCallerOf(await helperPidsOfHome())).hosted && restartEndsHostedCaller(first)) {
      return stopLine('this command runs inside a session it hosts, so its restart would end your own turn — run `mercury update` or `mercury daemon restart` from a plain shell')
    }
    if (first.heal === 'operator') return stopLine('it predates the version handshake and cannot restart itself')
    const { daemonControlRpc } = await import('../../daemon/control/controlSocket.js')
    const { MERCURY_DAEMON_PROTO } = await import('../../daemon/control/protocol.js')
    const reply = await daemonControlRpc({ op: 'restart-when-idle', proto: MERCURY_DAEMON_PROTO, by: 'mercury update' }, { timeoutMs: 3000 })
    if (!reply.ok || reply.op !== 'restart-when-idle') return stopLine(`it refused the restart (${reply.ok ? 'unexpected reply' : reply.error})`)
    if (reply.state === 'refused') return stopLine(reply.detail ?? 'the restart was refused')
    if (reply.state === 'armed') {
      return {
        state: 'when-idle',
        line: reply.detail !== undefined
          ? `background daemon: ${old} moves to v${to} when idle — ${reply.detail}`
          : `background daemon: ${old} moves to v${to} when its ${liveNoun({ live: reply.live, liveSessions: Math.min(first.liveSessions, reply.live) })} ${finishVerb(reply.live)}`,
      }
    }
    return { state: 'moving', line: `background daemon: ${old} is restarting on the updated install — the next session runs on v${to}` }
  } catch (error) {
    return { state: 'unknown', line: `background daemon: not moved — ${error instanceof Error ? error.message : String(error)}` }
  }
}

function provenanceStatusWords(p: InstallProvenanceV1, npmWrapper: string | null): string {
  const installer = foreignInstallerOf(p)
  if (installer) return `installed by ${installer.name} at ${p.activeRoot} — ${installerRoadWords(installer)}`
  switch (p.kind) {
    case 'managed':
      return `installed by \`mercury install\` or the install script at ${p.activeRoot} — \`mercury update\` manages it${npmWrapper === null ? '' : ` (${NPM_WRAPPER_ROAD_WORDS})`}`
    case 'extracted-release':
      return `a release archive run in place at ${p.activeRoot} — \`mercury update\` manages the install under the versions directory`
    case 'development':
      return `a source checkout at ${p.activeRoot} — rebuild it with \`git pull && bun run build.ts\``
    default:
      return `an unrecognized install shape at ${p.activeRoot || '(no entry path)'} — adopt the managed layout with \`mercury install\` for update support`
  }
}

async function installerRoad(
  installer: ForeignInstaller & { updateCommand: string },
  options: UpdateCliOptions,
  roots: LayoutRoots,
  provenance: Record<string, unknown>,
  reinstallCommand: string,
  installed: InstallProvenanceV1,
): Promise<never> {
  const { cliError, failJson } = refusalExits(reinstallCommand)
  const command = installer.updateCommand
  if (!options.yes) {
    if (options.json) {
      return failJson({
        mode: 'update',
        state: 'refused',
        stage: 'consent',
        reason: `this Mercury was installed by ${installer.name}; \`mercury update\` runs \`${command}\` after asking`,
        remedy: 'run `mercury update --yes` to run it without the question',
        provenance,
      })
    }
    const agreed = await askYesNo(installerConsentQuestion(installer))
    if (!agreed) {
      return cliError(`update not run — answer y to run \`${command}\`, or run \`mercury update --yes\`\nthe active installation was not changed`)
    }
  }
  if (!options.json) process.stderr.write(`running: ${command}\n`)
  const from = MACRO.VERSION
  const ran = await runInstallerUpgrade(installer, { stdoutTo: options.json ? 'stderr' : 'inherit' })
  if (ran.state === 'not-found') {
    if (options.json) return failJson({ mode: 'update', state: 'installer-missing', installer: installer.name, command, executable: ran.executable, provenance })
    return cliError(`update not run: \`${ran.executable}\` is not on PATH, so \`${command}\` cannot run here\nthe active installation was not changed`)
  }
  if (ran.state === 'failed') {
    if (options.json) return failJson({ mode: 'update', state: 'installer-failed', installer: installer.name, command, note: ran.note, provenance })
    return cliError(`update not completed: \`${command}\` could not run (${ran.note})`)
  }
  if (ran.exitCode !== 0) {
    if (options.json) return failJson({ mode: 'update', state: 'installer-failed', installer: installer.name, command, exitCode: ran.exitCode, provenance })
    return cliError(`update not completed: \`${command}\` exited ${ran.exitCode}\n  its own words are above; the installation is whatever ${installer.name} left`)
  }
  const after = readVersionAfterUpgrade(roots, installed)
  const daemon = after.state === 'read' ? await moveDaemonAfterInstallerUpgrade(after.version) : null
  const openWindows = after.state === 'read' && after.version !== from ? OPEN_WINDOWS_LINE : null
  if (options.json) {
    const record = {
      mode: 'update',
      state: 'installer-ran',
      installer: installer.name,
      command,
      exitCode: 0,
      from,
      to: after.state === 'read' ? after.version : null,
      commandOnPath: after.state === 'no-command' ? null : after.command,
      ...(after.state === 'read' && after.record !== undefined ? { versionFrom: after.record } : {}),
      ...(after.state === 'unreadable' || after.state === 'not-mercurys' ? { note: after.note } : {}),
      ...(daemon === null ? {} : { daemon }),
      ...(openWindows === null ? {} : { openWindows }),
      provenance,
    }
    return after.state === 'read' ? emitJson(record) : failJson(record)
  }
  switch (after.state) {
    case 'read': {
      const word = after.record === undefined
        ? `the \`mercury\` your shell runs is ${after.command}`
        : `the \`mercury\` your shell runs is ${after.command}, which is not Mercury's: it was not run, and the version is ${installer.name}'s record ${after.record}`
      return cliOk(
        after.version === from
          ? `Mercury is still ${from} after \`${command}\` — ${installer.name}'s package has not moved past it yet\n  ${word}${daemon === null ? '' : `\n${daemon.line}`}`
          : `updated: ${from} → ${after.version} (${installer.name}: \`${command}\`)\n  ${word}${daemon === null ? '' : `\n${daemon.line}`}\n${openWindows}`,
      )
    }
    case 'no-command':
      return cliError(`\`${command}\` finished; no \`mercury\` is on your PATH to read the installed version from`)
    case 'unreadable':
      return cliError(`\`${command}\` finished; ${after.command} --version did not answer (${after.note})`)
    case 'not-mercurys':
      return cliError(`\`${command}\` finished; the \`mercury\` your shell runs is ${after.command}, which is not Mercury's, so it was not run, and the version ${installer.name} installed was not read (${after.note})`)
  }
}

const shellCommandWords = (lines: [fact: string, fix: string] | null): string => (lines ? `\n  ${lines[0]}\n  ${lines[1]}` : '')

async function followNewLine(options: UpdateCliOptions): Promise<void> {
  if (options.check) {
    const check = await checkNewLine()
    if (check.state === 'this-line') return
    const held = check.state === 'update-available' ? await staysOnThisLine() : null
    if (held !== null) return options.json ? emitJson({ mode: 'check', installed: MACRO.VERSION, state: 'stays', note: held }) : cliOk(held)
    if (options.json) return check.state === 'access-unavailable' ? failJson({ mode: 'check', ...check }) : emitJson({ mode: 'check', installed: MACRO.VERSION, ...check })
    switch (check.state) {
      case 'update-available':
        return cliOk(
          [
            `update available: ${check.tag} (installed: ${MACRO.VERSION})`,
            `  channel: ${channelListWords(check.channelRepo)} (${describeChannelRoad(check.road)})`,
            portOverRoad() === 'nix' ? `Nix owns this install: ${NIX_UPDATE_WORDS}, to the new Mercury` : 'run `mercury update` to move over to it',
          ].join('\n'),
        )
      case 'current':
        return cliOk(`the new Mercury is not on ${channelListWords(check.channelRepo)} yet (${describeChannelRoad(check.road)}); installed: ${MACRO.VERSION}`)
      case 'access-unavailable':
        return cliError(`update check unavailable: ${check.access.note}\n  ${check.access.remedy}`)
    }
  }
  const { hostedCallerOf } = await import('../../daemon/control/hostedCaller.js')
  const { helperPidsOfHome } = await import('../../daemon/control/status.js')
  if ((await hostedCallerOf(await helperPidsOfHome())).hosted) {
    const reason = 'run `mercury update` from a plain shell, not inside a session'
    return options.json ? failJson({ mode: 'update', state: 'refused', stage: 'session', reason }) : cliError(reason)
  }
  const waiting = await schedulesThatStay()
  const stays = staysWords(waiting)
  let release: (() => void) | undefined
  const outcome = await portOver(
    {
      step: (words, stop) => {
        if (stop === 'changing') {
          if (stays !== null) console.error(stays)
          release ??= holdInterrupt(() => console.error('finishing the install'))
        }
        console.error(words)
      },
      output: () => {},
      failed: said => void process.stderr.write(said.map(line => `${line}\n`).join('')),
    },
    { allowUnsigned: options.allowUnsigned },
  ).finally(() => release?.())
  if (outcome.state === 'this-line') return
  if (options.json) return outcome.state === 'refused' ? failJson({ mode: 'update', ...outcome }) : emitJson({ mode: 'update', ...outcome, ...(outcome.state === 'ported' ? { schedulesLeft: waiting, wayBack: wayBack() } : {}) })
  switch (outcome.state) {
    case 'ported':
      return cliOk(
        [
          `moved over: ${outcome.from} → ${outcome.to}`,
          ...outcome.unfinished.map(words => `  ${words}`),
          `  the new Mercury takes over ${takenOver(outcome.chats)}: ${outcome.word === null ? 'open this profile with its own command' : `run \`${outcome.word}\``}`,
          ...(outcome.held.length === 0 ? [] : [`  ${heldWords(outcome.held)}`]),
        ].join('\n'),
      )
    case 'not-yet':
    case 'by-hand':
      return cliOk(outcome.note)
    case 'refused':
      return cliError(`the move stopped at ${outcome.stage}: ${outcome.reason}\n  ${outcome.remedy}`)
  }
}

export async function update(options: UpdateCliOptions = {}): Promise<never> {
  const roots = resolveLayoutRoots()
  const provenance = resolveInstallProvenance()
  const installer = foreignInstallerOf(provenance)
  const sourceCheckout = provenance.kind === 'development' && readCurrentVersionState(roots).state === 'absent'
  const sourceCheckoutReason = `this Mercury is a source checkout at ${provenance.activeRoot} and no managed install lives under ${roots.versionsDir}; \`mercury update\` manages installs made by \`mercury install\` or the install script`
  const sourceCheckoutRemedy = 'rebuild it with `git pull && bun run build.ts`'
  const shellAtStart = provenance.kind === 'managed' ? commandOnPath(roots) : null
  const npmWrapper = shellAtStart === null ? null : npmWrapperOnPath(shellAtStart)
  const reinstallCommand = updateReinstallCommand(provenance, npmWrapper)
  const { cliError, failJson } = refusalExits(reinstallCommand)
  const picked = [options.check, options.status, options.rollback].filter(Boolean).length
  if (picked > 1) {
    console.error(`mercury update: --check, --status and --rollback are mutually exclusive\n${reinstallCommand}`)
    process.exit(2)
  }
  if (portsOver() && !options.status && !options.rollback) await followNewLine(options)
  const provenanceRecord = {
    kind: provenance.kind,
    activeRoot: provenance.activeRoot,
    updateOwner: provenance.updateOwner,
    updateCommand: installer?.updateCommand ?? null,
    npmWrapper,
  }
  if (installer?.updateCommand === null && !options.rollback) {
    const remedy = installerRoadWords(installer)
    const reason = options.status ? provenanceStatusWords(provenance, npmWrapper) : `this Mercury was installed by ${installer.name}; ${remedy}`
    if (options.json) return emitJson({ mode: options.status ? 'status' : options.check ? 'check' : 'update', state: 'installer-managed', installed: MACRO.VERSION, runningVersion: MACRO.VERSION, reason, remedy, provenance: provenanceRecord })
    return cliOk(reason)
  }
  const progress: Progress = options.json ? () => {} : progressToStderr

  const residue = readBootAttemptResidue()
  if (residue && residue.count >= 3) {
    console.error(`mercury update: warning — ${formatBootResidueWarning(residue)}`)
  }

  if (options.status) {
    const status = await channelStatus(roots)
    const pointerDamaged = status.installedPointer === 'unreadable'
    if (options.json) {
      return pointerDamaged
        ? failJson({ mode: 'status', ...status, provenance: provenanceRecord })
        : emitJson({ mode: 'status', ...status, provenance: provenanceRecord })
    }
    const installedLine =
      status.installedPointer === 'ok'
        ? status.installedVersion!
        : status.installedPointer === 'absent'
          ? '(no managed install)'
          : status.installedPointer === 'empty'
            ? '(pointer file empty — edit <versions>/current.txt to the active version)'
            : '(pointer file unreadable — fix permissions on <versions>/current.txt)'
    const lines = [
      `running version:   ${status.runningVersion}`,
      `this Mercury:      ${provenanceStatusWords(provenance, npmWrapper)}`,
      `installed version: ${installedLine}`,
      `previous version:  ${status.previousVersion ?? '(none)'}`,
      `versions present:  ${status.versionsReadError !== undefined ? `installed versions could not be read (${status.versionsReadError})` : status.versionsPresent.join(', ') || '(none)'}`,
      `versions dir:      ${status.versionsDir}`,
      `stable command:    ${statusStableCommandLine(status)}`,
      `runtime:           ${statusRuntimeLine(status)}`,
      `channel:           ${status.channelRepo} (GitHub releases — read anonymously, or through gh when it is signed in)`,
      `channel access:    ${status.access.state === 'ok' ? `ok (${describeChannelRoad(status.access.road)})` : `${status.access.state} — ${status.access.note}`}`,
    ]
    return pointerDamaged ? cliError(lines.join('\n')) : cliOk(lines.join('\n'))
  }

  if (options.rollback) {
    if (installer) {
      const reason = `this Mercury was installed by ${installer.name}; \`mercury update --rollback\` manages installs made by \`mercury install\` or the install script`
      const remedy = `${installer.name} manages this install's versions; ${installerRoadWords(installer, 'rollback')}`
      if (options.json) return failJson({ mode: 'rollback', state: 'refused', reason, remedy, provenance: provenanceRecord })
      return cliError(`rollback refused: ${reason}\n  ${remedy}`)
    }
    if (sourceCheckout) {
      const remedy = `a checkout has no earlier version to return to — ${sourceCheckoutRemedy}, or check out an earlier commit`
      if (options.json) return failJson({ mode: 'rollback', state: 'refused', reason: sourceCheckoutReason, remedy, provenance: provenanceRecord })
      return cliError(`rollback refused: ${sourceCheckoutReason}\n  ${remedy}`)
    }
    const rolled = await performRollback(roots, progress)
    if (rolled.state === 'rolled-back') await reconcileManagedShims(roots)
    const daemon = rolled.state === 'rolled-back' ? await moveDaemonAfterUpdate() : null
    const openWindows = rolled.state === 'rolled-back' ? OPEN_WINDOWS_LINE : null
    if (options.json) {
      return rolled.state === 'rolled-back' ? emitJson({ mode: 'rollback', ...rolled, daemon, openWindows }) : failJson({ mode: 'rollback', ...rolled })
    }
    if (rolled.state === 'rolled-back') {
      return cliOk(
        `rolled back: ${rolled.from ?? '(unknown)'} → ${rolled.to}\nthe newer version stays under the versions directory for diagnosis; \`mercury update\` reinstalls it${daemon === null ? '' : `\n${daemon.line}`}\n${openWindows}`,
      )
    }
    return cliError(`rollback refused: ${rolled.reason}\n  ${rolled.remedy}`)
  }

  if (options.check) {
    const check = await checkForUpdate(roots, progress)
    if (options.json) {
      const ok = check.state === 'update-available' || check.state === 'current' || check.state === 'no-releases'
      const record = shellAtStart === null ? { mode: 'check', ...check, provenance: provenanceRecord } : { mode: 'check', ...check, provenance: provenanceRecord, commandOnPath: shellAtStart }
      return ok ? emitJson(record) : failJson(record)
    }
    const thisMercury = provenance.kind !== 'managed' ? `\n  this Mercury: ${provenanceStatusWords(provenance, npmWrapper)}` : ''
    const shellWords = shellAtStart === null ? '' : shellCommandWords(commandOnPathWarning(roots, shellAtStart))
    switch (check.state) {
      case 'update-available': {
        const next = installer
          ? `this Mercury was installed by ${installer.name}; ${installerRoadWords(installer)}`
          : sourceCheckout
            ? `this Mercury: ${provenanceStatusWords(provenance, npmWrapper)}`
            : `run \`mercury update\` to install it${npmWrapper === null ? '' : ` (${NPM_WRAPPER_ROAD_WORDS})`}`
        const beside = !installer && !sourceCheckout ? thisMercury : ''
        return cliOk(
          `update available: ${check.tag} (installed: ${check.installed})\n  asset: ${check.assetName}\n  channel: ${check.channelRepo} (${describeChannelRoad(check.road)})${beside}${shellWords}\n${next}`,
        )
      }
      case 'current':
        return cliOk(`Mercury is current: ${check.installed} (channel: ${check.channelRepo}, ${describeChannelRoad(check.road)})${thisMercury}${shellWords}`)
      case 'no-releases':
        return cliOk(`no releases found on ${check.channelRepo} (${describeChannelRoad(check.road)}); installed: ${check.installed}${thisMercury}${shellWords}`)
      case 'access-unavailable':
        return cliError(`update check unavailable: ${check.access.note}\n  ${check.access.remedy}`)
      case 'unsupported-platform':
        return cliError(`update check unavailable: ${check.note}`)
      case 'malformed-release':
        return cliError(`update check refused: ${check.note}`)
      case 'invalid-installed-version':
        return cliError(
          `installed version "${check.installed}" is not a channel version (v<major>.<minor>.<patch>-<label>.<n>) — this build cannot compare against the channel`,
        )
      case 'pointer-unreadable':
        return cliError(
          `update check refused: the current-version pointer is unreadable (${check.note})\n  fix permissions on <versions>/current.txt — Mercury never guesses through filesystem damage`,
        )
    }
  }

  if (installer && installer.updateCommand !== null) return installerRoad(installer, options, roots, provenanceRecord, reinstallCommand, provenance)
  if (sourceCheckout) {
    if (options.json) return failJson({ mode: 'update', state: 'refused', stage: 'provenance', reason: sourceCheckoutReason, remedy: sourceCheckoutRemedy, provenance: provenanceRecord })
    return cliError(`update refused: ${sourceCheckoutReason}\n  ${sourceCheckoutRemedy}\nthe active installation was not changed`)
  }
  const result = await performUpdate(roots, progress, { allowUnsigned: options.allowUnsigned })
  const installCurrent = result.state === 'updated' || (result.state === 'no-update' && result.check.state === 'current')
  if (installCurrent) {
    await reconcileManagedCommands(roots)
  }
  const daemon = installCurrent ? await moveDaemonAfterUpdate() : null
  const daemonLine = daemon === null ? '' : `\n${daemon.line}`
  const openWindows = result.state === 'updated' ? OPEN_WINDOWS_LINE : null
  const openWindowsLineText = openWindows === null ? '' : `\n${openWindows}`
  const shellCommand = installCurrent ? commandOnPath(roots) : null
  try {
    const { runLifecycleVerbOpportunity } = await import('../../platform/housekeeping/backgroundHousekeeping.js')
    await runLifecycleVerbOpportunity('update')
  } catch (error) {
    passedOver(error)
  }
  if (options.json) {
    const ok =
      result.state === 'updated' ||
      (result.state === 'no-update' && (result.check.state === 'current' || result.check.state === 'no-releases'))
    const base = shellCommand ? { mode: 'update', ...result, commandOnPath: shellCommand } : { mode: 'update', ...result }
    const withDaemon = daemon === null ? base : { ...base, daemon }
    const record = openWindows === null ? withDaemon : { ...withDaemon, openWindows }
    return ok ? emitJson(record) : failJson(record)
  }
  switch (result.state) {
    case 'updated': {
      const shimLine =
        result.shim.state === 'refused-foreign'
          ? `\n  stable command NOT refreshed: ${result.shim.note}`
          : result.shim.state === 'written'
            ? `\n  stable command refreshed: ${result.shim.path}`
            : ''
      const shellWords = shellCommand ? shellCommandWords(commandOnPathWarning(roots, shellCommand, 'the updated one')) : ''
      const prunedLine = result.pruned.length > 0 ? `\n  removed older versions: ${result.pruned.join(', ')}` : ''
      const leftLine = result.left.length > 0 ? `\n  older versions not removed whole (a file in them is still in use, or could not be deleted; the next update tries again): ${result.left.join(', ')}` : ''
      return cliOk(
        `updated: ${result.from} → ${result.to} (${describeChannelRoad(result.road)})\n  signature: ${result.signature}${result.unsignedOverride ? ' (accepted by explicit --allow-unsigned)' : ''}\n  ${result.previousKept ? 'previous version kept — \`mercury update --rollback\` returns to it' : 'no earlier version was installed, so there is nothing to roll back to'}${prunedLine}${leftLine}${shimLine}${shellWords}${daemonLine}${openWindowsLineText}`,
      )
    }
    case 'no-update':
      switch (result.check.state) {
        case 'current':
          return cliOk(`Mercury is current: ${result.check.installed} (channel: ${result.check.channelRepo}, ${describeChannelRoad(result.check.road)})${shellCommand ? shellCommandWords(commandOnPathWarning(roots, shellCommand)) : ''}${daemonLine}`)
        case 'no-releases':
          return cliOk(`no releases found on ${result.check.channelRepo} (${describeChannelRoad(result.check.road)}); installed: ${result.check.installed}`)
        case 'access-unavailable':
          return cliError(`update unavailable: ${result.check.access.note}\n  ${result.check.access.remedy}`)
        case 'unsupported-platform':
          return cliError(`update unavailable: ${result.check.note}`)
        case 'malformed-release':
          return cliError(`update refused: ${result.check.note}`)
        case 'invalid-installed-version':
          return cliError(`installed version "${result.check.installed}" is not a channel version (v<major>.<minor>.<patch>-<label>.<n>)`)
        case 'pointer-unreadable':
          return cliError(
            `update refused: the current-version pointer is unreadable (${result.check.note})\n  fix permissions on <versions>/current.txt — Mercury never guesses through filesystem damage`,
          )
        default:
          return cliError('update did not run')
      }
    case 'refused': {
      const receiptLine = result.receiptPath ? `\n  receipt: ${result.receiptPath}` : ''
      const retryLine = result.retryable ? ' (retry is appropriate)' : ''
      return cliError(
        `update refused at ${result.stage}: ${result.reason}\n  ${result.remedy}${retryLine}${receiptLine}\nthe active installation was not changed`,
      )
    }
    case 'restored': {
      const receiptLine = result.receiptPath ? `\n  receipt: ${result.receiptPath}` : ''
      return cliError(
        `update failed at ${result.stage} and the previous version was restored automatically\n  reason: ${result.reason}\n  active version: ${result.activeVersion}${receiptLine}`,
      )
    }
  }
}
