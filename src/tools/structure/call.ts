import type { ToolCall, ToolChecks, ToolEffectOutcome, ToolUseContext } from '../kit/tool.js'
import { ownerFromToolUseContext } from '../../engine/run-owner/resolveOwner.js'
import { getCwd } from '../../platform/files/cwd.js'
import type { StructurePreview, StructureQuery, StructureTransform } from '../engines/structure/contracts.js'
import { runStructureQuery } from '../engines/structure/query.js'
import { applyPreview, buildPreview } from '../engines/structure/transform.js'
import { getPreview, getQuery, rememberQuery } from '../engines/structure/store.js'
import {
  loadTs,
  parseSource,
  resolveStructureTypescript,
} from '../engines/structure/tsFacility.js'
import { forEachQueryMatch } from '../engines/structure/query.js'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'

import type { ChangeViewData, Input, Output } from './StructureTool.js'

function changeViewFromPreview(preview: StructurePreview, state: 'proposed' | 'applied'): ChangeViewData {
  return {
    state,
    action: preview.transform.action,
    files: preview.files.map(f => ({
      file: f.file,
      hunks: f.hunks ?? [],
      ...(f.omittedHunks ? { omittedHunks: f.omittedHunks } : {}),
      changedLines: f.changedLines,
    })),
    matchCount: preview.matchCount,
    diagnostics: { planned: preview.diagnosticsPlanned.length },
    refs: [`mercury://structure/preview/${preview.id}`],
  }
}

function transformFrom(input: Input): StructureTransform | { error: string } {
  switch (input.action) {
    case 'replace':
      return input.replacement !== undefined
        ? { action: 'replace', replacement: input.replacement }
        : { error: 'replace needs replacement' }
    case 'insert-before':
    case 'insert-after':
      return input.replacement !== undefined
        ? { action: input.action, text: input.replacement }
        : { error: `${input.action} needs replacement (the inserted text — lands on its own line at the symbol boundary)` }
    case 'rename':
      return input.to ? { action: 'rename', to: input.to } : { error: 'rename needs to' }
    case 'remove':
      return { action: 'remove' }
    case 'replace-import':
      return input.newModule
        ? { action: 'replace-import', module: input.newModule }
        : { error: 'replace-import needs newModule' }
    case 'replace-callee':
      return input.to ? { action: 'replace-callee', to: input.to } : { error: 'replace-callee needs to' }
    case 'set-value':
      return input.newValue !== undefined
        ? { action: 'set-value', value: input.newValue }
        : { error: 'set-value needs newValue' }
    default:
      return { error: 'preview needs action (replace · rename · remove · replace-import · replace-callee · set-value)' }
  }
}

import { listQueries } from '../engines/structure/store.js'
import type { OwnerKey } from '../../engine/run-owner/ownerKey.js'
import { STRUCTURE_SELECTS } from '../engines/structure/contracts.js'
import { controlCharacterPathRefusal } from '../../platform/files/path.js'
import { leaseDenialForWrite } from '../../permissions/rules/filesystem.js'
import { structureEnabled } from '../engines/structure/contracts.js'
function latestQueryId(owner: OwnerKey): string | null {
  const all = listQueries(owner)
  return all.length > 0 ? all[all.length - 1]!.id : null
}

function describeQueryResult(r: NonNullable<ReturnType<typeof getQuery>>): string {
  const head =
    `${r.id}: ${r.matches.length} match(es) · parsed ${r.parsed}/${r.scanned} scanned · ${r.elapsedMs}ms` +
    `${r.truncated ? ' · TRUNCATED (narrow with files/limit)' : ''}`
  const rows = r.matches
    .slice(0, 30)
    .map(m => `  ${m.id} ${m.file}:${m.range.startLine}:${m.range.startCol} [${m.kind}] ${m.context}`)
  const failures = r.parseFailures.map(f => `  PARSE-FAIL ${f.file}: ${f.message}`)
  return [
    head,
    ...rows,
    ...(r.matches.length > 30 ? [`  … +${r.matches.length - 30} more (mercury://structure/query/${r.id})`] : []),
    ...failures,
    `record: mercury://structure/query/${r.id}`,
  ].join('\n')
}

async function runOp(
  input: Input,
  context: ToolUseContext,
): Promise<{ result: string; outcome: ToolEffectOutcome; changedPaths?: string[]; previewId?: string; changeView?: ChangeViewData }> {
  const owner = ownerFromToolUseContext(context)
  const root = getCwd()

  switch (input.op) {
    case 'query': {
      const query: StructureQuery = {
        select: input.select,
        ...(input.name !== undefined && { name: input.name }),
        ...(input.callee !== undefined && { callee: input.callee }),
        ...(input.module !== undefined && { module: input.module }),
        ...(input.value !== undefined && { value: input.value }),
        ...(input.within !== undefined && { within: input.within }),
        ...(input.files !== undefined && { files: input.files }),
        ...(input.limit !== undefined && { limit: input.limit }),
      }
      const result = runStructureQuery(root, query, {
        signal: context.abortController?.signal,
      })
      if ('state' in result) return { result: result.note, outcome: 'failed' }
      rememberQuery(owner, result)
      return {
        result: describeQueryResult(result),
        outcome: result.matches.length > 0 ? 'succeeded' : 'no-change',
      }
    }
    case 'preview': {
      const queryId = input.queryId ?? latestQueryId(owner)
      if (!queryId) return { result: 'no query recorded — op:"query" first', outcome: 'failed' }
      const queryResult = getQuery(owner, queryId)
      if (!queryResult) return { result: `no query '${queryId}' in this conversation — re-query`, outcome: 'failed' }
      const transform = transformFrom(input)
      if ('error' in transform) return { result: transform.error, outcome: 'failed' }
      const preview = buildPreview(owner, queryResult, input.matchIds, transform)
      if ('reason' in preview) return { result: `preview refused: ${preview.reason}`, outcome: 'failed' }
      const fileRows = preview.files.map(
        f =>
          `  ${f.file}: ${f.edits.length} edit(s), ~${f.changedLines} line(s)\n` +
          f.before.map((b, i) => `    - ${b}\n    + ${f.after[i] ?? ''}`).join('\n') +
          (f.edits.length > f.before.length ? `\n    … +${f.edits.length - f.before.length} more edit(s) in this file, not shown — apply writes all ${f.edits.length}` : ''),
      )
      return {
        result: [
          `${preview.id} [proposed] ${preview.transform.action} — ${preview.matchCount} match(es) · ${preview.files.length} file(s) · ~${preview.totalChangedLines} changed line(s)`,
          ...fileRows,
          `diagnostics planned post-apply: ${preview.diagnosticsPlanned.join(', ')}`,
          `NOTHING written — apply with op:"apply" previewId:"${preview.id}" (stale-safe: refuses if files change first)`,
          `record: mercury://structure/preview/${preview.id}`,
        ].join('\n'),
        outcome: 'succeeded',
        previewId: preview.id,
        changeView: changeViewFromPreview(preview, 'proposed'),
      }
    }
    case 'apply': {
      if (!input.previewId) return { result: 'apply needs previewId (sp-…)', outcome: 'failed' }
      const target = getPreview(owner, input.previewId)
      const outcome = await applyPreview(owner, input.previewId, {
        signal: context.abortController?.signal,
      })
      if (outcome.state === 'refused') {
        return { result: `apply refused [${outcome.code}]: ${outcome.reason}`, outcome: 'failed' }
      }
      const diagRows = outcome.diagnostics.map(
        d => `  ${d.ok ? 'clean' : 'FAIL '} ${d.file}${d.message ? ` — ${d.message}` : ''}`,
      )
      return {
        result: [
          `${input.previewId} APPLIED — ${outcome.changedPaths.length} file(s) written, re-read verified`,
          `post-apply parse diagnostics:`,
          ...diagRows,
          `evidence: ${outcome.evidenceRefs.join(' · ') || 'none'}${outcome.preview.note !== undefined ? ` — ${outcome.preview.note}` : ''}`,
          `record: mercury://structure/preview/${input.previewId} (receipt + transaction refs attach at the exactly-once seam)`,
        ].join('\n'),
        outcome: 'succeeded',
        changedPaths: outcome.changedPaths,
        previewId: input.previewId,
        ...(target
          ? {
              changeView: {
                ...changeViewFromPreview(target, 'applied'),
                diagnostics: {
                  clean: outcome.diagnostics.filter(d => d.ok).length,
                  failed: outcome.diagnostics.filter(d => !d.ok).length,
                },
              },
            }
          : {}),
      }
    }
    case 'explain': {
      const queryId = input.queryId ?? latestQueryId(owner)
      const queryResult = queryId ? getQuery(owner, queryId) : undefined
      if (!queryResult) return { result: 'explain needs a recorded query (op:"query" first)', outcome: 'failed' }
      const match = queryResult.matches.find(m => m.id === input.matchId)
      if (!match) return { result: `no match '${input.matchId ?? ''}' in ${queryResult.id}`, outcome: 'failed' }
      const resolution = resolveStructureTypescript(queryResult.root)
      if (resolution.state === 'unavailable') return { result: resolution.note, outcome: 'failed' }
      const ts = loadTs(resolution.modulePath)
      const full = path.join(queryResult.root, match.file)
      let text: string
      try {
        text = readFileSync(full, 'utf8')
      } catch (err) {
        return { result: `${match.file}: unreadable — ${(err as Error).message}`, outcome: 'failed' }
      }
      const { sourceFile, parseErrors } = parseSource(ts, full, text)
      if (parseErrors.length > 0) {
        return { result: `${match.file}: no longer parses (${parseErrors[0]}) — re-query`, outcome: 'failed' }
      }
      let ancestry: string[] | null = null
      forEachQueryMatch(ts, sourceFile, text, match.file, queryResult.query, (m, node) => {
        if (m.id !== match.id || ancestry) return
        const chain: string[] = []
        let cur: import('typescript').Node | undefined = node
        while (cur && !ts.isSourceFile(cur)) {
          chain.unshift(ts.SyntaxKind[cur.kind]!)
          cur = cur.parent
        }
        ancestry = chain
      })
      if (!ancestry) {
        return { result: `${match.id} no longer reproduces — the file changed since the query; re-query`, outcome: 'failed' }
      }
      return {
        result: [
          `${match.id} ${match.file}:${match.range.startLine}:${match.range.startCol}`,
          `kind: ${match.kind}`,
          `ancestry: ${(ancestry as string[]).join(' → ')}`,
          `text: ${match.text.split('\n').slice(0, 6).join('\n      ')}`,
        ].join('\n'),
        outcome: 'no-change',
      }
    }
  }
}

const SELECT_LANE_EXTS = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx']

export const structureCall: ToolCall<Input, Output> = async (input, context) => {
  const startedAt = Date.now()
  let op: { result: string; outcome: ToolEffectOutcome; changedPaths?: string[]; previewId?: string; changeView?: ChangeViewData }
  try {
    op = await runOp(input, context)
  } catch (err) {
    op = { result: `${input.op} failed: ${(err as Error).message}`, outcome: 'failed' }
  }
  const output: Output = {
    op: input.op,
    result: op.result,
    outcome: op.outcome,
    ...(op.changedPaths !== undefined && { changedPaths: op.changedPaths }),
    ...(op.changeView !== undefined && { changeView: op.changeView }),
  }
  return {
    data: output,
    effect: {
      outcome: op.outcome,
      operation: `structure.${input.op}`,
      changedPaths: op.changedPaths ?? [],
      evidence: op.result.split('\n')[0]?.slice(0, 160) ?? '',
      startedAt,
      completedAt: Date.now(),
      ...(op.previewId !== undefined && { details: { previewId: op.previewId } }),
    },
  }
}

export const structureChecks = {
  async checkPermissions(input: Input, context: ToolUseContext) {
    if (input.op !== 'apply') {
      return { behavior: 'allow' as const, updatedInput: input }
    }
    const preview = input.previewId ? getPreview(ownerFromToolUseContext(context), input.previewId) : undefined
    const leased = preview === undefined ? null : leaseDenialForWrite(preview.files.map(file => path.join(preview.root, file.file)))
    if (leased !== null) return leased
    const message = `Structure apply${input.previewId ? ` ${input.previewId}` : ''} (writes the previewed multi-file transformation)`
    return { behavior: 'passthrough' as const, message, decisionReason: { type: 'other' as const, reason: message } }
  },
  async validateInput(input: Input, context: ToolUseContext) {
    for (const file of input.files ?? []) {
      const pathRefusal = controlCharacterPathRefusal(file)
      if (pathRefusal !== null) return { result: false as const, message: pathRefusal, errorCode: 1 }
    }
    if (!structureEnabled()) {
      return { result: false as const, message: 'the structural plane is disabled (MERCURY_STRUCTURE=0)', errorCode: 1 }
    }
    if (input.op === 'query' && !input.select) {
      return { result: false as const, message: `query requires select: ${STRUCTURE_SELECTS.join(' · ')}`, errorCode: 1 }
    }
    if (input.op === 'query' && input.files?.length && input.files.every(glob => {
      const extension = /(\.[A-Za-z0-9]+)$/.exec(glob)?.[1]?.toLowerCase()
      return extension !== undefined && !SELECT_LANE_EXTS.includes(extension)
    })) {
      const searchOffered = context.options.tools.some(tool => tool.name === 'AstSearch')
      return {
        result: false as const,
        message: `Structure reads only .js .jsx .mjs .cjs .ts .mts .cts .tsx files, and every files glob here ends in another extension (${input.files.join(', ')})${searchOffered ? '. For another language call AstSearch with lang; a symbol by name is its declaration: {"pattern": "def process_order($$$ARGS): $$$BODY", "lang": "python"}.' : '; this session offers no structural search for other languages.'}`,
        errorCode: 1,
      }
    }
    if (input.op === 'preview' && !input.action) {
      return { result: false as const, message: 'preview requires action: replace · rename · remove · insert-before · insert-after · replace-import · replace-callee · set-value', errorCode: 1 }
    }
    if (input.op === 'apply' && !input.previewId) {
      return { result: false as const, message: 'apply requires previewId — the sp-… id a preview returned', errorCode: 1 }
    }
    if (input.op === 'explain' && !input.matchId) {
      return { result: false as const, message: 'explain requires matchId — an sm-… id from a query result', errorCode: 1 }
    }
    return { result: true as const }
  },
} satisfies ToolChecks<Input>
