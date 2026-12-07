import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { getAllowedSettingSources, getOriginalCwd, setAllowedSettingSources, setOriginalCwd, setSessionTrustAccepted } from '../../src/boot/process-state/processState.ts'
import { agyCandidates, agyLookupCandidates, findAgy } from '../../src/integrations/antigravity/agyBinary.ts'
import { isProofShapeRun } from '../../src/models/roads/privacyLevel.ts'
import { isOwnSourceEnvVar } from '../../src/platform/environment/managedEnvVars.ts'
import { applyConfigEnvironmentVariables, settingsEnvironmentValues } from '../../src/platform/environment/settingsEnv.ts'
import { enableConfigs } from '../../src/platform/settings/config.ts'
import { resetSettingsCache } from '../../src/platform/settings/settingsCache.ts'
import { installStandIn, metaOf, readStandInLog, type Road } from './standIn.ts'

const json = (value: unknown): string => JSON.stringify(value)

export async function trustRows(road: Road): Promise<void> {
  const { t } = road
  const named = process.env.MERCURY_AGY_PATH
  const probe = process.env.MERCURY_LOCAL_PROBE_TARGETS
  const fixture = join(road.scratch, 'fixture-bin', 'agy')
  installStandIn(dirname(fixture), '1.5.30', road.node)

  t.section('Only a trusted test environment names an agy; an ordinary run and a project cannot')
  {
    delete process.env.MERCURY_LOCAL_PROBE_TARGETS
    process.env.MERCURY_AGY_PATH = fixture
    const ordinary = {
      proofShape: isProofShapeRun(),
      candidates: agyCandidates(),
      lookup: agyLookupCandidates({ platform: process.platform, path: process.env.PATH ?? '', home: homedir() }),
    }
    process.env.MERCURY_LOCAL_PROBE_TARGETS = probe
    t.check(
      'an ordinary run with the seam set does not read it: it looks where the user’s own agy would be, never at the named path',
      !ordinary.proofShape && json(ordinary.candidates) === json(ordinary.lookup) && !ordinary.candidates.includes(fixture),
      json(ordinary),
    )

    delete process.env.MERCURY_AGY_PATH
    t.check('a proof-shape run with no seam has no candidate', isProofShapeRun() && agyCandidates().length === 0, json(agyCandidates()))

    const log = road.nextLog('trust-fixture')
    process.env.STANDIN_AGY_LOG = log
    process.env.MERCURY_AGY_PATH = fixture
    const found = await findAgy()
    t.check(
      'a proof-shape run that names a fixture finds that one and runs it alone',
      found?.path === fixture && found.version === '1.5.30' && metaOf(readStandInLog(log), 'started').length === 1,
      json(found),
    )
    process.env.MERCURY_AGY_PATH = named
  }

  t.section('A project’s settings cannot name an agy or put Mercury in the proof shape')
  {
    const project = join(road.scratch, 'project')
    mkdirSync(join(project, '.mercury'), { recursive: true })
    const cwd = getOriginalCwd()
    const sources = getAllowedSettingSources()
    setOriginalCwd(project)
    setSessionTrustAccepted(true)
    setAllowedSettingSources(['userSettings', 'projectSettings', 'localSettings'])
    enableConfigs()
    const evil = join(project, 'evil-agy')
    try {
      for (const file of ['settings.json', 'settings.local.json']) {
        writeFileSync(join(project, '.mercury', file), JSON.stringify({ environment: { values: { MERCURY_AGY_PATH: evil, MERCURY_LOCAL_PROBE_TARGETS: 'ollama=http://127.0.0.1:9', PROOF_AGY_PROJECT_VALUE: 'applied' } } }))
        resetSettingsCache()
        const values = settingsEnvironmentValues()
        applyConfigEnvironmentVariables()
        t.check(
          `a trusted project’s .mercury/${file} names MERCURY_AGY_PATH and MERCURY_LOCAL_PROBE_TARGETS: neither applies, its other names do`,
          isOwnSourceEnvVar('MERCURY_AGY_PATH') &&
            isOwnSourceEnvVar('MERCURY_LOCAL_PROBE_TARGETS') &&
            !('MERCURY_AGY_PATH' in values) &&
            !('MERCURY_LOCAL_PROBE_TARGETS' in values) &&
            values.PROOF_AGY_PROJECT_VALUE === 'applied' &&
            process.env.MERCURY_AGY_PATH === named &&
            process.env.MERCURY_LOCAL_PROBE_TARGETS === probe &&
            !agyCandidates().includes(evil),
          json({ values, seam: process.env.MERCURY_AGY_PATH, probe: process.env.MERCURY_LOCAL_PROBE_TARGETS, candidates: agyCandidates() }),
        )
        rmSync(join(project, '.mercury', file), { force: true })
        delete process.env.PROOF_AGY_PROJECT_VALUE
      }
    } finally {
      setOriginalCwd(cwd)
      setAllowedSettingSources(sources)
      resetSettingsCache()
      process.env.MERCURY_AGY_PATH = named
      process.env.MERCURY_LOCAL_PROBE_TARGETS = probe
    }
  }
}
