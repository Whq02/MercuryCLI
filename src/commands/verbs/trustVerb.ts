import { relative } from 'node:path'

import { getOriginalCwd } from '../../boot/process-state/processState.js'
import { isPathTrusted } from '../../platform/config/trust.js'
import { getCurrentProjectConfig, saveCurrentProjectConfig } from '../../platform/settings/config.js'
import { callerInsideMercury } from '../../daemon/control/operatorCaller.js'
import { approveProjectChanges, lastProjectApproval, pendingProjectChanges, sealProjectSettings } from '../../platform/settings/projectConsent.js'
import { escapeControlCharacters } from '../../platform/text/hiddenCodePoints.js'
import { askYesNo } from '../../platform/update-channel/installerUpgrade.js'
import { heldInstructionLinks } from '../../sessions/instructions/discovery.js'
import { getInstructionFiles } from '../../sessions/instructions/instructionFiles.js'

const NOT_YOURS = 'Approving project settings needs your own yes, so nothing was approved. Run mercury trust in a terminal of your own, outside a Mercury session.'

export async function trustVerb({ yes }: { yes: boolean }): Promise<number> {
  const say = (line: string): void => void process.stdout.write(`${line}\n`)
  if (await callerInsideMercury()) {
    process.stderr.write(`${NOT_YOURS}\n`)
    return 1
  }
  const cwd = getOriginalCwd()
  if (!isPathTrusted(cwd)) {
    say('This folder is not trusted, so nothing was approved. Start mercury here once and accept the trust card.')
    return 1
  }
  sealProjectSettings(cwd)
  const changes = pendingProjectChanges(cwd)
  if (!getCurrentProjectConfig().hasExternalIncludesApproved) await getInstructionFiles()
  const links = getCurrentProjectConfig().hasExternalIncludesApproved ? heldInstructionLinks().filter(link => link.inConfigFolder) : heldInstructionLinks()
  const approvableLinks = links.filter(link => !link.inConfigFolder)
  if (changes.length === 0 && approvableLinks.length === 0) {
    const at = lastProjectApproval(cwd)
    say(at === null ? 'Project settings are the ones you approved.' : `Project settings are the ones you approved on ${new Date(at).toISOString().slice(0, 10)}.`)
    for (const link of links) say(`INSTRUCTION FILE · ${escapeControlCharacters(relative(cwd, link.link) || link.link)} → ${escapeControlCharacters(link.target)} · never read`)
    return 0
  }
  for (const row of changes.flatMap(change => change.rows)) say(row)
  for (const link of links) say(`INSTRUCTION FILE · ${escapeControlCharacters(relative(cwd, link.link) || link.link)} → ${escapeControlCharacters(link.target)} · ${link.inConfigFolder ? 'never read' : 'outside this project'}`)
  const approved = yes || (process.stdin.isTTY && process.stderr.isTTY ? await askYesNo('Use these settings?') : false)
  if (!approved) {
    say(yes || process.stdin.isTTY ? 'Approved settings kept · mercury trust shows the changes again' : 'Add --yes to approve these. Nothing was approved.')
    return yes || process.stdin.isTTY ? 0 : 1
  }
  if (changes.length > 0) {
    const kept = approveProjectChanges(changes)
    say(kept.length === changes.length ? 'Project settings approved.' : 'A settings file changed again while you read it, so it was not approved. Run mercury trust again to see it.')
  }
  if (approvableLinks.length > 0) {
    saveCurrentProjectConfig(current => ({ ...current, hasExternalIncludesApproved: true, hasExternalIncludesWarningShown: true }))
    say(`Approved · ${approvableLinks.length} instruction ${approvableLinks.length === 1 ? 'file' : 'files'} will be read from the next run.`)
  }
  return 0
}
