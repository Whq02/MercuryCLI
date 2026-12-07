import { rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { installStandIn, type Road } from './standIn.ts'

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
  t.check('with agy on PATH the row reads its version and ↵ starts a session', agyConnectRow(found).label === "Google's agy 1.5.25 — Gemini on your plan, run by Google's own CLI · ↵ starts a session with it" && agyRowAction(found).kind === 'session', `${json({ row: agyConnectRow(found), action: agyRowAction(found) })} — agyConnectRow and agyRowAction in ${where}`)
  t.check('the help line says who runs what', AGY_HELP_LINE === "Mercury starts the agy you installed and shows its work. agy signs you in and keeps the sign-in; its agent, tools and quota are Google's.", AGY_HELP_LINE)

  spawnSync(shim, ['update'], { stdio: 'ignore' })
  const updated = await refreshAgyRowFacts()
  t.check('after agy updates itself the row reads the new version', agyConnectRow(updated).label.startsWith("Google's agy 1.5.26 — "), `${agyConnectRow(updated).label} — refreshAgyRowFacts reads agy --version afresh each time`)

  rmSync(shim, { force: true })
  const tripsBefore = road.trips.length
  const absent = await refreshAgyRowFacts()
  const absentAction = agyRowAction(absent)
  t.check('with no agy the row says not found and ↵ shows Google\'s install command', agyConnectRow(absent).label === "Google's agy — not found · ↵ shows Google's install command" && absentAction.kind === 'lines' && absentAction.lines.includes(agyInstallCommand()), `${json({ row: agyConnectRow(absent), action: absentAction })} — ${where}`)
  t.check('nothing is fetched when agy is absent', road.trips.length === tripsBefore, json(road.trips))

  installStandIn(binDir, '1.5.25', node)
  const words = 'This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.'
  noteAgyFailure({ kind: 'suspended', text: words })
  const disabled = await refreshAgyRowFacts()
  const disabledAction = agyRowAction(disabled)
  t.check('after a suspension the row shows the disabled state and ↵ shows agy\'s message', agyConnectRow(disabled).label === "Google's agy — Google has disabled Antigravity on this account · ↵ shows agy's message" && disabledAction.kind === 'lines' && json(disabledAction.lines) === json([words]), `${json({ row: agyConnectRow(disabled), action: disabledAction })} — the row reads agySuspension() from the record every process shares`)
  liftAgySuspension()
}
