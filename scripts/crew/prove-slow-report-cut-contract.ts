#!/usr/bin/env bun
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { handoffTurn, type FixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const WHERE =
  'single cut primitive in src/platform/text/cutOutput.ts; crewmate report & envelope in src/engine/tasks/local-agent/crewmateTask.ts, src/crew/agent-results/normalize.ts, src/crew/agent-results/summaryRoom.ts; background shell in src/engine/tasks/local-shell/shellTask.ts; foreground shell & persisted previews in src/tools/shell/BashTool.ts, src/engine/tool-dispatch/toolResultStorage.ts; MCP in src/integrations/mcp/client/results.ts; Monitor in src/tools/monitor/MonitorTool.ts & watchMailbox.ts; Read in src/tools/read/call/windowText.ts; CrewBoard in src/crew/board/'

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

type Block = { type?: string; text?: string; tool_use_id?: string; content?: unknown }
const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? (content as Block[]).map(b => (b.type === 'text' ? String(b.text ?? '') : '')).join('\n')
      : ''

function lastLeadMessages(api: FixtureApi, marker: string): Array<{ role?: string; content?: unknown }> {
  const req = api.messageRequests().filter(r => !r.path.includes('count_tokens') && (r.raw ?? '').includes(marker)).at(-1)
  return ((req?.body as { messages?: Array<{ role?: string; content?: unknown }> } | undefined)?.messages) ?? []
}

function allUserTexts(messages: Array<{ role?: string; content?: unknown }>): string[] {
  return messages.filter(m => m.role === 'user').map(m => textOf(m.content))
}

function toolResultMap(messages: Array<{ role?: string; content?: unknown }>): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of messages) {
    if (!Array.isArray(m.content)) continue
    for (const b of m.content as Block[]) {
      if (b.type === 'tool_result' && b.tool_use_id) out.set(b.tool_use_id, textOf(b.content))
    }
  }
  return out
}

function hasBalancedFences(text: string): boolean {
  let open = false
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) open = !open
  }
  return !open
}

function parseReadCall(text: string): { file_path: string; offset?: number; limit?: number; lossless?: boolean } | null {
  const m = /Read\(file_path: "([^"]+)"(?:, offset: (\d+))?(?:, limit: (\d+))?(?:, lossless: (true))?\)/.exec(text)
  if (!m) return null
  return {
    file_path: m[1]!,
    ...(m[2] !== undefined ? { offset: Number(m[2]) } : {}),
    ...(m[3] !== undefined ? { limit: Number(m[3]) } : {}),
    ...(m[4] === 'true' ? { lossless: true } : {}),
  }
}

function makeReport(targetChars: number, summaryPara: string): string {
  const head = `## Summary\n\n${summaryPara}\n\n## Details\n\n`
  const codeBlock =
    '```ts\nexport function verifyBoundary(input: string, limit: number): string {\n  const lines = input.split("\\n")\n  return lines.slice(0, limit).join("\\n")\n}\n```\n\n'
  const parts: string[] = [head]
  let len = head.length
  let i = 1
  while (len + 95 < targetChars) {
    if (i % 12 === 0 && len + codeBlock.length + 40 < targetChars) {
      parts.push(codeBlock)
      len += codeBlock.length
    } else {
      const line = `- Item ${String(i).padStart(4, '0')}: inspected src/missing_part_${i}.ts:${i * 3} and verified threshold handling.\n`
      parts.push(line)
      len += line.length
    }
    i++
  }
  if (len < targetChars) parts.push(`- Final item: end marker ${'x'.repeat(Math.max(0, targetChars - len - 28))}\n`)
  return parts.join('')
}

const work = realpathSync(mkdtempSync(join(tmpdir(), 'report-cut-contract-')))

async function testShellAndReadAndMonitor(): Promise<void> {
  console.log('\n── shell (bg + fg success + fg fail), Monitor, and Read per-line clip ──')
  const longCmd = `echo "start"; ${Array.from({ length: 80 }, (_, i) => `echo "segment_${String(i).padStart(2, '0')}_padding_text"`).join(' && ')}; echo "end"`
  const longLineFile = join(work, 'longline.txt')
  const wholeEdges = ['-\u0301x', '\x1b[m', '\x1b]8;;u\x07label\x1b]8;;\x07']
  const prefix = 'x'.repeat(1998)
  const open = '\x1b]8;;u\x07'
  const close = '\x1b]8;;\x07'
  const label = 'y'.repeat(2001)
  const linked = `${open}first\n${label}${close}\n${open}${label}\nlast${close}`
  writeFileSync(longLineFile, `prefix_${'token '.repeat(580)}TAIL_LOSSLESS_MARKER\n${wholeEdges.map(edge => prefix + edge).join('\n')}\n${linked}\n`)
  const previewFile = join(work, 'preview.txt')
  const linkedPreview = `${open}first\n${'x'.repeat(401)}${close}${`\n${'p'.repeat(357)}`.repeat(10)}`
  const numbersAndAnchor = Array.from({ length: 12 }, (_, i) => `${i + 1}\t`).join('') + '\n(anchor: fa:000000000000)'
  writeFileSync(previewFile, linkedPreview.slice(0, -numbersAndAnchor.length))

  const readBg50k: ScriptedTurn = { kind: 'tool_use', id: 'read-bg-50k', name: 'Read', input: { file_path: '' }, whenSaid: 'STEP_READ_BG_50K' }
  const readFgFail: ScriptedTurn = { kind: 'tool_use', id: 'read-fg-fail', name: 'Read', input: { file_path: '' }, whenSaid: 'STEP_READ_FG_FAIL' }
  const readMon: ScriptedTurn = { kind: 'tool_use', id: 'read-mon', name: 'Read', input: { file_path: '' }, whenSaid: 'STEP_READ_MON' }
  const readLossless: ScriptedTurn = { kind: 'tool_use', id: 'read-lossless', name: 'Read', input: { file_path: '' }, whenSaid: 'STEP_READ_LOSSLESS' }

  const turns: ScriptedTurn[] = [
    { kind: 'tool_use', id: 'bg-10', name: 'Bash', input: { command: 'seq 1 10', description: 'ten lines', run_in_background: true }, whenSaid: 'STEP_BG_10' },
    { kind: 'text', text: 'bg-10 launched', whenBody: 'bg-10' },
    { kind: 'tool_use', id: 'bg-50k', name: 'Bash', input: { command: 'seq 1 50000', description: 'fifty thousand lines', run_in_background: true }, whenSaid: 'STEP_BG_50K' },
    { kind: 'text', text: 'bg-50k launched', whenBody: 'bg-50k' },
    { kind: 'tool_use', id: 'bg-longcmd', name: 'Bash', input: { command: longCmd, run_in_background: true }, whenSaid: 'STEP_BG_LONGCMD' },
    { kind: 'text', text: 'bg-longcmd launched', whenBody: 'bg-longcmd' },
    { kind: 'tool_use', id: 'fg-over30k', name: 'Bash', input: { command: 'seq -f "fg-row-%05g-payload-data-for-preview-check" 1 1000', description: 'fg over 30k' }, whenSaid: 'STEP_FG_OVER30K' },
    { kind: 'text', text: 'fg-over30k done', whenBody: 'fg-over30k' },
    { kind: 'tool_use', id: 'fg-space', name: 'Bash', input: { command: `printf '%s \\n%s' ${'x'.repeat(247)} ${'x'.repeat(264)}`, max_output_chars: 512 }, whenSaid: 'STEP_FG_SPACE' },
    { kind: 'text', text: 'fg-space done', whenBody: 'fg-space' },
    { kind: 'tool_use', id: 'fg-fence', name: 'Bash', input: { command: `printf '%s' '~~~${'x'.repeat(510)}'`, max_output_chars: 512 }, whenSaid: 'STEP_FG_FENCE' },
    { kind: 'text', text: 'fg-fence done', whenBody: 'fg-fence' },
    { kind: 'tool_use', id: 'fg-link', name: 'Bash', input: { command: `printf '\\033]8;;u\\007%s\\033]8;;\\007' ${'x'.repeat(500)}`, max_output_chars: 512 }, whenSaid: 'STEP_FG_LINK' },
    { kind: 'text', text: 'fg-link done', whenBody: 'fg-link' },
    { kind: 'stream', blocks: [], gapMs: 0, whenSaid: 'STEP_TAIL', tools: [513, 514].map(cap => ({
      id: `tail-${cap}`, name: 'Bash', input: { command: `printf '%s\\n%s' ${'x'.repeat(346)}😃${'x'.repeat(83)} ${'x'.repeat(83)}`, max_output_chars: cap },
    })) },
    { kind: 'text', text: 'tail done', whenBody: 'tail-514' },
    { kind: 'tool_use', id: 'fg-fail', name: 'Bash', input: { command: 'seq -f "err-row-%05g-failure-trace-payload-data" 1 400 >&2; exit 1', description: 'fg fail' }, whenSaid: 'STEP_FG_FAIL' },
    { kind: 'text', text: 'fg-fail done', whenBody: 'fg-fail' },
    { kind: 'tool_use', id: 'mon-60', name: 'Monitor', input: { description: 'burst60', command: 'seq -f "mon-row-%03g" 1 60', timeout_ms: 10000 }, whenSaid: 'STEP_MON' },
    { kind: 'text', text: 'mon armed', whenBody: 'mon-60' },
    { kind: 'tool_use', id: 'mon-limit', name: 'Monitor', input: { description: 'brief watch', command: 'sleep 5', timeout_ms: 1150 }, whenSaid: 'STEP_WATCH_LIMIT' },
    { kind: 'text', text: 'watch armed', whenBody: 'mon-limit' },
    { kind: 'tool_use', id: 'eval-preview', name: 'Eval', input: { language: 'js', code: `console.log((await tool.Read(${JSON.stringify({ file_path: previewFile })})).length)` }, whenSaid: 'STEP_PREVIEW' },
    { kind: 'text', text: 'preview done', whenBody: 'eval-preview' },
    { kind: 'tool_use', id: 'rd-long', name: 'Read', input: { file_path: longLineFile }, whenSaid: 'STEP_RD_LONG' },
    { kind: 'text', text: 'rd-long done', whenBody: 'rd-long' },
    readBg50k,
    { kind: 'text', text: 'read-bg-50k done', whenBody: 'read-bg-50k' },
    readFgFail,
    { kind: 'text', text: 'read-fg-fail done', whenBody: 'read-fg-fail' },
    readMon,
    { kind: 'text', text: 'read-mon done', whenBody: 'read-mon' },
    readLossless,
    { kind: 'text', text: 'read-lossless done', whenBody: 'read-lossless' },
    { kind: 'text', text: 'ack', whenBody: '<monitor ' },
    { kind: 'text', text: 'ack', whenBody: '<task-notification>' },
    handoffTurn(),
  ]

  await withFixtureRunner(
    turns,
    async (runner, api) => {
      const doStep = async (prompt: string) => {
        const before = runner.rows.filter(r => r.type === 'outcome' && r.parent_call_id === undefined).length
        await runner.prompt(prompt)
        await runner.waitFor(prompt, () => runner.rows.filter(r => r.type === 'outcome' && r.parent_call_id === undefined).length > before, 30_000)
      }
      await doStep('STEP_BG_10')
      await new Promise(r => setTimeout(r, 1200))
      await doStep('STEP_BG_50K')
      await new Promise(r => setTimeout(r, 1500))
      await doStep('STEP_BG_LONGCMD')
      await new Promise(r => setTimeout(r, 1200))
      await doStep('STEP_FG_OVER30K')
      await doStep('STEP_FG_SPACE')
      await doStep('STEP_FG_FENCE')
      await doStep('STEP_FG_LINK')
      await doStep('STEP_TAIL')
      await doStep('STEP_FG_FAIL')
      await doStep('STEP_MON')
      await doStep('STEP_WATCH_LIMIT')
      await new Promise(r => setTimeout(r, 2000))
      await doStep('STEP_PREVIEW')
      await doStep('STEP_RD_LONG')

      const msgs = lastLeadMessages(api, 'STEP_BG_10')
      const userTexts = allUserTexts(msgs)
      const results = toolResultMap(msgs)
      const notices = userTexts.flatMap(t => [...t.matchAll(/<task-notification>[\s\S]*?<\/task-notification>/g)].map(m => m[0]))

      const bg10Notice = notices.find(n => n.includes('ten lines')) ?? ''
      const bg10Out = /<output>\n([\s\S]*?)\n<\/output>/.exec(bg10Notice)?.[1] ?? ''
      check('bg shell 10 lines arrives complete inline with exit code 0', bg10Out.includes('1\n2\n') && bg10Out.includes('\n10') && bg10Notice.includes('<exit-code>0</exit-code>'), bg10Notice)

      const bg50kNotice = notices.find(n => n.includes('fifty thousand lines')) ?? ''
      const bg50kOut = /<output>\n([\s\S]*?)\n<\/output>/.exec(bg50kNotice)?.[1] ?? ''
      const bg50kRead = parseReadCall(bg50kOut)
      check('bg shell 50k lines delivers <=4,000-char tail-weighted inline excerpt with canonical marker and runnable Read(offset, limit)', bg50kOut.length > 0 && bg50kOut.length <= 4_100 && bg50kOut.includes('50000') && bg50kOut.includes('[… ') && bg50kRead !== null && bg50kRead.offset !== undefined && bg50kRead.limit !== undefined, bg50kNotice.slice(0, 500))

      const bgLongNotice = notices.find(n => n.includes('segment_00_padding_text')) ?? ''
      const bgLongCmd = /<command>([\s\S]*?)<\/command>/.exec(bgLongNotice)?.[1] ?? ''
      const bgLongSummary = /<summary>([\s\S]*?)<\/summary>/.exec(bgLongNotice)?.[1] ?? ''
      check('bg shell 2,700-char command is clipped once (~200 chars) and never repeated in <summary>', bgLongCmd.length > 0 && bgLongCmd.length <= 260 && bgLongCmd.includes('[… ') && !bgLongSummary.includes('segment_00'), `cmd=${bgLongCmd.length} summary=${bgLongSummary}`)

      const fg30k = results.get('fg-over30k') ?? ''
      check('fg shell >30k returns <persisted-output> with ~4,000-char tail-weighted preview and runnable Read call', fg30k.startsWith('<persisted-output>') && fg30k.length >= 2_500 && fg30k.length <= 4_600 && fg30k.includes('fg-row-01000') && parseReadCall(fg30k) !== null, `len=${fg30k.length} head=${fg30k.slice(0, 300)}`)

      const spaced = results.get('fg-space') ?? ''
      const shown = spaced.match(/x/g)?.length ?? 0
      check('the shell cut counts just the source shown on either side of the notice', shown > 0 && spaced.includes(`[… ${513 - shown} chars omitted (${shown} of 513 shown)]`), spaced)
      const fenced = results.get('fg-fence') ?? ''
      check('the shell fits both ends, fences and the cut notice inside 512 characters', fenced.startsWith('~~~x') && fenced.endsWith('x') && fenced.includes('[… ') && fenced.length <= 512, `len=${fenced.length} ${fenced.slice(0, 80)}`)
      const wide = results.get('fg-link') ?? ''
      const kept = wide.match(/x/g)?.length ?? 0
      check('the shell keeps both plain ends of a linked label across the block cut', wide.startsWith('x') && wide.includes(`[… ${513 - kept} chars omitted (${kept} of 513 shown)]\nx`), wide)
      const tail = `${'x'.repeat(83)}\n${'x'.repeat(83)}`
      const excerpts = [513, 514].map(cap => results.get(`tail-${cap}`) ?? '')
      check('a shell budget one larger keeps the same tail when its edge falls inside an emoji', excerpts.every(text => text.includes('omitted') && text.endsWith(tail)), excerpts.map(text => text.split('\n')[1]).join(' | '))

      const fgFail = results.get('fg-fail') ?? ''
      const fgFailRead = parseReadCall(fgFail)
      check('fg shell failure (>10k stderr) saves full output to disk with bounded preview and runnable Read call', fgFail.includes('Full output saved to:') && fgFail.includes('[… ') && fgFail.length <= 4_800 && fgFailRead !== null, `len=${fgFail.length} head=${fgFail.slice(0, 300)}`)

      const monBlock = userTexts.map(t => /<monitor[\s\S]*?<\/monitor>/.exec(t)?.[0]).find(Boolean) ?? ''
      const monRead = parseReadCall(monBlock)
      check('Monitor 60-line burst states unlisted line count in canonical marker with runnable Read(offset, limit)', monBlock.includes('mon-row-040') && monBlock.includes('[… 20 lines omitted') && monRead !== null && monRead.offset === 41, monBlock.slice(-300))
      const expiry = userTexts.filter(text => text.includes('brief watch')).map(text => /expired after [^\n]+/.exec(text)?.[0]).find(Boolean) ?? ''
      check('Monitor states the exact watch limit in its expiry notice', expiry.startsWith('expired after 1.15s with 0 events'), expiry)

      const rdLong = results.get('rd-long') ?? ''
      const losslessRead = parseReadCall(rdLong)
      check('Read per-line 2,000-char clip names exact lossless Read(offset, limit: 1, lossless: true)', rdLong.includes('[… ') && losslessRead !== null && losslessRead.lossless === true && losslessRead.offset === 1 && losslessRead.limit === 1, rdLong.slice(-260))
      const shortLines = rdLong.split('\n')
      check('Read keeps combining marks and terminal codes whole at the line limit', shortLines[1]?.startsWith(`2\t${prefix} [… `) === true && shortLines[2]?.startsWith(`3\t${prefix} [… `) === true, shortLines.map(line => line.slice(1990, 2050)).join(' | '))
      check('Read keeps plain label text at both ends of a link crossing the line limit', !rdLong.includes('\x1b') && rdLong.includes(`4\t${prefix}la [… `) && rdLong.includes(`5\tfirst [… ${open.length} chars omitted`) && rdLong.includes(`8\tlast [… ${close.length} chars omitted`) && shortLines.slice(4, 8).every((line, i) => parseReadCall(line)?.offset === 5 + i), shortLines.slice(3, 8).map(line => line.slice(0, 45)).join(' | '))
      const nested = String(runner.rows.find(row => row.type === 'tool_result' && row.parent_call_id === 'eval-preview')?.output ?? '')
      check('a nested 4,000-character Read fits its line notices and linked label inside the preview', results.get('eval-preview')?.startsWith('4000') === true && nested.includes('first') && nested.includes('omitted') && nested.length <= 4000, `cell=${results.get('eval-preview')} preview=${nested.length} ${nested.slice(0, 90)}`)

      if (bg50kRead) {
        readBg50k.input = bg50kRead
        await doStep('STEP_READ_BG_50K')
      }
      if (fgFailRead) {
        readFgFail.input = { file_path: fgFailRead.file_path }
        await doStep('STEP_READ_FG_FAIL')
      }
      if (monRead) {
        readMon.input = monRead
        await doStep('STEP_READ_MON')
      }
      if (losslessRead) {
        readLossless.input = losslessRead
        await doStep('STEP_READ_LOSSLESS')
      }

      const afterReads = toolResultMap(lastLeadMessages(api, 'STEP_BG_10'))
      const bg50kReadOut = afterReads.get('read-bg-50k') ?? ''
      check('bg shell 50k stated Read call succeeds without FileTooLargeError and returns omitted middle lines', !bg50kReadOut.includes('exceeds the maximum allowed size') && bg50kReadOut.length > 100, bg50kReadOut.slice(0, 260))

      const fgFailReadOut = afterReads.get('read-fg-fail') ?? ''
      check('fg shell failure saved file keeps all 400 stderr lines (zero bytes lost)', fgFailReadOut.includes('err-row-00001') && fgFailReadOut.includes('err-row-00200') && fgFailReadOut.includes('err-row-00400'), fgFailReadOut.slice(0, 260))

      const monReadOut = afterReads.get('read-mon') ?? ''
      check('Monitor stated Read call returns the previously dropped lines 41-60', monReadOut.includes('mon-row-041') && monReadOut.includes('mon-row-055') && monReadOut.includes('mon-row-060'), monReadOut.slice(0, 260))

      const losslessOut = afterReads.get('read-lossless') ?? ''
      check('Read lossless call returns the entire 3,500-char line including its tail marker', losslessOut.includes('TAIL_LOSSLESS_MARKER'), losslessOut.slice(-200))
    },
    { argv: ['--allowed-tools', 'Bash', 'Monitor', 'Read', 'Eval'], cwd: work },
  )
}

async function testCrewmateAndBoardAndMcp(): Promise<void> {
  console.log('\n── crewmate (whole + cut + envelope + checks), CrewBoard 16k cap, and MCP ──')
  const checkScript = join(work, 'check.sh')
  writeFileSync(checkScript, '#!/bin/sh\necho "checks passed"\nexit 0\n')
  chmodSync(checkScript, 0o755)

  const summaryPara =
    'Audited all truncation paths across shell, crewmates, monitor, MCP, Read, WebFetch, and CrewBoard. Replaced ad-hoc cuts with one shared primitive and verified every retrieval call.'
  const longFinding =
    'src/crew/agent-results/normalize.ts previously sliced every finding at 500 characters mid-word with a bare ellipsis and zero pointer to the full structured field, which cut file paths, line numbers, and reproduction commands right in the middle of an identifier while the parent had no hint that Inspect mercury://agent/<id>/findings holds the complete untruncated finding array — and this long finding sentence tests that the boundary cut falls cleanly on a word boundary and names the exact Inspect call returning all 620+ characters intact.'
  const wholeReport = makeReport(2_000, summaryPara)
  const cutReport = makeReport(20_000, summaryPara)
  const longBoardPost = `@main ${Array.from({ length: 340 }, (_, i) => `Board-row-${String(i + 1).padStart(3, '0')}: detailed status update for the 16k crew board delivery contract check.`).join('\n')}`

  const serverPath = join(work, 'big-mcp-server.mjs')
  writeFileSync(
    serverPath,
    `import readline from 'node:readline'
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', line => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'bigmcp', version: '1.0.0' } } }) + '\\n')
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'big_dump', description: 'returns 176k chars', inputSchema: { type: 'object', properties: {} } }] } }) + '\\n')
  } else if (msg.method === 'tools/call') {
    const body = Array.from({ length: 2000 }, (_, i) => \`mcp-row-\${String(i+1).padStart(4,'0')}: \${'alpha beta gamma delta epsilon zeta '.repeat(2)}\`).join('\\n')
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: body }] } }) + '\\n')
  }
})
`,
  )
  const mcpJson = JSON.stringify({ mcpServers: { bigmcp: { command: 'node', args: [serverPath] } } })

  const inspectReport: ScriptedTurn = { kind: 'tool_use', id: 'inspect-report', name: 'Inspect', input: { ref: '' }, whenSaid: 'STEP_INSPECT_REPORT' }
  const inspectFindings: ScriptedTurn = { kind: 'tool_use', id: 'inspect-findings', name: 'Inspect', input: { ref: '' }, whenSaid: 'STEP_INSPECT_FINDINGS' }
  const readBoardFull: ScriptedTurn = { kind: 'tool_use', id: 'read-board-full', name: 'CrewBoard', input: { op: 'read', since: 0 }, whenSaid: 'STEP_READ_BOARD_FULL' }

  const turns: ScriptedTurn[] = [
    { kind: 'tool_use', id: 'launch-whole', name: 'Crewmate', input: { description: 'whole-seat', prompt: 'BRIEF_WHOLE', crewmate_type: 'mercury-crew', run_in_background: true }, whenSaid: 'STEP_WHOLE' },
    { kind: 'text', text: 'done whole', whenBody: 'so-whole' },
    {
      kind: 'stream',
      blocks: [{ type: 'text', deltas: [wholeReport] }],
      gapMs: 0,
      tools: [
        {
          id: 'so-whole',
          name: 'StructuredOutput',
          input: {
            outcome: 'done',
            summary: summaryPara,
            findings: [longFinding],
            unresolved: [],
            checks: ['bash ./check.sh (0 errors)'],
            recommendedNextAction: 'None.',
          },
        },
      ],
      whenBody: 'chk-whole',
    },
    { kind: 'tool_use', id: 'chk-whole', name: 'Bash', input: { command: 'bash ./check.sh', description: 'run check script' }, whenSaid: 'BRIEF_WHOLE' },

    { kind: 'tool_use', id: 'launch-cut', name: 'Crewmate', input: { description: 'cut-seat', prompt: 'BRIEF_CUT', crewmate_type: 'mercury-crew', run_in_background: true }, whenSaid: 'STEP_CUT' },
    { kind: 'text', text: 'done cut', whenBody: 'so-cut' },
    {
      kind: 'stream',
      blocks: [{ type: 'text', deltas: [cutReport] }],
      gapMs: 0,
      tools: [
        {
          id: 'so-cut',
          name: 'StructuredOutput',
          input: {
            outcome: 'done',
            summary: summaryPara,
            findings: [longFinding],
            unresolved: [],
            checks: ['bash ./check.sh (0 errors)'],
            recommendedNextAction: 'Review the cut report.',
          },
        },
      ],
      whenBody: 'chk-cut',
    },
    { kind: 'tool_use', id: 'chk-cut', name: 'Bash', input: { command: 'bash ./check.sh', description: 'run check script' }, whenSaid: 'BRIEF_CUT' },

    { kind: 'tool_use', id: 'launch-poster', name: 'Crewmate', input: { name: 'poster', description: 'board poster', prompt: 'BRIEF_POSTER', crewmate_type: 'mercury-crew', run_in_background: true }, whenSaid: 'STEP_POSTER' },
    { kind: 'text', text: 'posted long board message', whenBody: 'cb-post-long' },
    { kind: 'tool_use', id: 'cb-post-long', name: 'CrewBoard', input: { op: 'post', kind: 'result', text: longBoardPost, about: '20k board post test' }, whenSaid: 'BRIEF_POSTER' },

    { kind: 'tool_use', id: 'call-mcp', name: 'mcp__bigmcp__big_dump', input: {}, whenSaid: 'STEP_MCP' },
    { kind: 'text', text: 'mcp ok', whenBody: 'call-mcp' },

    inspectReport,
    { kind: 'text', text: 'inspected report', whenBody: 'inspect-report' },
    inspectFindings,
    { kind: 'text', text: 'inspected findings', whenBody: 'inspect-findings' },
    readBoardFull,
    { kind: 'text', text: 'read board full', whenBody: 'read-board-full' },

    { kind: 'text', text: 'launched whole', whenBody: 'launch-whole' },
    { kind: 'text', text: 'launched cut', whenBody: 'launch-cut' },
    { kind: 'text', text: 'launched poster', whenBody: 'launch-poster' },
    { kind: 'text', text: 'ack', whenBody: 'crew-board-event:' },
    { kind: 'text', text: 'ack', whenBody: '<task-notification>' },
    handoffTurn(),
  ]

  await withFixtureRunner(
    turns,
    async (runner, api) => {
      const doStep = async (prompt: string) => {
        const before = runner.rows.filter(r => r.type === 'outcome' && r.parent_call_id === undefined).length
        await runner.prompt(prompt)
        await runner.waitFor(prompt, () => runner.rows.filter(r => r.type === 'outcome' && r.parent_call_id === undefined).length > before, 30_000)
      }
      const launchAndWait = async (prompt: string) => {
        const beforeEnded = runner.rows.filter(r => r.type === 'task' && r.state === 'ended').length
        await runner.prompt(prompt)
        await runner.waitFor(`${prompt} ended`, () => runner.rows.filter(r => r.type === 'task' && r.state === 'ended').length > beforeEnded, 60_000)
        await new Promise(r => setTimeout(r, 1200))
      }

      await launchAndWait('STEP_WHOLE')
      await launchAndWait('STEP_CUT')
      await launchAndWait('STEP_POSTER')
      await doStep('STEP_MCP')

      const msgs = lastLeadMessages(api, 'STEP_WHOLE')
      const userTexts = allUserTexts(msgs)
      const results = toolResultMap(msgs)
      const notices = userTexts.flatMap(t => [...t.matchAll(/<task-notification>[\s\S]*?<\/task-notification>/g)].map(m => m[0]))

      const wholeNotice = notices.find(n => n.includes('whole-seat')) ?? ''
      const wholeEnv = /<envelope[\s\S]*?<\/envelope>/.exec(wholeNotice)?.[0] ?? ''
      check('whole crewmate report omits duplicated summary: and findings: from <envelope>', wholeNotice.includes(summaryPara) && !/^summary:/m.test(wholeEnv) && !/^findings:/m.test(wholeEnv), wholeEnv)
      check('crewmate checks matching reconciles declared check with trailing notes to :observed', wholeEnv.includes('bash ./check.sh (0 errors):observed') && !wholeEnv.includes(':declared, no record'), wholeEnv)
      check('crewmate envelope drops unresolved cited_source lines', !wholeEnv.includes('unresolved: no such file'), wholeEnv)

      const cutNotice = notices.find(n => n.includes('cut-seat')) ?? ''
      const cutResult = /<result>([\s\S]*?)<\/result>/.exec(cutNotice)?.[1] ?? ''
      const cutEnv = /<envelope[\s\S]*?<\/envelope>/.exec(cutNotice)?.[0] ?? ''
      const reportRef = /full report: Inspect\(ref: "(mercury:\/\/agent\/[\w-]+\?child=report)"\)/.exec(cutResult)?.[1]
      const findingsRef = /full findings: Inspect\(ref: "(mercury:\/\/agent\/[\w-]+\/findings)"\)/.exec(cutEnv)?.[1]
      check('cut 20k crewmate report fits <=16,000 chars, preserves balanced code fences, and names Inspect ?child=report (not output-file)', cutResult.length <= 16_000 && hasBalancedFences(cutResult) && reportRef !== undefined && !cutResult.includes('output file named above'), `len=${cutResult.length} ref=${String(reportRef)}`)
      check('cut crewmate envelope carries summary: and findings: with Inspect /findings pointer (no bare ellipsis)', /^summary:/m.test(cutEnv) && /^findings:/m.test(cutEnv) && findingsRef !== undefined && !cutEnv.includes('… ·'), cutEnv)

      const posterReceipt = api
        .messageRequests()
        .filter(r => !r.path.includes('count_tokens') && (r.raw ?? '').includes('cb-post-long'))
        .map(r => (r.raw ?? ''))
        .find(raw => raw.includes('readers receive the first 16,000'))
      check('CrewBoard poster receipt warns poster when post >16,000 chars and names the read pointer', posterReceipt !== undefined, 'poster receipt missing 16,000-char notice')

      const boardDelivery = userTexts.find(t => t.includes('20k board post test') && t.includes('Board-row-001')) ?? ''
      const boardPtr = /CrewBoard\(op: "read", since: (\d+), snapshot: (\d+)\)/.exec(boardDelivery)
      check('CrewBoard boundary delivery cuts 20k post at <=16,000 chars on a clean line boundary with exact CrewBoard read call', boardDelivery.includes('[… ') && !boardDelivery.includes('Board-row-340') && boardPtr !== null, `len=${boardDelivery.length} ptr=${String(boardPtr?.[0])}`)

      const mcpRes = results.get('call-mcp') ?? ''
      const mcpSavedPath = /Full output saved to: ([^\s\n]+)/.exec(mcpRes)?.[1] ?? ''
      const mcpPreviewBody = /Preview \([^\n]+\):\n([\s\S]*?)\n<\/persisted-output>/.exec(mcpRes)?.[1] ?? ''
      const mcpWholeOnDisk = mcpSavedPath ? readFileSync(mcpSavedPath, 'utf8') : ''
      check('MCP large result is not called Error:, shows ~4,000-char <persisted-output> preview, and saves whole 174 KB plain-text output even with MERCURY_MCP_LARGE_OUTPUT_FILES=0', !mcpRes.startsWith('Error:') && mcpRes.startsWith('<persisted-output>') && mcpPreviewBody.length >= 2_500 && mcpPreviewBody.length <= 4_100 && mcpPreviewBody.includes('mcp-row-2000') && mcpWholeOnDisk.includes('mcp-row-0001') && mcpWholeOnDisk.includes('mcp-row-2000') && !mcpWholeOnDisk.includes('[Output truncated:'), `previewLen=${mcpPreviewBody.length} totalLen=${mcpRes.length} diskLen=${mcpWholeOnDisk.length} head=${mcpRes.slice(0, 200)}`)

      if (reportRef) {
        inspectReport.input = { ref: reportRef }
        await doStep('STEP_INSPECT_REPORT')
      }
      if (findingsRef) {
        inspectFindings.input = { ref: findingsRef }
        await doStep('STEP_INSPECT_FINDINGS')
      }
      if (boardPtr) {
        readBoardFull.input = { op: 'read', since: Number(boardPtr[1]), snapshot: Number(boardPtr[2]) }
        await doStep('STEP_READ_BOARD_FULL')
      }

      const afterPulls = toolResultMap(lastLeadMessages(api, 'STEP_WHOLE'))
      check('Inspect on stated report ref returns complete 20k crewmate report', (afterPulls.get('inspect-report') ?? '').includes(cutReport), `len=${(afterPulls.get('inspect-report') ?? '').length}`)
      check('Inspect on stated findings ref returns complete untruncated 620+ char finding', (afterPulls.get('inspect-findings') ?? '').includes(longFinding), (afterPulls.get('inspect-findings') ?? '').slice(0, 260))
      check('CrewBoard read call from boundary pointer returns complete 20k post', (afterPulls.get('read-board-full') ?? '').includes('Board-row-340'), `len=${(afterPulls.get('read-board-full') ?? '').length}`)
    },
    {
      argv: ['--mcp', mcpJson, '--allowed-tools', 'Crewmate', 'CrewBoard', 'Bash', 'Read', 'Inspect', 'mcp__bigmcp__big_dump'],
      cwd: work,
      env: { MERCURY_MCP_LARGE_OUTPUT_FILES: '0' },
    },
  )
}

try {
  await testShellAndReadAndMonitor()
  await testCrewmateAndBoardAndMcp()
} catch (error) {
  check('report cut contract proof ran to completion', false, String(error))
} finally {
  removeScratch(work)
}
console.log(`\nreport cut contract: ${checks} checks, ${failures} failed`)
process.exit(failures ? 1 : 0)
