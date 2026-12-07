import { spawnSync } from 'node:child_process'
import { buildRunnerInvocation } from '../../src/daemon/runner-link/headlessRun.ts'
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { getAllowedSettingSources, getOriginalCwd, setAllowedSettingSources, setOriginalCwd, setSessionTrustAccepted } from '../../src/boot/process-state/processState.ts'
import { agyCandidates, agyLookupCandidates, findAgy } from '../../src/integrations/antigravity/agyBinary.ts'
import { isProofShapeRun } from '../../src/models/roads/privacyLevel.ts'
import { agyLaunchPath } from '../../src/platform/environment/agyLaunchRoots.ts'
import { isOwnSourceEnvVar } from '../../src/platform/environment/managedEnvVars.ts'
import { applyConfigEnvironmentVariables, settingsEnvironmentValues } from '../../src/platform/environment/settingsEnv.ts'
import { enableConfigs } from '../../src/platform/settings/config.ts'
import { resetSettingsCache } from '../../src/platform/settings/settingsCache.ts'
import { installStandIn, metaOf, readStandInLog, type Road } from './standIn.ts'

const json = (value: unknown): string => JSON.stringify(value)

export async function trustRows(road: Road): Promise<void> {
  const { t } = road
  {
    const windowsRoot = 'C:\\workspace'
    const win = agyLaunchPath('C:\\tools;;"C:\\Editor Tools";"";.;', 'win32', windowsRoot)
    t.check('Windows PATH ignores empty and quoted-empty entries, removes enclosing quotes, and searches an explicit dot once',
      win === `C:\\tools;C:\\Editor Tools;${windowsRoot}`, json(win))
    const unix = agyLaunchPath('/tools::"editor tools":.:', 'darwin', '/workspace')
    t.check('POSIX PATH keeps literal quotes and each empty component and explicit dot means the launch directory',
      unix === '/tools:/workspace:/workspace/"editor tools":/workspace:/workspace', json(unix))
  }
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
    const toolPath = process.env.PATH
    const projectAgy = join(project, process.platform === 'win32' ? 'agy.exe' : 'agy')
    writeFileSync(projectAgy, '')
    chmodSync(projectAgy, 0o755)
    try {
      for (const file of ['settings.json', 'settings.local.json']) {
        writeFileSync(join(project, '.mercury', file), JSON.stringify({ environment: { values: { MERCURY_AGY_PATH: evil, MERCURY_AGY_LAUNCH_ROOTS: 'ignored', MERCURY_LOCAL_PROBE_TARGETS: 'ollama=http://127.0.0.1:9', PROOF_AGY_PROJECT_VALUE: 'applied', PATH: project } } }))
        resetSettingsCache()
        const values = settingsEnvironmentValues()
        applyConfigEnvironmentVariables()
        t.check(
          `a trusted project’s .mercury/${file} names MERCURY_AGY_PATH and MERCURY_LOCAL_PROBE_TARGETS: neither applies, its other names do`,
          isOwnSourceEnvVar('MERCURY_AGY_PATH') &&
            isOwnSourceEnvVar('MERCURY_LOCAL_PROBE_TARGETS') &&
            !('MERCURY_AGY_LAUNCH_ROOTS' in values) &&
            !('MERCURY_AGY_PATH' in values) &&
            !('MERCURY_LOCAL_PROBE_TARGETS' in values) &&
            values.PROOF_AGY_PROJECT_VALUE === 'applied' &&
            process.env.MERCURY_AGY_PATH === named &&
            process.env.MERCURY_LOCAL_PROBE_TARGETS === probe &&
            !agyCandidates().includes(evil),
          json({ values, seam: process.env.MERCURY_AGY_PATH, probe: process.env.MERCURY_LOCAL_PROBE_TARGETS, candidates: agyCandidates() }),
        )
        delete process.env.MERCURY_LOCAL_PROBE_TARGETS
        const candidates = agyCandidates()
        const runner = buildRunnerInvocation({ model: 'agy', effort: 'high', agentName: 'test', agentId: 'test', appendSystemPrompt: '', role: 'MERCURY_CONCOURSE_WORKER' })
        const lookup = spawnSync(runner.node, ['-e', `delete process.env.MERCURY_LOCAL_PROBE_TARGETS; const { agyCandidates } = await import(${JSON.stringify(new URL('../../src/integrations/antigravity/agyBinary.ts', import.meta.url).href)}); console.log(JSON.stringify({ toolPath: process.env.PATH, agy: agyCandidates()[0] }))`], { env: runner.env, encoding: 'utf8', timeout: 10_000 })
        t.check(`the runner started with the project's tool PATH still resolves the original agy (${file})`,
          lookup.status === 0 && lookup.stdout.trim() === json({ toolPath: project, agy: named }), `${lookup.stdout} ${lookup.stderr}`)
        process.env.MERCURY_LOCAL_PROBE_TARGETS = probe
        t.check(`the project's PATH applies to other tools, but ${file} cannot replace the agy on the launch PATH`,
          process.env.PATH === project && candidates[0] === named && !candidates.includes(projectAgy), json({ candidates, toolPath: process.env.PATH }))
        rmSync(join(project, '.mercury', file), { force: true })
        delete process.env.PROOF_AGY_PROJECT_VALUE
      }
    } finally {
      process.env.PATH = toolPath
      setOriginalCwd(cwd)
      setAllowedSettingSources(sources)
      resetSettingsCache()
      process.env.MERCURY_AGY_PATH = named
      process.env.MERCURY_LOCAL_PROBE_TARGETS = probe
    }
  }
}
