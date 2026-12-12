import type { Diagnostic, Program } from 'typescript'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { startTimeout, stopTimeout } from '../../../../platform/async/timers.js'
import { passedOver } from '../../../../platform/errors/passedOver.js'
import { type LspDiagnostic, diagnosticSeverityOf, spanToRange, toUri } from './lsp.js'
import type { Project, SidecarState } from './state.js'
import type { CompilerDoor } from './workspaceCompiler.js'

const DIAGNOSTIC_CAP_PER_FILE = 200

const PUBLISH_DELAY_MS = 150

export interface DiagnosticsDesk {
  of(file: string): LspDiagnostic[] | Promise<LspDiagnostic[]>
  batch(files: string[]): (LspDiagnostic[] | null)[]
  schedulePublish(file: string): void
  stop(): void
}

function listedByConfig(state: SidecarState, norm: string): boolean {
  const nearest = state.configuredProjectFor(norm)
  if (!nearest) return false
  const referred = (): Project[] => (nearest.listing?.references ?? []).flatMap(ref => state.loadConfiguredProject(ref) ?? [])
  const listed = (): boolean => nearest.fileNames.has(norm) || (nearest.listing?.references ?? []).some(ref => state.loadConfiguredProject(ref)?.fileNames.has(norm) === true)
  if (listed()) return true
  let changedAt: number
  try {
    const stat = fs.statSync(norm)
    changedAt = Math.max(stat.ctimeMs, stat.birthtimeMs)
  } catch (error) {
    passedOver(error)
    return false
  }
  nearest.listing?.relistAfter(changedAt)
  for (const project of referred()) {
    const inside = path.relative(project.rootDir, norm)
    if (inside !== '' && !inside.startsWith('..') && !path.isAbsolute(inside)) project.listing?.relistAfter(changedAt)
  }
  return listed()
}

export function openDiagnosticsDesk(state: SidecarState, door: CompilerDoor | undefined, notify: (method: string, params: unknown) => void, log: (line: string) => void): DiagnosticsDesk {
  const pendingPublishes = new Map<string, ReturnType<typeof setTimeout>>()
  let stopped = false

  function compute(norm: string): LspDiagnostic[] {
    const project = state.projectFor(norm)
    return format(state.textOf(norm) ?? '', [
      ...project.service.getSyntacticDiagnostics(norm),
      ...project.service.getSemanticDiagnostics(norm),
    ])
  }

  function format(text: string, all: readonly Diagnostic[]): LspDiagnostic[] {
    const out: LspDiagnostic[] = []
    for (const d of all.slice(0, DIAGNOSTIC_CAP_PER_FILE)) {
      const start = d.start ?? 0
      const length = d.length ?? 0
      out.push({
        range: spanToRange(text, start, length),
        severity: diagnosticSeverityOf(state.ts, d.category),
        code: d.code,
        source: 'mercury-ts',
        message: state.ts.flattenDiagnosticMessageText(d.messageText, '\n'),
      })
    }
    return out
  }

  function of(file: string): LspDiagnostic[] | Promise<LspDiagnostic[]> {
    const norm = state.normalize(file)
    if (!door || !listedByConfig(state, norm)) return compute(norm)
    return door.pull(norm).then(
      items => items?.slice(0, DIAGNOSTIC_CAP_PER_FILE) ?? (stopped ? [] : compute(norm)),
      error => {
        log(`the workspace's compiler failed on ${norm}: ${String(error)}`)
        return compute(norm)
      },
    )
  }

  return {
    of,
    batch(files) {
      if (door) return []
      state.refreshDiskVersions()
      const programs = new Map<Project, Program | undefined>()
      return files.map(file => {
        const norm = state.normalize(file)
        const project = state.configuredProjectFor(norm)
        if (!project?.fileNames.has(norm)) return null
        if (!programs.has(project)) programs.set(project, project.service.getProgram())
        const program = programs.get(project)
        const source = program?.getSourceFile(norm)
        if (!program || !source || source.text !== state.textOf(norm) || source.text.length > 10_000_000) return null
        const options = program.getCompilerOptions()
        return format(source.text, [
          ...program.getSyntacticDiagnostics(source),
          ...program.getSemanticDiagnostics(source),
          ...((options.declaration ?? options.composite) ? program.getDeclarationDiagnostics(source) : []),
        ])
      })
    },
    schedulePublish(file) {
      const norm = state.normalize(file)
      const existing = pendingPublishes.get(norm)
      if (existing) stopTimeout(existing)
      pendingPublishes.set(
        norm,
        startTimeout(() => {
          pendingPublishes.delete(norm)
          const publish = (diagnostics: LspDiagnostic[]): void => notify('textDocument/publishDiagnostics', { uri: toUri(norm), diagnostics })
          const failed = (e: unknown): void => log(`publishDiagnostics failed for ${norm}: ${String(e)}`)
          try {
            const answer = of(norm)
            if (Array.isArray(answer)) publish(answer)
            else answer.then(publish).catch(failed)
          } catch (e) {
            failed(e)
          }
        }, PUBLISH_DELAY_MS),
      )
    },
    stop() {
      stopped = true
      for (const timer of pendingPublishes.values()) stopTimeout(timer)
      door?.stop()
    },
  }
}
