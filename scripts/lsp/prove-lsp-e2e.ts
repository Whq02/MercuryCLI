
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'

const repoRoot = path.resolve(import.meta.dir, '../..')
const fixtureRoot = path.join(repoRoot, 'scripts/lsp/fixtures/proj')
const entry = path.join(repoRoot, 'src/integrations/lsp/ts-sidecar/entry.ts')
const bun = process.env.BUN ?? `${process.env.HOME}/.bun/bin/bun`

const libPath = path.join(fixtureRoot, 'src/lib.ts')
const appPath = path.join(fixtureRoot, 'src/app.ts')
const brokenPath = path.join(fixtureRoot, 'src/broken.ts')
const libText = readFileSync(libPath, 'utf8')
const appText = readFileSync(appPath, 'utf8')
const brokenText = readFileSync(brokenPath, 'utf8')

let failures = 0
function check(name: string, ok: boolean, detail?: string): void {
  if (ok) {
    console.log(`  ok  ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function posOf(text: string, needle: string, occurrence = 0): { line: number; character: number } {
  let idx = -1
  for (let i = 0; i <= occurrence; i++) {
    idx = text.indexOf(needle, idx + 1)
    if (idx === -1) throw new Error(`fixture drift: needle '${needle}' occurrence ${occurrence} not found`)
  }
  const before = text.slice(0, idx)
  const line = (before.match(/\n/g) ?? []).length
  const lastNl = before.lastIndexOf('\n')
  return { line, character: idx - (lastNl + 1) }
}

function uriOf(p: string): string {
  return pathToFileURL(p).href
}


interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
}

class SidecarClient {
  private child: ChildProcessWithoutNullStreams
  private nextId = 1
  private pending = new Map<number, Pending>()
  private notificationWaiters: {
    method: string
    predicate: (params: unknown) => boolean
    resolve: (params: unknown) => void
  }[] = []
  readonly notifications: { method: string; params: unknown }[] = []
  exitCode: number | null = null
  private exitWaiters: ((code: number | null) => void)[] = []
  private buffer = Buffer.alloc(0)
  private expected: number | null = null
  stderr = ''

  constructor() {
    this.child = spawn(bun, ['run', entry], {
      cwd: fixtureRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, MERCURY_LSP_DEBUG: '0' },
    })
    this.child.stdout.on('data', (c: Buffer) => this.feed(c))
    this.child.stderr.on('data', (c: Buffer) => {
      this.stderr += c.toString('utf8')
    })
    this.child.on('exit', code => {
      this.exitCode = code
      for (const w of this.exitWaiters) w(code)
      this.exitWaiters = []
    })
  }

  private feed(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      if (this.expected === null) {
        const headerEnd = this.buffer.indexOf('\r\n\r\n')
        if (headerEnd === -1) return
        const header = this.buffer.subarray(0, headerEnd).toString('ascii')
        const m = /content-length:\s*(\d+)/i.exec(header)
        if (!m || !m[1]) throw new Error(`bad header: ${header}`)
        this.expected = Number(m[1])
        this.buffer = this.buffer.subarray(headerEnd + 4)
      }
      if (this.buffer.length < this.expected) return
      const body = this.buffer.subarray(0, this.expected).toString('utf8')
      this.buffer = this.buffer.subarray(this.expected)
      this.expected = null
      const msg = JSON.parse(body) as {
        id?: number
        method?: string
        params?: unknown
        result?: unknown
        error?: { code: number; message: string }
      }
      if (msg.method !== undefined) {
        this.notifications.push({ method: msg.method, params: msg.params })
        this.notificationWaiters = this.notificationWaiters.filter(w => {
          if (w.method === msg.method && w.predicate(msg.params)) {
            w.resolve(msg.params)
            return false
          }
          return true
        })
        continue
      }
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id)
        if (p) {
          this.pending.delete(msg.id)
          if (msg.error) p.reject(new Error(`rpc ${msg.error.code}: ${msg.error.message}`))
          else p.resolve(msg.result)
        }
      }
    }
  }

  private write(msg: object): void {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...msg }), 'utf8')
    this.child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`)
    this.child.stdin.write(body)
  }

  request<T>(method: string, params: unknown, timeoutMs = 30_000): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.pending.delete(id)
          reject(new Error(`request ${method} timed out after ${timeoutMs}ms`))
        },
        timeoutMs,
      )
      this.pending.set(id, {
        resolve: v => {
          clearTimeout(timer)
          resolve(v as T)
        },
        reject: e => {
          clearTimeout(timer)
          reject(e)
        },
      })
      this.write({ id, method, params })
    })
  }

  notify(method: string, params: unknown): void {
    this.write({ method, params })
  }

  waitForNotification(
    method: string,
    predicate: (params: unknown) => boolean,
    timeoutMs = 20_000,
  ): Promise<unknown> {
    const already = this.notifications.find(n => n.method === method && predicate(n.params))
    if (already) return Promise.resolve(already.params)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`notification ${method} not seen in ${timeoutMs}ms`)),
        timeoutMs,
      )
      this.notificationWaiters.push({
        method,
        predicate,
        resolve: p => {
          clearTimeout(timer)
          resolve(p)
        },
      })
    })
  }

  waitForExit(timeoutMs = 5000): Promise<number | null> {
    if (this.exitCode !== null) return Promise.resolve(this.exitCode)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`child did not exit in ${timeoutMs}ms`)),
        timeoutMs,
      )
      this.exitWaiters.push(code => {
        clearTimeout(timer)
        resolve(code)
      })
    })
  }

  kill(): void {
    try {
      this.child.kill('SIGKILL')
    } catch {
    }
  }
}

interface Loc {
  uri: string
  range: { start: { line: number; character: number }; end: { line: number; character: number } }
}

async function main(): Promise<void> {
  console.log('prove-lsp-e2e: spawning mercury-ts sidecar against the fixture project')
  const direct = spawnSync(bun, ['run', entry], {
    cwd: fixtureRoot,
    encoding: 'utf8',
    timeout: 30_000,
    input: [
      { id: 1, method: 'initialize', params: { processId: process.pid, rootUri: uriOf(fixtureRoot), capabilities: {} } },
      { id: 2, method: 'shutdown', params: null },
      { method: 'exit', params: null },
    ].map(message => {
      const body = JSON.stringify({ jsonrpc: '2.0', ...message })
      return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
    }).join(''),
  })
  check('entry: run directly, the sidecar starts and answers initialize', (direct.stdout ?? '').includes('"mercury-ts"'), `exit ${direct.status}, stdout ${JSON.stringify((direct.stdout ?? '').slice(0, 160))}; the self-start test at the foot of src/integrations/lsp/ts-sidecar/entry.ts must recognise the path it was run by`)
  const client = new SidecarClient()
  const overallTimer = setTimeout(() => {
    console.error('OVERALL TIMEOUT — dumping state (no full run in 120s; find the request that never answered in src/integrations/lsp/ts-sidecar/sidecar.ts handleRequest and the stderr below)')
    console.error('stderr:', client.stderr)
    client.kill()
    process.exit(1)
  }, 120_000)

  try {
    const init = await client.request<{
      capabilities: Record<string, unknown>
      serverInfo?: { name: string; version?: string }
    }>('initialize', {
      processId: process.pid,
      rootUri: uriOf(fixtureRoot),
      workspaceFolders: [{ uri: uriOf(fixtureRoot), name: 'proj' }],
      initializationOptions: {},
      capabilities: {},
    })
    client.notify('initialized', {})
    check('initialize: serverInfo.name === mercury-ts', init.serverInfo?.name === 'mercury-ts', 'the initialize reply in src/integrations/lsp/ts-sidecar/sidecar.ts must carry serverInfo.name mercury-ts')
    const caps = init.capabilities
    check(
      'initialize: rename+codeAction+diagnostic+callHierarchy capabilities',
      !!caps.renameProvider &&
        !!caps.codeActionProvider &&
        !!caps.diagnosticProvider &&
        caps.callHierarchyProvider === true &&
        caps.definitionProvider === true &&
        caps.referencesProvider === true &&
        caps.workspaceSymbolProvider === true,
      JSON.stringify(Object.keys(caps)) + '; add the missing provider to the initialize capabilities in src/integrations/lsp/ts-sidecar/sidecar.ts',
    )

    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(appPath), languageId: 'typescript', version: 1, text: appText },
    })

    const useMakeGreeting = posOf(appText, 'makeGreeting(n)')
    const defs = await client.request<Loc[]>('textDocument/definition', {
      textDocument: { uri: uriOf(appPath) },
      position: useMakeGreeting,
    })
    const libDefLine = posOf(libText, 'export function makeGreeting').line
    check(
      'definition: makeGreeting resolves to lib.ts at the defining line',
      defs.length >= 1 &&
        defs.some(d => d.uri === uriOf(libPath) && d.range.start.line === libDefLine),
      JSON.stringify(defs) + '; fix definitionRequest in src/integrations/lsp/ts-sidecar/sidecar/requests/navigation.ts',
    )

    const refPos = posOf(libText, 'makeGreeting')
    const refs = await client.request<Loc[]>('textDocument/references', {
      textDocument: { uri: uriOf(libPath) },
      position: refPos,
      context: { includeDeclaration: true },
    })
    const refFiles = new Set(refs.map(r => r.uri))
    check(
      'references: ≥4 across both files',
      refs.length >= 4 && refFiles.has(uriOf(libPath)) && refFiles.has(uriOf(appPath)),
      `count=${refs.length} files=${[...refFiles].join(',')}; fix referencesRequest in src/integrations/lsp/ts-sidecar/sidecar/requests/navigation.ts`,
    )

    const symbols = await client.request<{ name: string; children?: unknown[] }[]>(
      'textDocument/documentSymbol',
      { textDocument: { uri: uriOf(libPath) } },
    )
    const symbolNames = symbols.map(s => s.name)
    check(
      'documentSymbol: Greeting + makeGreeting + shoutGreeting',
      ['Greeting', 'makeGreeting', 'shoutGreeting'].every(n => symbolNames.includes(n)),
      symbolNames.join(',') + '; fix documentSymbolRequest in src/integrations/lsp/ts-sidecar/sidecar/requests/navigation.ts',
    )

    const wsSymbols = await client.request<{ name: string; location: Loc }[]>(
      'workspace/symbol',
      { query: 'Greeting' },
    )
    check(
      'workspace/symbol: finds Greeting-family symbols',
      wsSymbols.length >= 2 && wsSymbols.some(s => s.name === 'Greeting'),
      `count=${wsSymbols.length}; fix workspaceSymbolRequest in src/integrations/lsp/ts-sidecar/sidecar/requests/navigation.ts`,
    )

    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(brokenPath), languageId: 'typescript', version: 1, text: brokenText },
    })
    const pushed = (await client.waitForNotification(
      'textDocument/publishDiagnostics',
      p => (p as { uri?: string }).uri === uriOf(brokenPath),
    )) as { diagnostics: { code?: number | string; message: string }[] }
    check(
      'push diagnostics: TS2322 arrives for broken.ts',
      pushed.diagnostics.some(d => Number(d.code) === 2322),
      JSON.stringify(pushed.diagnostics.map(d => d.code)) + '; fix the publishDiagnostics push and computeDiagnostics in src/integrations/lsp/ts-sidecar/sidecar.ts',
    )
    const pulled = await client.request<{ kind: string; items: { code?: number | string }[] }>(
      'textDocument/diagnostic',
      { textDocument: { uri: uriOf(brokenPath) } },
    )
    check(
      'pull diagnostics: full report with TS2322 + unused-import 6133',
      pulled.kind === 'full' &&
        pulled.items.some(d => Number(d.code) === 2322) &&
        pulled.items.some(d => Number(d.code) === 6133),
      JSON.stringify(pulled.items.map(d => d.code)) + '; fix diagnosticRequest in src/integrations/lsp/ts-sidecar/sidecar/requests/diagnostic.ts',
    )

    const shoutDef = posOf(libText, 'shoutGreeting')
    const prep = await client.request<{ placeholder?: string } | null>(
      'textDocument/prepareRename',
      { textDocument: { uri: uriOf(libPath) }, position: shoutDef },
    )
    check('prepareRename: placeholder is shoutGreeting', prep?.placeholder === 'shoutGreeting', 'got ' + JSON.stringify(prep) + '; fix prepareRenameRequest in src/integrations/lsp/ts-sidecar/sidecar/requests/rename.ts')
    const renameEdit = await client.request<{
      changes: Record<string, { newText: string }[]>
    }>('textDocument/rename', {
      textDocument: { uri: uriOf(libPath) },
      position: shoutDef,
      newName: 'bellowGreeting',
    })
    const renameFiles = Object.keys(renameEdit.changes)
    const renameEditCount = Object.values(renameEdit.changes).reduce((n, e) => n + e.length, 0)
    check(
      'rename: 4 edits across lib.ts + app.ts (def + import + 2 calls)',
      renameFiles.length === 2 && renameEditCount === 4 &&
        Object.values(renameEdit.changes)
          .flat()
          .every(e => e.newText === 'bellowGreeting'),
      `files=${renameFiles.length} edits=${renameEditCount}; fix renameRequest in src/integrations/lsp/ts-sidecar/sidecar/requests/rename.ts`,
    )

    const importPos = posOf(brokenText, 'makeGreeting')
    const sixOneThreeThree = pulled.items.filter(d => Number(d.code) === 6133)
    const actions = await client.request<{ title: string; kind?: string; edit?: { changes?: Record<string, unknown[]> } }[]>(
      'textDocument/codeAction',
      {
        textDocument: { uri: uriOf(brokenPath) },
        range: { start: importPos, end: importPos },
        context: { diagnostics: sixOneThreeThree },
      },
    )
    check(
      'codeActions: ≥1 quickfix with a literal edit for the unused import',
      actions.length >= 1 &&
        actions.some(a => a.edit && Object.keys(a.edit.changes ?? {}).length > 0),
      JSON.stringify(actions.map(a => a.title)) + '; fix codeActionRequest in src/integrations/lsp/ts-sidecar/sidecar/requests/codeActions.ts',
    )

    const hover = await client.request<{ contents: { value: string } } | null>(
      'textDocument/hover',
      { textDocument: { uri: uriOf(appPath) }, position: useMakeGreeting },
    )
    check(
      'hover: signature names makeGreeting',
      !!hover && hover.contents.value.includes('makeGreeting'),
      'got ' + JSON.stringify(hover) + '; fix hoverRequest in src/integrations/lsp/ts-sidecar/sidecar/requests/navigation.ts',
    )

    const prepItems = await client.request<
      { name: string; uri: string; selectionRange: { start: { line: number; character: number } } }[]
    >('textDocument/prepareCallHierarchy', {
      textDocument: { uri: uriOf(libPath) },
      position: refPos,
    })
    check('prepareCallHierarchy: item is makeGreeting', prepItems.length >= 1 && prepItems[0]!.name === 'makeGreeting', 'got ' + JSON.stringify(prepItems.map(i => i.name)) + '; fix prepareCallHierarchyRequest in src/integrations/lsp/ts-sidecar/sidecar/requests/callHierarchy.ts')
    const incoming = await client.request<{ from: { name: string } }[]>(
      'callHierarchy/incomingCalls',
      { item: prepItems[0] },
    )
    const callers = incoming.map(c => c.from.name)
    check(
      'incomingCalls: greetCrew and greetOne call makeGreeting',
      callers.includes('greetCrew') && callers.includes('greetOne'),
      callers.join(',') + '; fix incomingCallsRequest in src/integrations/lsp/ts-sidecar/sidecar/requests/callHierarchy.ts',
    )

    check(
      'initialize: typeDefinition + fileOperations.willRename capabilities (slice 2)',
      caps.typeDefinitionProvider === true &&
        !!(caps.workspace as { fileOperations?: { willRename?: unknown } } | undefined)
          ?.fileOperations?.willRename,
      'add typeDefinitionProvider and workspace.fileOperations.willRename to the initialize capabilities in src/integrations/lsp/ts-sidecar/sidecar.ts',
    )
    const gUse = posOf(appText, 'shoutGreeting(g)')
    const typeDefs = await client.request<Loc[]>('textDocument/typeDefinition', {
      textDocument: { uri: uriOf(appPath) },
      position: { line: gUse.line, character: gUse.character + 'shoutGreeting('.length },
    })
    const greetingLine = posOf(libText, 'export interface Greeting').line
    check(
      'typeDefinition: g resolves to interface Greeting in lib.ts',
      typeDefs.length >= 1 &&
        typeDefs.some(d => d.uri === uriOf(libPath) && d.range.start.line === greetingLine),
      JSON.stringify(typeDefs) + '; fix typeDefinitionRequest in src/integrations/lsp/ts-sidecar/sidecar/requests/navigation.ts',
    )

    const willRename = await client.request<{
      changes?: Record<string, { newText: string }[]>
    }>('workspace/willRenameFiles', {
      files: [
        {
          oldUri: uriOf(libPath),
          newUri: uriOf(path.join(fixtureRoot, 'src/core/lib.ts')),
        },
      ],
    })
    const appEdits = willRename?.changes?.[uriOf(appPath)] ?? []
    check(
      'willRenameFiles: app.ts import edit points at the new path',
      appEdits.length >= 1 && appEdits.some(e => e.newText.includes('core/lib')),
      JSON.stringify(willRename) + '; fix willRenameFilesRequest in src/integrations/lsp/ts-sidecar/sidecar/requests/rename.ts',
    )

    for (const newline of ['\n', '\r\n', '\r']) {
      client.notify('textDocument/didChange', { textDocument: { uri: uriOf(appPath), version: 2 }, contentChanges: [{ text: 'const boundaryValue = 1;' + newline + 'boundaryValue' + newline }] })
      const pastEnd = await client.request('textDocument/hover', { textDocument: { uri: uriOf(appPath) }, position: { line: 0, character: 999 } })
      check('an overlong column stays on its line ' + JSON.stringify(newline), pastEnd === null, JSON.stringify(pastEnd) + '; a hover at a column past the end of its line must return null, so clamp the position to that line in the sidecar position conversion under src/integrations/lsp/ts-sidecar/sidecar')
    }

    const { navTreeToSymbols } = await import('../../src/integrations/lsp/ts-sidecar/sidecar/convert.ts')
    const endings = ['\n', '\r\n', '\r']
    let wide = ''
    const declared: { text: string; kind: string; kindModifiers: string; spans: { start: number; length: number }[]; nameSpan: { start: number; length: number } }[] = []
    const placedAt: { line: number; character: number }[] = []
    for (let i = 0; i < 4_000; i++) {
      const lead = i % 400 === 7 ? '/* 名前😀 */ ' : ''
      const declaration = `export const s${i}: number = ${i}`
      const start = wide.length + lead.length
      declared.push({ text: `s${i}`, kind: 'const', kindModifiers: 'export', spans: [{ start, length: declaration.length }], nameSpan: { start: start + 13, length: `s${i}`.length } })
      placedAt.push({ line: i, character: lead.length + 13 })
      wide += lead + declaration + endings[i % 3]
    }
    const began = performance.now()
    const converted = navTreeToSymbols(wide, declared as never)
    const tookMs = performance.now() - began
    const misplaced = converted.findIndex((symbol, i) => symbol.selectionRange.start.line !== placedAt[i]?.line || symbol.selectionRange.start.character !== placedAt[i]?.character)
    check('documentSymbol: 4,000 declarations over \\n, \\r\\n and \\r, some after CJK and an emoji, each at its line and UTF-16 column', converted.length === 4_000 && misplaced === -1, `${converted.length} symbols; first misplaced ${misplaced} ${JSON.stringify(converted[misplaced]?.selectionRange)}; fix the position conversion in src/integrations/lsp/ts-sidecar/sidecar/lsp.ts`)
    check(`documentSymbol: the 4,000 are placed in one pass over the text (${tookMs.toFixed(1)} ms, under 200 ms)`, tookMs < 200, 'navTreeToSymbols in src/integrations/lsp/ts-sidecar/sidecar/convert.ts must find the line starts once per text (linesOf in src/integrations/lsp/ts-sidecar/sidecar/lsp.ts), not twice per symbol')

    await client.request('shutdown', null, 5000)
    client.notify('exit', null)
    const code = await client.waitForExit()
    check('shutdown/exit: child exits 0', code === 0, `code=${code}; the sidecar must exit 0 after shutdown then exit (src/integrations/lsp/ts-sidecar/sidecar.ts)`)
  } catch (e) {
    failures++
    console.error(`  FAIL (exception): ${e instanceof Error ? e.message : String(e)}`)
    console.error('  sidecar stderr:', client.stderr.slice(0, 2000))
  } finally {
    clearTimeout(overallTimer)
    client.kill()
  }

  if (failures > 0) {
    console.error(`prove-lsp-e2e: RED (${failures} failing)`)
    process.exit(1)
  }
  console.log('prove-lsp-e2e: GREEN')
}

await main()
