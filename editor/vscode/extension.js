const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const vscode = require('vscode')

const PROGRAM = process.platform === 'win32' ? 'quickls.exe' : 'quickls'
const STARTS = 5
const WINDOW_MS = 180000

let server = null

function program() {
  const folders = vscode.workspace.isTrusted ? vscode.workspace.workspaceFolders ?? [] : []
  const own = folders.map(folder => path.join(folder.uri.fsPath, '.mercury', 'bin', PROGRAM)).find(place => fs.existsSync(place))
  return own ?? fs.readFileSync(path.join(__dirname, 'server.txt'), 'utf8')
}

function ours(document) {
  return document.languageId === 'quicksilver' && document.uri.scheme === 'file'
}

function range(at) {
  return new vscode.Range(at.start.line, at.start.character, at.end.line, at.end.character)
}

class Server {
  constructor(log, marks) {
    this.log = log
    this.marks = marks
    this.starts = []
    this.stopped = false
    this.start()
  }

  start() {
    const command = program()
    this.starts = [...this.starts.filter(at => Date.now() - at < WINDOW_MS), Date.now()]
    this.next = 0
    this.waiting = new Map()
    this.input = Buffer.alloc(0)
    this.ready = false
    this.marks.clear()
    const child = spawn(command, [], { stdio: 'pipe', windowsHide: true })
    this.child = child
    child.stdin.on('error', () => {})
    child.stderr.on('data', text => this.log.append(String(text)))
    child.stdout.on('data', bytes => this.read(bytes))
    child.on('error', error => {
      this.starts.length = STARTS
      this.ended(child, error.code === 'ENOENT' ? `${command} is not there. Run quickls --install again` : `${command} cannot start: ${error.message}`)
    })
    child.on('close', code => this.ended(child, `${command} ended with code ${code}`))
    const folders = (vscode.workspace.workspaceFolders ?? []).map(folder => ({ uri: String(folder.uri), name: folder.name }))
    this.ask('initialize', { processId: process.pid, rootUri: folders[0]?.uri ?? null, workspaceFolders: folders, capabilities: {} }).then(() => {
      this.ready = true
      this.tell('initialized', {})
      vscode.workspace.textDocuments.forEach(document => this.open(document))
    }, () => {})
  }

  ended(child, why) {
    if (this.child !== child) return
    this.child = null
    this.ready = false
    for (const { reject } of this.waiting.values()) reject(new Error(why))
    if (this.stopped) return
    this.log.appendLine(why)
    if (this.starts.length < STARTS) {
      setTimeout(() => this.stopped || this.start(), 500)
      return
    }
    this.marks.clear()
    vscode.window.showErrorMessage(`Quicksilver: ${why}.`, 'Start It Again').then(choice => choice && restart())
  }

  stop() {
    this.stopped = true
    const child = this.child
    if (!child) return
    this.ask('shutdown', null).then(() => this.tell('exit', null), () => {})
    setTimeout(() => child.kill(), 2000).unref()
  }

  send(message) {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }))
    this.child?.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]))
  }

  tell(method, params) {
    this.send({ method, params })
  }

  ask(method, params) {
    if (!this.child) return Promise.reject(new Error('quickls does not run'))
    const id = ++this.next
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.send({ id, method, params })
    })
  }

  read(bytes) {
    this.input = Buffer.concat([this.input, bytes])
    while (true) {
      const end = this.input.indexOf('\r\n\r\n')
      if (end < 0) return
      const size = Number(/content-length: *(\d+)/i.exec(this.input.toString('latin1', 0, end))?.[1] ?? 0)
      if (this.input.length < end + 4 + size) return
      const message = JSON.parse(this.input.toString('utf8', end + 4, end + 4 + size))
      this.input = this.input.subarray(end + 4 + size)
      this.take(message)
    }
  }

  take(message) {
    if (message.method === 'textDocument/publishDiagnostics' && !this.stopped) {
      this.marks.set(vscode.Uri.parse(message.params.uri), message.params.diagnostics.map(each => {
        const mark = new vscode.Diagnostic(range(each.range), each.message, vscode.DiagnosticSeverity.Error)
        mark.source = each.source
        return mark
      }))
      return
    }
    if (message.method === 'window/logMessage') this.log.appendLine(message.params.message)
    if (message.method === 'window/showMessage') vscode.window.showWarningMessage(message.params.message)
    const asked = this.waiting.get(message.id)
    this.waiting.delete(message.id)
    if (message.error) asked?.reject(new Error(message.error.message))
    else asked?.resolve(message.result)
  }

  open(document) {
    if (!this.ready || !ours(document)) return
    this.tell('textDocument/didOpen', { textDocument: { uri: String(document.uri), languageId: document.languageId, version: document.version, text: document.getText() } })
  }

  change({ document, contentChanges }) {
    if (!this.ready || !ours(document) || contentChanges.length === 0) return
    this.tell('textDocument/didChange', { textDocument: { uri: String(document.uri), version: document.version }, contentChanges: contentChanges.map(({ range: { start, end }, text }) => ({ range: { start, end }, text })) })
  }

  close(document) {
    if (!this.ready || !ours(document)) return
    this.tell('textDocument/didClose', { textDocument: { uri: String(document.uri) } })
  }

  about(method, document, position) {
    return this.ask(method, { textDocument: { uri: String(document.uri) }, position }).catch(() => null)
  }
}

function restart() {
  const { log, marks } = server
  server.stop()
  server = new Server(log, marks)
}

exports.activate = context => {
  const log = vscode.window.createOutputChannel('Quicksilver')
  const marks = vscode.languages.createDiagnosticCollection('quickls')
  const files = vscode.workspace.createFileSystemWatcher('**/*.qk')
  const changed = uri => server.ready && server.tell('workspace/didChangeWatchedFiles', { changes: [{ uri: String(uri), type: 2 }] })
  const here = { language: 'quicksilver', scheme: 'file' }
  server = new Server(log, marks)
  context.subscriptions.push(
    log, marks, files,
    files.onDidCreate(changed), files.onDidChange(changed), files.onDidDelete(changed),
    vscode.workspace.onDidOpenTextDocument(document => server.open(document)),
    vscode.workspace.onDidChangeTextDocument(event => server.change(event)),
    vscode.workspace.onDidCloseTextDocument(document => server.close(document)),
    vscode.workspace.onDidGrantWorkspaceTrust(restart),
    vscode.commands.registerCommand('quicksilver.restart', restart),
    vscode.languages.registerDefinitionProvider(here, {
      async provideDefinition(document, position) {
        const found = await server.about('textDocument/definition', document, position)
        return found && new vscode.Location(vscode.Uri.parse(found.uri), range(found.range))
      }
    }),
    vscode.languages.registerHoverProvider(here, {
      async provideHover(document, position) {
        const found = await server.about('textDocument/hover', document, position)
        return found && new vscode.Hover(new vscode.MarkdownString(found.contents.value), range(found.range))
      }
    })
  )
}

exports.deactivate = () => server?.stop()
