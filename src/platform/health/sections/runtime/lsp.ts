import { mercuryLspEnabled } from '../../../../integrations/lsp/mercuryLsp.js'
import { mercuryLspServersInvalidNote, probeBuiltinTsServer, projectCompilerEvidence } from '../../../../integrations/lsp/builtinServers.js'
import { compileDbRemedy, mercuryLspCppEnabled, probeBuiltinClangd, probeCompileDb } from '../../../../integrations/lsp/clangdLane.js'
import { probeGodotEditorReachable, probeGodotLane } from '../../../../integrations/lsp/godotLane.js'
import { sessionLspFacts } from '../../../../integrations/lsp/lspFacts.js'
import { startFailureCause } from '../../../../integrations/lsp/failureWords.js'
import { flagAsSet, type CheckSpec } from '../../healthReport.js'

export function lspCheck(): CheckSpec {
  return {
    id: 'lsp',
    label: 'IDE-hands (LspRead)',
    run: async () => {
      if (!mercuryLspEnabled()) {
        return {
          status: 'off',
          evidence: `${flagAsSet('MERCURY_LSP')} — IDE-hands bridge disabled by flag`,
        }
      }
      const probe = probeBuiltinTsServer()
      const tsEvidence = probe.typescriptPath
        ? (projectCompilerEvidence(probe) ?? `typescript@${probe.typescriptVersion ?? '?'}`)
        : 'no workspace typescript'
      const laneSegments: string[] = []
      if (!mercuryLspCppEnabled()) {
        laneSegments.push(`cpp lane off (${flagAsSet('MERCURY_LSP_CPP')})`)
      } else {
        const cpp = probeBuiltinClangd()
        if (!cpp.available || !cpp.clangdPath) {
          laneSegments.push('no clangd')
        } else {
          const db = probeCompileDb()
          laneSegments.push(
            db.compileDb
              ? 'clangd ok · compile DB found'
              : db.cmakeLists
                ? `clangd ok · ${compileDbRemedy(db)}`
                : 'clangd ok',
          )
        }
      }
      const godot = probeGodotLane()
      if (!godot.enabled) {
        laneSegments.push('godot lane off (MERCURY_GODOT)')
      } else if (!godot.projectRoot) {
        laneSegments.push('godot armed · no project.godot here')
      } else {
        const reachable = await probeGodotEditorReachable(godot.lspPort)
        laneSegments.push(
          reachable
            ? `godot editor listening :${godot.lspPort}`
            : `godot editor NOT listening :${godot.lspPort} — open the project in the Godot editor (or godot --editor --headless; macOS app bundle: <Godot.app>/Contents/MacOS/Godot)`,
        )
      }
      const lanes = laneSegments.join(' · ')
      const invalidEnv = mercuryLspServersInvalidNote()
      const facts = sessionLspFacts()
      if (facts.manager === 'failed') {
        return {
          status: 'fail',
          evidence: `manager init failed: ${facts.error.slice(0, 120)}`,
          fix: 'Check extension language-server configs / MERCURY_LSP_SERVERS JSON; /extensions reload re-inits.',
        }
      }
      if (facts.manager === 'not-started' && facts.startError !== undefined) {
        return {
          status: 'fail',
          evidence: `manager not started · last start failed: ${facts.startError.slice(0, 120)}`,
          fix: 'Check extension language-server configs / MERCURY_LSP_SERVERS JSON; the next use that needs the language servers starts the manager again.',
        }
      }
      if (facts.manager === 'not-started' || facts.manager === 'pending') {
        return {
          status: invalidEnv ? 'warn' : 'info',
          evidence: `${invalidEnv ? `${invalidEnv} · ` : ''}bridge armed · ${tsEvidence} · ${lanes} · manager ${facts.manager} (probe: builtinServers.probeBuiltinTsServer)`,
        }
      }
      const servers = facts.servers
      if (servers.length === 0) {
        return {
          status: invalidEnv ? 'warn' : 'info',
          evidence: `${invalidEnv ? `${invalidEnv} · ` : ''}no LSP server source — ${probe.reason ?? tsEvidence}; ${lanes}`,
          fix: 'Add typescript to the workspace, install clangd, provide MERCURY_LSP_SERVERS, or install an extension that contributes a language server.',
        }
      }
      const errored = servers.filter(s => s.state === 'error')
      const roster = servers
        .map(s => `${s.name} ${s.state === 'stopped' ? 'idle' : s.state}`)
        .join(' · ')
      if (errored.length > 0) {
        return {
          status: 'warn',
          evidence: `${invalidEnv ? `${invalidEnv} · ` : ''}${roster} — ${errored[0]!.name}: ${errored[0]!.error !== undefined ? startFailureCause(errored[0]!.name, errored[0]!.error).slice(0, 160) : 'error'}`,
          fix: 'Server errored; it restarts on next use up to maxRestarts. MERCURY_LSP_DEBUG=1 for sidecar stderr.',
          link: '/trace',
        }
      }
      return {
        status: invalidEnv ? 'warn' : 'ok',
        evidence: `${invalidEnv ? `${invalidEnv} · ` : ''}${roster} · ${tsEvidence} · ${lanes} · post-edit diagnostics armed (servers lazy-start on first use)`,
        link: '/trace',
      }
    },
  }
}

export function editorDoorCheck(): CheckSpec {
  return {
    id: 'editor-door',
    label: 'Editor door',
    run: async () => {
      const { installedEditorExtensions } = await import('../../../../commands/verbs/editorExtensionPackage.js')
      const installed = installedEditorExtensions()
      const evidence = [
        installed.length > 0
          ? `extension installed: ${installed.map(i => `${i.editor} ${i.version}`).join(', ')}`
          : 'extension NOT installed in any VS Code-family editor',
        'acp: mercury acp',
      ].join(' · ')
      if (installed.length > 0) return { status: 'ok' as const, evidence }
      return {
        status: 'info' as const,
        evidence,
        fix: 'mercury bridge install (installs the extension from this build), then reload the editor window; any ACP editor runs mercury acp --stdio directly.',
      }
    },
  }
}
