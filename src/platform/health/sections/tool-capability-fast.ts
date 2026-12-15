import { getCwd } from '../../files/cwd.js'
import { skillsRefusedEvidence, type CheckSpec } from '../healthReport.js'

function skillsRefusedCheck(): CheckSpec {
  return {
    id: 'skills-refused',
    label: 'Skill files',
    run: () => skillsRefusedEvidence(getCwd()),
  }
}

async function settleCatalogueGates(signal?: AbortSignal): Promise<void> {
  const [{ settleDapAdapterProbes }, { primeEvalAvailability }] = await Promise.all([import('../../../integrations/debugger/dapClient.js'), import('../../../tools/engines/eval-kernels/interpreters.js')])
  await Promise.all([settleDapAdapterProbes(signal), primeEvalAvailability(getCwd(), signal)])
}

export function toolCapabilityFastChecks(): CheckSpec[] {
  return [
    skillsRefusedCheck(),
    {
      id: 'tools-withheld',
      label: 'Tools withheld',
      run: async probeCtx => {
        const [{ withheldTools, withheldToolsLine }, { settleDapAdapterProbes }] = await Promise.all([import('../../../engine/tool-dispatch/withheldTools.js'), import('../../../integrations/debugger/dapClient.js')])
        await settleDapAdapterProbes(probeCtx?.signal)
        const list = withheldTools()
        if (list.length === 0) return { status: 'ok' as const, evidence: withheldToolsLine(list) }
        const remedies = list.filter(w => w.remedy !== undefined).map(w => `${w.tool}: ${w.remedy}`)
        return {
          status: 'info' as const,
          evidence: withheldToolsLine(list),
          detail: list.map(w => `${w.tool} — needs ${w.dependency}: ${w.why}`).join('\n'),
          ...(remedies.length > 0 ? { fix: remedies.join(' · ') } : {}),
        }
      },
    },
    {
      id: 'capability-search',
      label: 'Capability search',
      run: async probeCtx => {
        const { getAllBaseTools } = await import('../../../tools/kit/toolList.js')
        const { searchToolsWithKeywords } = await import('../../../tools/tool-search/call.js')
        await settleCatalogueGates(probeCtx?.signal)
        const tools = getAllBaseTools()
        const deferred = tools.filter(t => t.shouldDefer === true)
        if (!tools.some(t => t.name === 'Git')) {
          return {
            status: 'off' as const,
            evidence:
              'Git work-graph tool not registered (MERCURY_GIT_GRAPH off) — the intent probe has no target',
          }
        }
        const hits = await searchToolsWithKeywords('split changes into atomic commits', deferred, tools, 3)
        return {
          status: hits[0] === 'Git' ? ('ok' as const) : ('fail' as const),
          evidence:
            hits[0] === 'Git'
              ? `intent index live — 'split changes into atomic commits' → ${hits.join(' · ')} (${deferred.length} deferred)`
              : `intent ranking broke: got ${hits.join(' · ') || '(none)'} — expected Git first`,
          ...(hits[0] !== 'Git' ? { fix: 'Capability search ranked an unexpected tool first — report this.' } : {}),
        }
      },
    },
  ]
}
