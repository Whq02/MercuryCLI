import {createRequire as createPackRequire} from 'node:module';
import {join as packPath} from 'node:path';
const packRequire = createPackRequire(packPath(process.env.MERCURY_LSP_MODULES, 'package.json'));

import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

var RPC_PARSE_ERROR = -32700;
var RPC_METHOD_NOT_FOUND = -32601;
var RPC_INTERNAL_ERROR = -32603;
var RPC_SERVER_NOT_INITIALIZED = -32002;
function createFrameWriter(output) {
  return (msg) => {
    const body = Buffer.from(JSON.stringify(msg), "utf8");
    output.write(`Content-Length: ${body.length}\r
\r
`);
    output.write(body);
  };
}
var MAX_HEADER_BYTES = 16 * 1024;
var MAX_BODY_BYTES = 64 * 1024 * 1024;
var HEADER_END = "\r\n\r\n";
function createFrameReader(onMessage, onProtocolError) {
  let queue = [];
  let queued = 0;
  let expected = null;
  const take = (count) => {
    const parts = [];
    let need = count;
    while (need > 0) {
      const head = queue[0];
      if (head.length <= need) {
        parts.push(head);
        queue.shift();
        need -= head.length;
      } else {
        parts.push(head.subarray(0, need));
        queue[0] = head.subarray(need);
        need = 0;
      }
    }
    queued -= count;
    return parts.length === 1 ? parts[0] : Buffer.concat(parts, count);
  };
  const refuse = (message) => {
    onProtocolError(new Error(message));
    queue = [];
    queued = 0;
  };
  return (chunk) => {
    queue.push(chunk);
    queued += chunk.length;
    for (; ; ) {
      if (expected === null) {
        const head = queue.length === 1 ? queue[0] : Buffer.concat(queue, Math.min(queued, MAX_HEADER_BYTES + HEADER_END.length));
        const headerEnd = head.indexOf(HEADER_END);
        if (headerEnd === -1 || headerEnd > MAX_HEADER_BYTES) {
          if (queued >= MAX_HEADER_BYTES + HEADER_END.length) refuse(`no end of header within ${MAX_HEADER_BYTES} bytes`);
          return;
        }
        const header = head.subarray(0, headerEnd).toString("ascii");
        const match = /content-length:\s*(\d+)/i.exec(header);
        if (!match || !match[1]) {
          refuse("missing Content-Length header");
          return;
        }
        const length = Number(match[1]);
        if (length > MAX_BODY_BYTES) {
          refuse(`Content-Length ${match[1]} is over the ${MAX_BODY_BYTES}-byte cap`);
          return;
        }
        take(headerEnd + HEADER_END.length);
        expected = length;
      }
      if (queued < expected) return;
      const body = take(expected).toString("utf8");
      expected = null;
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        onProtocolError(new Error("unparseable JSON-RPC body"));
        continue;
      }
      try {
        onMessage(parsed);
      } catch (error) {
        onProtocolError(error instanceof Error ? error : new Error(String(error)));
      }
    }
  };
}

var LONGEST_TIMER_MS = 2147483647;
var heldDelay = (delay) => delay === void 0 ? void 0 : Math.min(delay, LONGEST_TIMER_MS);
function startTimeout(callback, delay, ...args) {
  return setTimeout(callback, heldDelay(delay), ...args);
}
function stopTimeout(timeout) {
  clearTimeout(timeout);
}

var { TextDocument } = packRequire("vscode-languageserver-textdocument");
var EXT_TO_LANGUAGE = {
  ".html": "html",
  ".htm": "html",
  ".css": "css",
  ".scss": "scss",
  ".less": "less",
  ".json": "json",
  ".jsonc": "jsonc",
  ".yaml": "yaml",
  ".yml": "yaml"
};
var JSONC_BASENAME_PATTERNS = [
  /^tsconfig(\..+)?\.json$/i,
  /^jsconfig(\..+)?\.json$/i,
  /^\.eslintrc\.json$/i,
  /^\.babelrc(\.json)?$/i,
  /^\.swcrc$/i,
  /^(settings|launch|tasks|extensions|keybindings|devcontainer)\.json$/i
];
function webLanguageForUri(uri) {
  const p = uri.startsWith("file://") ? fileURLToPath(uri) : uri;
  const base = path.basename(p);
  if (JSONC_BASENAME_PATTERNS.some((re) => re.test(base))) return "jsonc";
  return EXT_TO_LANGUAGE[path.extname(p).toLowerCase()] ?? null;
}
async function schemaRequest(uri) {
  if (uri.startsWith("file://")) {
    return fsp.readFile(fileURLToPath(uri), "utf8");
  }
  return Promise.reject(
    new Error(
      `mercury-web does not fetch remote schemas (${uri.slice(0, 80)}) — downloads are never implicit; vendor the schema into the project and reference it by file path`
    )
  );
}
async function runWebLspSidecar(input, output, opts = {}) {
  const log = opts.log ?? (() => {
  });
  const css = packRequire("vscode-css-languageservice");
  const html = packRequire("vscode-html-languageservice");
  const json = packRequire("vscode-json-languageservice");
  const yaml = packRequire("yaml-language-server/lib/umd/languageservice/yamlLanguageService.js");
  const htmlService = html.getLanguageService();
  const cssService = css.getCSSLanguageService();
  const scssService = css.getSCSSLanguageService();
  const lessService = css.getLESSLanguageService();
  const jsonService = json.getLanguageService({ schemaRequestService: schemaRequest });
  const yamlService = yaml.getLanguageService(schemaRequest, {
    resolveRelativePath: (relative, resource) => pathToFileURL(path.resolve(path.dirname(fileURLToPath(resource)), relative)).toString()
  });
  yamlService.configure({ validate: true, hover: true, completion: false, format: true });
  const docs = new Map();
  let initialized = false;
  let shutdownRequested = false;
  const write = createFrameWriter(output);
  return new Promise((resolvePromise) => {
    let finished = false;
    function finish(code) {
      if (finished) return;
      finished = true;
      resolvePromise(code);
    }
    function respond(id, result) {
      write({ jsonrpc: "2.0", id, result: result ?? null });
    }
    function respondError(id, code, message) {
      write({ jsonrpc: "2.0", id, error: { code, message } });
    }
    function notify(method, params) {
      write({ jsonrpc: "2.0", method, params });
    }
    function requireDoc(uri) {
      const doc = docs.get(uri);
      if (!doc) {
        throw Object.assign(new Error(`document not open: ${uri}`), { rpcCode: RPC_INTERNAL_ERROR });
      }
      return doc;
    }
    function languageIdOf(uri) {
      const lang = webLanguageForUri(uri);
      if (!lang) {
        throw Object.assign(new Error(`not a mercury-web language: ${uri}`), { rpcCode: RPC_INTERNAL_ERROR });
      }
      return lang;
    }
    function cssServiceFor(lang) {
      return lang === "scss" ? scssService : lang === "less" ? lessService : cssService;
    }
    async function computeDiagnostics(doc) {
      const lang = languageIdOf(doc.uri);
      switch (lang) {
        case "css":
        case "scss":
        case "less": {
          const service = cssServiceFor(lang);
          const sheet = service.parseStylesheet(doc);
          return service.doValidation(doc, sheet);
        }
        case "json":
        case "jsonc": {
          const parsed = jsonService.parseJSONDocument(doc);
          return jsonService.doValidation(doc, parsed, {
            comments: lang === "jsonc" ? "ignore" : "error",
            trailingCommas: lang === "jsonc" ? "ignore" : "error"
          });
        }
        case "yaml":
          return yamlService.doValidation(doc, false);
        case "html":
          return [];
      }
    }
    const publishTimers = new Map();
    function schedulePublish(uri) {
      const existing = publishTimers.get(uri);
      if (existing) stopTimeout(existing);
      publishTimers.set(
        uri,
        startTimeout(() => {
          publishTimers.delete(uri);
          const doc = docs.get(uri);
          if (!doc) return;
          void computeDiagnostics(doc).then((diagnostics) => notify("textDocument/publishDiagnostics", { uri, diagnostics })).catch((e) => log(`publish failed for ${uri}: ${String(e)}`));
        }, 150)
      );
    }
    function formatOptionsOf(params) {
      return {
        tabSize: params.options?.tabSize ?? 2,
        insertSpaces: params.options?.insertSpaces ?? true
      };
    }
    async function formatEdits(doc, range, options) {
      const lang = languageIdOf(doc.uri);
      const fullRange = {
        start: { line: 0, character: 0 },
        end: doc.positionAt(doc.getText().length)
      };
      switch (lang) {
        case "html":
          return htmlService.format(doc, range ?? fullRange, {
            tabSize: options.tabSize,
            insertSpaces: options.insertSpaces,
            wrapLineLength: 120,
            endWithNewline: doc.getText().endsWith("\n")
          });
        case "css":
        case "scss":
        case "less":
          return cssServiceFor(lang).format(doc, range ?? fullRange, {
            tabSize: options.tabSize,
            insertSpaces: options.insertSpaces,
            insertFinalNewline: doc.getText().endsWith("\n")
          });
        case "json":
        case "jsonc":
          return jsonService.format(doc, range ?? fullRange, {
            tabSize: options.tabSize,
            insertSpaces: options.insertSpaces,
            insertFinalNewline: doc.getText().endsWith("\n")
          });
        case "yaml": {
          if (typeof yamlService.doFormat !== "function") {
            throw Object.assign(new Error("the bundled yaml service exposes no formatter"), {
              rpcCode: RPC_INTERNAL_ERROR
            });
          }
          return yamlService.doFormat(doc, {
            tabWidth: options.tabSize
          });
        }
      }
    }
    async function handleRequest(method, params) {
      if (!initialized && method !== "initialize" && method !== "shutdown") {
        throw Object.assign(new Error("server not initialized"), { rpcCode: RPC_SERVER_NOT_INITIALIZED });
      }
      switch (method) {
        case "initialize": {
          initialized = true;
          log("initialized: mercury-web (html/css/json/yaml bundled services)");
          return {
            capabilities: {
              textDocumentSync: { openClose: true, change: 1, save: { includeText: false } },
              hoverProvider: true,
              definitionProvider: true,
              referencesProvider: true,
              renameProvider: true,
              documentFormattingProvider: true,
              documentRangeFormattingProvider: true,
              documentSymbolProvider: true,
              diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false }
            },
            serverInfo: { name: "mercury-web" }
          };
        }
        case "shutdown":
          shutdownRequested = true;
          return null;
        case "textDocument/hover":
          return hoverRequest(params, { requireDoc, languageIdOf, htmlService, cssServiceFor, jsonService, yamlService });
        case "textDocument/definition":
          return definitionRequest(params, { requireDoc, languageIdOf, cssServiceFor, jsonService, yamlService });
        case "textDocument/references":
          return referencesRequest(params, { requireDoc, languageIdOf, cssServiceFor });
        case "textDocument/rename":
          return renameRequest(params, { requireDoc, languageIdOf, htmlService, cssServiceFor, yamlService });
        case "textDocument/formatting": {
          const p = params;
          const doc = requireDoc(p.textDocument.uri);
          return formatEdits(doc, void 0, formatOptionsOf(p));
        }
        case "textDocument/rangeFormatting":
          return rangeFormattingRequest(params, requireDoc, formatEdits, formatOptionsOf);
        case "textDocument/documentSymbol":
          return documentSymbolRequest(params, { requireDoc, languageIdOf, htmlService, cssServiceFor, jsonService, yamlService });
        case "textDocument/diagnostic": {
          const p = params;
          const doc = requireDoc(p.textDocument.uri);
          return { kind: "full", items: await computeDiagnostics(doc) };
        }
        default:
          throw Object.assign(new Error(`method not implemented: ${method}`), { rpcCode: RPC_METHOD_NOT_FOUND });
      }
    }
    function handleNotification(method, params) {
      switch (method) {
        case "initialized":
          return;
        case "exit":
          finish(shutdownRequested ? 0 : 1);
          return;
        case "textDocument/didOpen": {
          const p = params;
          const lang = webLanguageForUri(p.textDocument.uri);
          if (!lang) return;
          docs.set(
            p.textDocument.uri,
            TextDocument.create(p.textDocument.uri, lang, p.textDocument.version ?? 1, p.textDocument.text)
          );
          schedulePublish(p.textDocument.uri);
          return;
        }
        case "textDocument/didChange": {
          const p = params;
          const existing = docs.get(p.textDocument.uri);
          const last = p.contentChanges[p.contentChanges.length - 1];
          if (!existing || !last) return;
          docs.set(
            p.textDocument.uri,
            TextDocument.create(existing.uri, existing.languageId, p.textDocument.version ?? existing.version + 1, last.text)
          );
          schedulePublish(p.textDocument.uri);
          return;
        }
        case "textDocument/didSave":
          return;
        case "textDocument/didClose": {
          const p = params;
          docs.delete(p.textDocument.uri);
          const timer = publishTimers.get(p.textDocument.uri);
          if (timer) stopTimeout(timer);
          publishTimers.delete(p.textDocument.uri);
          return;
        }
        default:
          return;
      }
    }
    const readChunk = createFrameReader(
      (msg) => {
        if (msg.method !== void 0) {
          if (msg.id !== void 0 && msg.id !== null) {
            const id = msg.id;
            void handleRequest(msg.method, msg.params).then((result) => respond(id, result)).catch((e) => {
              const rpcCode = e.rpcCode ?? RPC_INTERNAL_ERROR;
              respondError(id, rpcCode, e instanceof Error ? e.message : String(e));
            });
          } else {
            try {
              handleNotification(msg.method, msg.params);
            } catch (e) {
              log(`notification ${msg.method} failed: ${String(e)}`);
            }
          }
        }
      },
      (err) => {
        log(`protocol error: ${err.message}`);
        write({ jsonrpc: "2.0", id: null, error: { code: RPC_PARSE_ERROR, message: err.message } });
      }
    );
    input.on("data", (chunk) => {
      try {
        readChunk(chunk);
      } catch (e) {
        log(`fatal read error: ${String(e)}`);
        finish(1);
      }
    });
    input.on("end", () => finish(0));
    input.on("close", () => finish(0));
    input.on("error", () => finish(1));
  });
}
function definitionRequest(params, { requireDoc, languageIdOf, cssServiceFor, jsonService, yamlService }) {
  const doc = requireDoc(params.textDocument.uri);
  const lang = languageIdOf(doc.uri);
  switch (lang) {
    case "css":
    case "scss":
    case "less": {
      const service = cssServiceFor(lang);
      return service.findDefinition(doc, params.position, service.parseStylesheet(doc));
    }
    case "json":
    case "jsonc":
      return jsonService.findDefinition(doc, params.position, jsonService.parseJSONDocument(doc));
    case "yaml":
      return yamlService.doDefinition(doc, params);
    default:
      return null;
  }
}
function referencesRequest(params, { requireDoc, languageIdOf, cssServiceFor }) {
  const doc = requireDoc(params.textDocument.uri);
  const lang = languageIdOf(doc.uri);
  if (!["css", "scss", "less"].includes(lang)) return null;
  const service = cssServiceFor(lang);
  return service.findReferences(doc, params.position, service.parseStylesheet(doc));
}
function renameRequest(params, { requireDoc, languageIdOf, htmlService, cssServiceFor, yamlService }) {
  const doc = requireDoc(params.textDocument.uri);
  const lang = languageIdOf(doc.uri);
  switch (lang) {
    case "html":
      return htmlService.doRename(doc, params.position, params.newName, htmlService.parseHTMLDocument(doc));
    case "css":
    case "scss":
    case "less": {
      const service = cssServiceFor(lang);
      return service.doRename(doc, params.position, params.newName, service.parseStylesheet(doc));
    }
    case "yaml":
      return yamlService.doRename(doc, params);
    default:
      return null;
  }
}
var DATA_IMAGE = /!\[[^\]]*\]\(data:[^)]*\)\s*/g;
function withoutImages(hover) {
  const value = hover?.contents?.value;
  return typeof value === "string" ? { ...hover, contents: { ...hover.contents, value: value.replace(DATA_IMAGE, "") } } : hover;
}
function hoverRequest(params, { requireDoc, languageIdOf, htmlService, cssServiceFor, jsonService, yamlService }) {
  const p = params;
  const doc = requireDoc(p.textDocument.uri);
  const lang = languageIdOf(doc.uri);
  switch (lang) {
    case "html":
      return withoutImages(htmlService.doHover(doc, p.position, htmlService.parseHTMLDocument(doc)));
    case "css":
    case "scss":
    case "less": {
      const service = cssServiceFor(lang);
      return withoutImages(service.doHover(doc, p.position, service.parseStylesheet(doc)));
    }
    case "json":
    case "jsonc":
      return jsonService.doHover(doc, p.position, jsonService.parseJSONDocument(doc));
    case "yaml":
      return yamlService.doHover(doc, p.position);
  }
}
function rangeFormattingRequest(params, requireDoc, formatEdits, formatOptionsOf) {
  const p = params;
  const doc = requireDoc(p.textDocument.uri);
  return formatEdits(doc, p.range, formatOptionsOf(p));
}
function documentSymbolRequest(params, { requireDoc, languageIdOf, htmlService, cssServiceFor, jsonService, yamlService }) {
  const p = params;
  const doc = requireDoc(p.textDocument.uri);
  const lang = languageIdOf(doc.uri);
  switch (lang) {
    case "html":
      return htmlService.findDocumentSymbols(doc, htmlService.parseHTMLDocument(doc));
    case "css":
    case "scss":
    case "less": {
      const service = cssServiceFor(lang);
      return service.findDocumentSymbols(doc, service.parseStylesheet(doc));
    }
    case "json":
    case "jsonc":
      return jsonService.findDocumentSymbols(doc, jsonService.parseJSONDocument(doc));
    case "yaml":
      return typeof yamlService.findDocumentSymbols2 === "function" ? yamlService.findDocumentSymbols2(doc) : [];
  }
}

function flagEnv(name) {
  return process.env[name];
}

async function runWebLspSidecarEntry() {
  const debug = flagEnv("MERCURY_LSP_DEBUG") === "1" || flagEnv("MERCURY_LSP_DEBUG") === "true";
  const code = await runWebLspSidecar(process.stdin, process.stdout, {
    log: debug ? (line) => process.stderr.write(`[mercury-web] ${line}
`) : void 0
  });
  process.exit(code);
}

await runWebLspSidecarEntry();
