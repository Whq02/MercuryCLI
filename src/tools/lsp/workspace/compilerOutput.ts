import { parse } from 'jsonc-parser'
import stripAnsi from 'strip-ansi'
import { z } from 'zod/v4'
import type { LspWireDiagnostic } from '../mercury-ops/shared.js'
import type { ProjectCheck } from './checkPlans.js'

type Finding = { file: string; item: LspWireDiagnostic }
const cargoMessage = z.object({
  reason: z.literal('compiler-message'),
  message: z.object({ message: z.string(), level: z.enum(['error', 'warning']), code: z.object({ code: z.string() }).nullish(),
    spans: z.array(z.object({ file_name: z.string(), line_start: z.number(), column_start: z.number(), is_primary: z.boolean() })) }),
})
const pyrightOutput = z.object({
  generalDiagnostics: z.array(z.object({
    file: z.string(), message: z.string(), severity: z.string(), rule: z.string().optional(),
    range: z.object({ start: z.object({ line: z.number(), character: z.number() }) }).optional(),
  })),
})

function finding(file: string, line: number, column: number, source: string, code: string, level: string, message: string): Finding {
  const start = { line: Math.max(0, line - 1), character: Math.max(0, column - 1) }
  return { file, item: { range: { start, end: start }, source, code, message, severity: level === 'warning' ? 2 : level === 'information' ? 3 : 1 } }
}

export function compilerFindings(source: ProjectCheck['source'], output: string): { rows: Finding[]; incomplete?: string } {
  const rows: Finding[] = []
  const text = stripAnsi(output)
  if (source === 'pyright') {
    const response = pyrightOutput.safeParse(parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)))
    if (!response.success) return { rows, incomplete: 'Pyright did not return a complete JSON report.' }
    for (const diagnostic of response.data.generalDiagnostics) {
      const start = diagnostic.range?.start
      rows.push(finding(diagnostic.file || 'pyrightconfig.json', (start?.line ?? 0) + 1, (start?.character ?? 0) + 1, 'Pyright', diagnostic.rule ?? diagnostic.severity, diagnostic.severity, diagnostic.message))
    }
    return { rows }
  }
  for (const line of text.split(/\r?\n/)) {
    if (source === 'tsc') {
      const match = /^(?:(.+)\((\d+),(\d+)\): )?(error|warning) (TS\d+): (.+)$/.exec(line)
      if (match) rows.push(finding(match[1] ?? 'tsconfig.json', Number(match[2] ?? 1), Number(match[3] ?? 1), 'tsc', match[5]!, match[4]!, match[6]!))
    } else if (source === 'cargo') {
      if (!line.startsWith('{')) continue
      const parsed = cargoMessage.safeParse(parse(line))
      if (!parsed.success) continue
      const { message } = parsed.data
      const at = message.spans.find(span => span.is_primary) ?? message.spans[0]
      if (at) rows.push(finding(at.file_name, at.line_start, at.column_start, 'rustc', message.code?.code ?? message.level, message.level, message.message))
    } else if (source === 'go build' || source === 'go vet') {
      const match = /^(?:vet: )?(.+?\.go):(\d+)(?::(\d+))?:\s+(.+)$/.exec(line)
      if (match) rows.push(finding(match[1]!, Number(match[2]), Number(match[3] ?? 1), 'go', source.slice(3), 'error', match[4]!))
    } else {
      const gcc = /^(.+?):(\d+)(?::(\d+))?:\s+(?:fatal )?(error|warning):\s+(.+)$/.exec(line)
      const msvc = /^(.+?)\((\d+)(?:,(\d+))?\)\s*:\s+(?:fatal )?(error|warning) ([A-Z]+\d+):\s+(.+)$/.exec(line)
      if (gcc) rows.push(finding(gcc[1]!, Number(gcc[2]), Number(gcc[3] ?? 1), 'cmake', /\[(-W[^\]]+)\]$/.exec(gcc[5]!)?.[1] ?? 'build', gcc[4]!, gcc[5]!))
      else if (msvc) rows.push(finding(msvc[1]!, Number(msvc[2]), Number(msvc[3] ?? 1), 'msvc', msvc[5]!, msvc[4]!, msvc[6]!))
    }
  }
  return { rows }
}
