import { homedir } from 'node:os'
import { foreignInstallerOf, nixInstallRoot, resolveInstallProvenance } from 'src/platform/update-channel/installProvenance.js'
import { installerRoadWords } from 'src/platform/update-channel/installerUpgrade.js'
import { formatUninstallReport, resolveLayoutRoots, uninstallLayout } from 'src/platform/update-channel/installLayout.js'
import { describePathTarget, planBinDirOnPath, removeBinDirFromPath, type PathEntryOutcome, type PathRemovalOutcome } from 'src/platform/update-channel/installPath.js'
import { listProfiles, profileCommands } from 'src/platform/profiles/profiles.js'
import { describeInstall, pathEntryIo, performInstall, type Progress } from 'src/platform/update-channel/updateService.js'
import { backOnThisLine, endDaemonOfNewMercury } from 'src/platform/update-channel/portOver.js'
import { machineJsonText } from 'src/platform/text/machineJson.js'
import { cliError, cliJsonError, cliOk } from './exit.js'

interface InstallCliOptions {
  dryRun?: boolean
  uninstall?: boolean
  force?: boolean
  allowUnsigned?: boolean
  json?: boolean
}

const progressToStderr: Progress = (state, detail) => {
  console.error(detail ? `${state}: ${detail}` : state)
}

const emitJson = (value: unknown): never => cliOk(machineJsonText(value, 1))
const failJson = (value: unknown): never => cliJsonError(machineJsonText(value, 1))

function describePathOutcome(path: PathEntryOutcome, isWindows: boolean, repeat = false): string {
  const home = homedir()
  const targets = (list: string[]): string => list.map(t => describePathTarget(t, home)).join(' and ')
  const openNew = isWindows ? 'open a new terminal' : `open a new terminal, or run: ${path.line}`
  let line: string
  switch (path.state) {
    case 'on-path':
      line = `PATH: ${path.dir} is already on your PATH`
      break
    case 'reachable':
      line = `PATH: unchanged — a \`mercury\` command already runs from ${path.resolved}`
      break
    case 'present': {
      const lists = isWindows ? 'your user PATH lists it' : `${targets(path.targets)} ${path.targets.length > 1 ? 'name' : 'names'} it`
      if (repeat) {
        line = `PATH: ${path.dir} is already on your PATH — ${lists}`
      } else {
        line = isWindows
          ? `PATH: your user PATH already lists ${path.dir} — ${openNew}`
          : `PATH: ${targets(path.targets)} already ${path.targets.length > 1 ? 'name' : 'names'} ${path.dir} — ${openNew}`
      }
      break
    }
    case 'would-write':
      line = isWindows ? `PATH: would add ${path.dir} to your user PATH` : `PATH: would add ${path.dir} in ${targets(path.targets)}`
      break
    case 'written':
      line = isWindows ? `PATH: added ${path.dir} to your user PATH — ${openNew}` : `PATH: added ${path.dir} in ${targets(path.targets)} — ${openNew}`
      break
    case 'refused':
      line = `note: ${path.dir} is not on your PATH — ${path.reason}; add it yourself: ${path.line}`
      break
  }
  return 'note' in path && path.note ? `${line}\n${path.note}` : line
}

function describePathRemoval(path: PathRemovalOutcome, isWindows: boolean): string | null {
  const home = homedir()
  switch (path.state) {
    case 'removed':
      return isWindows ? `removed: ${path.dir} from your user PATH` : `removed: the PATH line in ${path.targets.map(t => describePathTarget(t, home)).join(' and ')}`
    case 'absent':
      return null
    case 'refused':
      return `note: ${path.dir} is still on your PATH — ${path.reason}`
  }
}

export async function installVerb(options: InstallCliOptions = {}): Promise<never> {
  if (options.dryRun && options.uninstall) {
    console.error('mercury install: --dry-run and --uninstall are mutually exclusive')
    process.exit(2)
  }
  const roots = resolveLayoutRoots()
  const provenance = nixInstallRoot() === null ? null : resolveInstallProvenance()
  const installer = provenance === null ? null : foreignInstallerOf(provenance)
  if (provenance && installer?.updateCommand === null) {
    const remedy = installerRoadWords(installer, 'install')
    const reason = `this Mercury was installed by ${installer.name}; ${remedy}`
    if (options.json) return emitJson({ mode: options.uninstall ? 'uninstall' : options.dryRun ? 'dry-run' : 'install', state: 'installer-managed', reason, remedy, provenance: { kind: provenance.kind, activeRoot: provenance.activeRoot, updateOwner: provenance.updateOwner, updateCommand: null } })
    return cliOk(reason)
  }

  if (options.uninstall) {
    const listed = listProfiles()
    const profiles = listed.ok ? listed.profiles : []
    const commands = profileCommands(roots, profiles)
    const report = uninstallLayout(roots, commands)
    const path: PathRemovalOutcome = report.preservedForeign.length > 0 ? { state: 'absent', dir: roots.binDir } : removeBinDirFromPath(roots, pathEntryIo())
    const left = report.leftVersionMembers.length > 0 || report.leftSetMembers.length > 0 || report.setAside.some(row => !row.watched)
    const note = listed.ok ? null : `the profile commands were left as found — ${listed.reason}`
    if (options.json) return (left ? failJson : emitJson)({ mode: 'uninstall', ...report, path, ...(note === null ? {} : { note }) })
    const pathLine = describePathRemoval(path, roots.isWindows)
    const told = [formatUninstallReport(roots, report, commands, profiles.filter(row => !row.current).map(row => row.home)), ...(note === null ? [] : [`note: ${note}`])].join('\n')
    const text = pathLine === null ? told : `${told}\n${pathLine}`
    return left ? cliError(text) : cliOk(text)
  }

  if (options.dryRun) {
    const described = describeInstall(roots)
    if (options.json) return emitJson({ mode: 'dry-run', ...described })
    if (described.state === 'dry-run') {
      return cliOk(
        [
          `would install version: ${described.version ?? '(cannot determine — see note)'}`,
          `would install to:      ${described.wouldInstallTo}`,
          `stable command:        ${described.nativePath === undefined ? described.shimPath : `${described.nativePath} if Windows starts it here, else ${described.shimPath} with mercury.ps1 beside it`}`,
          `runtime:               ${described.runtime}`,
          describePathOutcome(described.path, roots.isWindows),
          `note: ${described.note}`,
        ].join('\n'),
      )
    }
    return cliError('dry-run could not describe the install')
  }

  const progress: Progress = options.json ? () => {} : progressToStderr
  const told = { daemonEnded: false }
  const result = await performInstall(roots, progress, {
    force: options.force,
    allowUnsigned: options.allowUnsigned,
    ...(options.force === true ? { beforeCommand: async () => void (told.daemonEnded = await endDaemonOfNewMercury()) } : {}),
  })
  const { daemonEnded } = told
  const setAside = result.state === 'installed' && (result.shim.state === 'written' || result.shim.state === 'current') ? backOnThisLine(roots) : []
  if (result.state === 'installed' && setAside.length > 0 && result.path.state === 'on-path') result.path = planBinDirOnPath(roots, pathEntryIo())
  if (options.json) return result.state === 'installed' ? emitJson({ mode: 'install', ...result, setAside, daemonEnded }) : failJson({ mode: 'install', ...result })
  if (result.state === 'dry-run') return cliError('install produced an unexpected dry-run result')
  if (result.state === 'installed') {
    const lines = [
      ...(daemonEnded ? ["ended: the new Mercury's background daemon"] : []),
      `installed: ${result.version} → ${result.versionDir}${result.changed ? '' : ' (already present — no bytes changed)'}`,
      `active version: ${result.version} (pointer: ${roots.versionsDir})`,
      ...(result.pruned.length > 0 ? [`removed older versions: ${result.pruned.join(', ')}`] : []),
      ...(result.left.length > 0 ? [`older versions not removed whole (a file in them is still in use, or could not be deleted; the next install tries again): ${result.left.join(', ')}`] : []),
      `signature: ${result.signature}${result.unsignedOverride ? ' (accepted by explicit --allow-unsigned)' : ''}`,
      ...(result.receiptPath ? [`receipt: ${result.receiptPath}`] : []),
    ]
    const native = result.native.state === 'kept' ? `${result.native.path} (it starts here; ${result.shim.path} and the Git Bash mercury stand beside it)` : null
    switch (result.shim.state) {
      case 'written':
        lines.push(`stable command: ${native ?? result.shim.path}${result.shim.backupPath ? ` (previous file kept at ${result.shim.backupPath})` : ''}`)
        break
      case 'current':
        lines.push(`stable command: ${native ?? `${result.shim.path} (already current)`}`)
        break
      case 'refused-foreign':
        lines.push(`stable command NOT written: ${result.shim.note}`)
        break
    }
    for (const path of setAside) lines.push(`set aside: ${path} (kept as ${path}.bak)`)
    lines.push(describePathOutcome(result.path, roots.isWindows, !result.changed))
    lines.push('your settings and sessions live in your Mercury home; this install changed neither')
    lines.push('next: `mercury update` moves you to the new Mercury')
    return cliOk(lines.join('\n'))
  }
  return cliError(`install refused${result.stage ? ` at ${result.stage}` : ''}: ${result.reason}\n  ${result.remedy}${result.receiptPath ? `\n  receipt: ${result.receiptPath}` : ''}`)
}
