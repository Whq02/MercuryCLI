import { rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import React from 'react'
import { mountOffscreen, waitFor } from '../lib/settingsPopupHarness.ts'
import { installStandIn, metaOf, readStandInLog, type Road } from './standIn.ts'

export async function loginsRowRows(road: Road): Promise<void> {
  const { t, binDir, node } = road
  const { AGY_HELP_LINE, agyConnectRow, agyRowAction, refreshAgyRowFacts } = await import('../../src/models/sign-in/agy-connect/agyConnectRow.ts')
  const { liftAgySuspension, noteAgyFailure } = await import('../../src/integrations/antigravity/agyFailures.ts')
  const { agyInstallCommand } = await import('../../src/integrations/antigravity/agyBinary.ts')
  const json = (value: unknown): string => JSON.stringify(value)
  const where = 'src/models/sign-in/agy-connect/agyConnectRow.ts'

  t.section('the Logins row for Google\'s agy: found, not found, disabled, and the help line')
  const shim = installStandIn(binDir, '1.5.25', node)
  const found = await refreshAgyRowFacts()
  t.check('with agy on PATH the row reads its version and ↵ starts a session', agyConnectRow(found).label === "Google's agy 1.5.25 · ↵ starts a session with it" && agyRowAction(found).kind === 'session', `${json({ row: agyConnectRow(found), action: agyRowAction(found) })} — agyConnectRow and agyRowAction in ${where}`)
  const widest = [agyConnectRow(found).label, agyConnectRow(null).label, "Google's agy — not found · ↵ shows Google's install command", "Google's agy — disabled by Google · ↵ shows agy's message"]
  t.check('every state of the row fits the 59 columns the Logins box gives a row', widest.every(label => label.length <= 59), `${json(widest.map(label => label.length))} — the row's words in ${where} must stay whole in the boot face's 64-column box`)
  t.check('the help line says who runs what', AGY_HELP_LINE === "Mercury starts the agy you installed and shows its work. agy signs you in and keeps the sign-in; its agent, tools and quota are Google's.", AGY_HELP_LINE)

  spawnSync(shim, ['update'], { stdio: 'ignore' })
  const updated = await refreshAgyRowFacts()
  t.check('after agy updates itself the row reads the new version', agyConnectRow(updated).label === "Google's agy 1.5.26 · ↵ starts a session with it", `${agyConnectRow(updated).label} — refreshAgyRowFacts reads agy --version afresh each time`)

  rmSync(shim, { force: true })
  const tripsBefore = road.trips.length
  const absent = await refreshAgyRowFacts()
  const absentAction = agyRowAction(absent)
  t.check('with no agy the row says not found and ↵ shows Google\'s install command', agyConnectRow(absent).label === "Google's agy — not found · ↵ shows Google's install command" && absentAction.kind === 'lines' && absentAction.lines.includes(agyInstallCommand()), `${json({ row: agyConnectRow(absent), action: absentAction })} — ${where}`)
  t.check('nothing is fetched when agy is absent', road.trips.length === tripsBefore, json(road.trips))

  const repaintShim = installStandIn(binDir, '1.5.25', node)
  await refreshAgyRowFacts()
  spawnSync(repaintShim, ['update'], { stdio: 'ignore' })
  const { useAgyRowFacts } = await import('../../src/models/sign-in/agy-connect/agyConnectRow.ts')
  const { Text } = await import('../../src/screen/themedRenderer.ts')
  function RowHost(): React.ReactNode {
    return React.createElement(Text, null, agyConnectRow(useAgyRowFacts({ readOnMount: true })).label)
  }
  const view = await mountOffscreen(React.createElement(RowHost), 140, 4)
  const repainted = await waitFor(() => view.screen().includes("Google's agy 1.5.26 · "), 5_000)
  view.unmount()
  t.check('the row repaints with the version read on mount, with no key pressed', repainted, `${view.screen()} — useAgyRowFacts in ${where} re-reads agy on mount and tells its subscribers when the read lands`)

  t.section('the row and the picker start no process; agy --version runs on card mount, pick open and ↵ only')
  const spyLog = road.nextLog('row-spy')
  process.env.STANDIN_AGY_LOG = spyLog
  const runs = (): number => metaOf(readStandInLog(spyLog), 'started').filter(entry => entry.argv?.[0] === '--version').length
  const versionRead = (): string | undefined => agyRowFacts()?.found?.version
  const bump = (): void => void spawnSync(repaintShim, ['update'], { stdio: 'ignore' })
  const { agyRowFacts, runAgyRow } = await import('../../src/models/sign-in/agy-connect/agyConnectRow.ts')
  const { getAgyModelOptions } = await import('../../src/models/catalogue/agyModel.ts')
  const { getModelOptions } = await import('../../src/models/catalogue/modelOptions.ts')
  for (let index = 0; index < 100; index++) {
    agyConnectRow(agyRowFacts())
    getAgyModelOptions()
    getModelOptions()
  }
  bump()
  await refreshAgyRowFacts()
  t.check('computing the row and the picker a hundred times starts no process: the next settled read is the only run, and it reads the binary as it is now', runs() === 1 && versionRead() === '1.5.27', `${json({ runs: runs(), version: versionRead() })} — a read started by agyRowFacts, agyConnectRow or getAgyModelOptions (${where}, src/models/catalogue/agyModel.ts) would be shared by this read and show 1.5.26, or be counted twice`)
  bump()
  const mounted = await mountOffscreen(React.createElement(RowHost), 140, 4)
  const settledOnMount = await waitFor(() => mounted.screen().includes("Google's agy 1.5.28 · "), 5_000)
  mounted.unmount()
  t.check('the card\'s mount reads agy once, and the row shows that settled read', settledOnMount && runs() === 2, `${json({ settledOnMount, runs: runs() })} — useAgyRowFacts({ readOnMount: true }) reads on mount`)
  bump()
  await refreshAgyRowFacts()
  t.check('the boot face\'s pick opening reads agy once more, settled', runs() === 3 && versionRead() === '1.5.29', `${json({ runs: runs(), version: versionRead() })} — refreshAgyRowFacts is the one read the pick's opening calls`)
  bump()
  await noteAgyFailure({ kind: 'suspended', text: 'disabled for the spy' })
  const pressed = await runAgyRow()
  liftAgySuspension()
  t.check('↵ on the row reads agy once more, settled, before it acts', runs() === 4 && versionRead() === '1.5.30' && pressed.ok === false && pressed.lines[0] === 'disabled for the spy', `${json({ runs: runs(), version: versionRead(), pressed })} — runAgyRow re-reads with refreshAgyRowFacts, then shows the message or opens the session`)

  installStandIn(binDir, '1.5.25', node)
  const words = 'This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.'
  await noteAgyFailure({ kind: 'suspended', text: words })
  const disabled = await refreshAgyRowFacts()
  const disabledAction = agyRowAction(disabled)
  t.check('after a suspension the row shows the disabled state and ↵ shows agy\'s message', agyConnectRow(disabled).label === "Google's agy — disabled by Google · ↵ shows agy's message" && disabledAction.kind === 'lines' && json(disabledAction.lines) === json([words]), `${json({ row: agyConnectRow(disabled), action: disabledAction })} — the row reads agySuspension() from the record every process shares`)
  liftAgySuspension()
}
