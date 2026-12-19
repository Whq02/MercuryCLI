import { createRequire as createModuleRequire } from "node:module";
import { join as joinPath } from "node:path";
import { pathToFileURL as packUrl } from "node:url";
const packRequire = createModuleRequire(packUrl(joinPath(process.env.MERCURY_LSP_MODULES, "package.json")));
var EXIT_ACTIONS = Symbol.for("mercury.syncExitActions");
function arm() {
  const actions = new Set;
  process.once("exit", (code) => {
    const leaving = [...actions];
    actions.clear();
    let firstFailure;
    for (const { action } of leaving) {
      try {
        action(code);
      } catch (error) {
        firstFailure ??= { error };
      }
    }
    if (firstFailure)
      throw firstFailure.error;
  });
  return actions;
}
function registerSyncExit(action) {
  const actions = process[EXIT_ACTIONS] ??= arm();
  const registration = { action };
  actions.add(registration);
  return () => {
    actions.delete(registration);
  };
}

import { fork } from "node:child_process";
import { once } from "node:events";
import { parentPort, Worker, workerData } from "node:worker_threads";

var LONGEST_TIMER_MS = 2147483647;
var heldDelay = (delay) => delay === undefined ? undefined : Math.min(delay, LONGEST_TIMER_MS);
function startTimeout(callback, delay, ...args) {
  return setTimeout(callback, heldDelay(delay), ...args);
}
function stopTimeout(timeout) {
  clearTimeout(timeout);
}

function languageServerEnv() {
  return process.env;
}

import * as fs5 from "node:fs";
import * as path7 from "node:path";
import { createRequire as createRequire2 } from "node:module";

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
var HEADER_END = `\r
\r
`;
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
    for (;; ) {
      if (expected === null) {
        const head = queue.length === 1 ? queue[0] : Buffer.concat(queue, Math.min(queued, MAX_HEADER_BYTES + HEADER_END.length));
        const headerEnd = head.indexOf(HEADER_END);
        if (headerEnd === -1 || headerEnd > MAX_HEADER_BYTES) {
          if (queued >= MAX_HEADER_BYTES + HEADER_END.length)
            refuse(`no end of header within ${MAX_HEADER_BYTES} bytes`);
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
      if (queued < expected)
        return;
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

import { fileURLToPath, pathToFileURL } from "node:url";
function lineStartsOf(text) {
  const starts = [0];
  for (let i = 0;i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 10)
      starts.push(i + 1);
    else if (ch === 13) {
      if (text.charCodeAt(i + 1) === 10)
        i++;
      starts.push(i + 1);
    }
  }
  return starts;
}
function linesOf(text) {
  const starts = lineStartsOf(text);
  const positionAt = (offset) => {
    const clamped = Math.max(0, Math.min(offset, text.length));
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if ((starts[mid] ?? 0) <= clamped)
        lo = mid;
      else
        hi = mid - 1;
    }
    return { line: lo, character: clamped - (starts[lo] ?? 0) };
  };
  return {
    offsetAt(pos) {
      if (pos.line >= starts.length)
        return text.length;
      const lineStart = starts[pos.line] ?? text.length;
      let lineEnd = pos.line + 1 < starts.length ? starts[pos.line + 1] ?? text.length : text.length;
      while (lineEnd > lineStart && (text[lineEnd - 1] === `
` || text[lineEnd - 1] === "\r"))
        lineEnd--;
      return Math.min(lineStart + Math.max(0, pos.character), lineEnd);
    },
    positionAt,
    spanToRange: (start, length) => ({ start: positionAt(start), end: positionAt(start + length) })
  };
}
function offsetAt(text, pos) {
  return linesOf(text).offsetAt(pos);
}
function positionAt(text, offset) {
  return linesOf(text).positionAt(offset);
}
function spanToRange(text, start, length) {
  return linesOf(text).spanToRange(start, length);
}
function toUri(file) {
  return pathToFileURL(file).href;
}
function fromUri(uri) {
  return uri.startsWith("file://") ? fileURLToPath(uri) : uri;
}
function symbolKindOf(kind) {
  switch (kind) {
    case "module":
      return 2;
    case "class":
    case "local class":
    case "type":
      return 5;
    case "method":
      return 6;
    case "property":
    case "getter":
    case "setter":
      return 7;
    case "constructor":
      return 9;
    case "enum":
      return 10;
    case "interface":
      return 11;
    case "function":
    case "local function":
      return 12;
    case "var":
    case "let":
    case "local var":
    case "alias":
    case "parameter":
      return 13;
    case "const":
      return 14;
    case "enum member":
      return 22;
    case "type parameter":
      return 26;
    default:
      return 13;
  }
}
function diagnosticSeverityOf(ts, cat) {
  switch (cat) {
    case ts.DiagnosticCategory.Error:
      return 1;
    case ts.DiagnosticCategory.Warning:
      return 2;
    case ts.DiagnosticCategory.Message:
      return 3;
    default:
      return 4;
  }
}

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getHeapStatistics } from "node:v8";

function held() {
  const door = held;
  return door.state ??= { count: 0, last: undefined, sink: undefined, telling: false };
}
function passedOver(error) {
  const state = held();
  state.count++;
  state.last = error;
  if (state.sink === undefined || state.telling)
    return;
  state.telling = true;
  try {
    state.sink(error);
  } catch {} finally {
    state.telling = false;
  }
}

function referencesIn(ts, parsed) {
  return (parsed?.projectReferences ?? []).map((ref) => path.resolve(ts.resolveProjectReferencePath(ref)));
}
var IMPLICIT_PROJECT_KEY_PREFIX = "<implicit>";
var IMPLICIT_PROJECT_SKIP = new Set(["node_modules", "bower_components", "jspm_packages", "dist", "build", "out", "coverage", "vendor", "target", "venv", "__pycache__"]);
var IMPLICIT_PROJECT_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
var IMPLICIT_PROJECT_MAX_FILES = 5000;
var IMPLICIT_PROJECT_MAX_ENTRIES = 50000;
var PROJECT_FILES_RELIST_MS = 30000;
function listImplicitProjectFiles(root) {
  const files = [];
  let entries = 0;
  let truncated = false;
  const walk = (dir) => {
    let names;
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      passedOver(error);
      return;
    }
    names.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of names) {
      if (truncated)
        return;
      if (++entries > IMPLICIT_PROJECT_MAX_ENTRIES) {
        truncated = true;
        return;
      }
      if (entry.name.startsWith("."))
        continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IMPLICIT_PROJECT_SKIP.has(entry.name))
          walk(full);
      } else if (entry.isFile() && IMPLICIT_PROJECT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        files.push(full);
        if (files.length >= IMPLICIT_PROJECT_MAX_FILES)
          truncated = true;
      }
    }
  };
  walk(root);
  return files;
}
function isWithin(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}
function isHomeOrAbove(dir) {
  let home;
  try {
    home = path.resolve(os.homedir());
  } catch {
    return path.dirname(dir) === dir;
  }
  return isWithin(dir, home);
}
function heapCrowded() {
  const heap = getHeapStatistics();
  return heap.used_heap_size > heap.heap_size_limit / 2;
}

class SidecarState {
  ts;
  workspaceRoot;
  openDocs = new Map;
  projects = new Map;
  configForDir = new Map;
  mtimeCache = new Map;
  docVersionCounter = 0;
  settled;
  constructor(ts, workspaceRoot) {
    this.ts = ts;
    this.workspaceRoot = workspaceRoot;
  }
  held(key) {
    const project = this.projects.get(key);
    if (project === undefined)
      return;
    this.projects.delete(key);
    this.projects.set(key, project);
    return project;
  }
  hold(project) {
    if (heapCrowded()) {
      const oldest = this.projects.keys().next();
      if (!oldest.done)
        this.projects.delete(oldest.value);
    }
    this.projects.set(project.key, project);
    return project;
  }
  normalize(file) {
    return path.resolve(file);
  }
  openDoc(file, text) {
    this.docVersionCounter++;
    this.openDocs.set(this.normalize(file), {
      text,
      version: this.docVersionCounter
    });
  }
  changeDoc(file, text) {
    this.openDoc(file, text);
  }
  closeDoc(file) {
    const norm = this.normalize(file);
    this.openDocs.delete(norm);
    this.mtimeCache.delete(norm);
    this.settled?.(norm);
  }
  textOf(file) {
    const norm = this.normalize(file);
    const open = this.openDocs.get(norm);
    if (open)
      return open.text;
    try {
      return fs.readFileSync(norm, "utf8");
    } catch (error) {
      passedOver(error);
      return;
    }
  }
  refreshDiskVersions() {
    this.mtimeCache.clear();
  }
  scriptVersion(file) {
    const open = this.openDocs.get(file);
    if (open)
      return `o${open.version}`;
    const now = Date.now();
    const cached = this.mtimeCache.get(file);
    if (cached && now - cached.at < 2000)
      return cached.v;
    let v = "missing";
    try {
      const stat = fs.statSync(file);
      v = `m${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
    } catch (error) {
      passedOver(error);
    }
    this.mtimeCache.set(file, { v, at: now });
    return v;
  }
  buildHost(rootDir, options, baseFiles) {
    const ts = this.ts;
    return {
      getScriptFileNames: baseFiles,
      getScriptVersion: (f) => this.scriptVersion(this.normalize(f)),
      getScriptSnapshot: (f) => {
        const text = this.textOf(f);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getCompilationSettings: options,
      getCurrentDirectory: () => rootDir,
      getDefaultLibFileName: (opts) => ts.getDefaultLibFilePath(opts),
      fileExists: (f) => ts.sys.fileExists(f),
      readFile: (f, enc) => ts.sys.readFile(f, enc),
      readDirectory: (p, ext, exc, inc, depth) => ts.sys.readDirectory(p, ext, exc, inc, depth),
      directoryExists: (d) => ts.sys.directoryExists(d),
      getDirectories: (d) => ts.sys.getDirectories(d),
      realpath: ts.sys.realpath,
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames
    };
  }
  parseConfig(configPath) {
    const ts = this.ts;
    const host = {
      fileExists: ts.sys.fileExists,
      readFile: ts.sys.readFile,
      readDirectory: ts.sys.readDirectory,
      getCurrentDirectory: () => path.dirname(configPath),
      useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
      onUnRecoverableConfigFileDiagnostic: () => {}
    };
    return ts.getParsedCommandLineOfConfigFile(configPath, {}, host);
  }
  loadConfiguredProject(configPath) {
    const existing = this.held(configPath);
    if (existing)
      return existing;
    const begun = Date.now();
    const parsed = this.parseConfig(configPath);
    if (!parsed)
      return;
    const rootDir = path.dirname(configPath);
    const fileNames = new Set(parsed.fileNames.map((f) => this.normalize(f)));
    const extraRoots = new Set;
    const references = referencesIn(this.ts, parsed);
    let options = parsed.options;
    let listedAt = begun;
    const relist = () => {
      listedAt = Date.now();
      const again = this.parseConfig(configPath);
      if (!again)
        return;
      options = again.options;
      fileNames.clear();
      for (const f of again.fileNames)
        fileNames.add(this.normalize(f));
      references.splice(0, references.length, ...referencesIn(this.ts, again));
    };
    const project = {
      key: configPath,
      rootDir,
      fileNames,
      extraRoots,
      listing: { references, relistAfter: (changedAt) => void (listedAt <= changedAt && relist()) },
      service: this.ts.createLanguageService(this.buildHost(rootDir, () => options, () => {
        if (Date.now() - listedAt >= PROJECT_FILES_RELIST_MS)
          relist();
        return [...fileNames, ...extraRoots];
      }), this.ts.createDocumentRegistry(this.ts.sys.useCaseSensitiveFileNames, rootDir))
    };
    return this.hold(project);
  }
  implicitRootFor(file) {
    const dir = path.dirname(this.normalize(file));
    const inside = isWithin(this.workspaceRoot, dir);
    let cursor = dir;
    for (let i = 0;i < 64; i++) {
      if (fs.existsSync(path.join(cursor, "package.json")))
        return cursor;
      if (inside && cursor === this.workspaceRoot)
        return cursor;
      const parent = path.dirname(cursor);
      if (parent === cursor || isHomeOrAbove(parent) || !inside && isWithin(parent, this.workspaceRoot))
        break;
      cursor = parent;
    }
    return inside ? this.workspaceRoot : dir;
  }
  implicitProject(root) {
    const key = `${IMPLICIT_PROJECT_KEY_PREFIX}${root}`;
    const existing = this.held(key);
    if (existing)
      return existing;
    const ts = this.ts;
    const options = {
      allowJs: true,
      checkJs: false,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      jsx: ts.JsxEmit.ReactJSX,
      strict: false,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
      noEmit: true
    };
    const list = () => isHomeOrAbove(root) ? [] : listImplicitProjectFiles(root).map((f) => this.normalize(f));
    const fileNames = new Set(list());
    const extraRoots = new Set;
    let listedAt = Date.now();
    const relist = () => {
      if (Date.now() - listedAt < PROJECT_FILES_RELIST_MS)
        return;
      listedAt = Date.now();
      fileNames.clear();
      for (const f of list())
        fileNames.add(f);
    };
    const project = {
      key,
      rootDir: root,
      fileNames,
      extraRoots,
      service: ts.createLanguageService(this.buildHost(root, () => options, () => {
        relist();
        return [...fileNames, ...extraRoots];
      }), ts.createDocumentRegistry(ts.sys.useCaseSensitiveFileNames, root))
    };
    return this.hold(project);
  }
  configPathFor(dir) {
    const cached = this.configForDir.get(dir);
    const NEGATIVE_TTL_MS = 30000;
    if (cached && (cached.value !== undefined || Date.now() - cached.at < NEGATIVE_TTL_MS)) {
      return cached.value;
    }
    const configPath = this.nearestConfigFile(dir);
    this.configForDir.set(dir, { value: configPath, at: Date.now() });
    return configPath;
  }
  configuredProjectFor(file) {
    const configPath = this.configPathFor(path.dirname(this.normalize(file)));
    return configPath ? this.loadConfiguredProject(this.normalize(configPath)) : undefined;
  }
  projectFor(file) {
    const norm = this.normalize(file);
    const configPath = this.configPathFor(path.dirname(norm));
    let project;
    if (configPath) {
      project = this.loadConfiguredProject(this.normalize(configPath));
      if (project && project.fileNames.size === 0) {
        for (const refConfig of this.referencedConfigs(project)) {
          const refProject = this.loadConfiguredProject(refConfig);
          if (refProject?.fileNames.has(norm)) {
            project = refProject;
            break;
          }
        }
      }
    }
    if (!project)
      project = this.implicitProject(this.implicitRootFor(norm));
    if (!project.fileNames.has(norm))
      project.extraRoots.add(norm);
    return project;
  }
  referencedConfigs(solution) {
    return referencesIn(this.ts, this.parseConfig(solution.key));
  }
  workspaceProjects() {
    const configPath = this.nearestConfigFile(this.workspaceRoot);
    const configured = configPath ? this.loadConfiguredProject(this.normalize(configPath)) : undefined;
    if (configured) {
      if (configured.fileNames.size > 0)
        return [configured];
      const referenced = this.referencedConfigs(configured).map((refConfig) => this.loadConfiguredProject(refConfig)).filter((refProject) => refProject !== undefined);
      if (referenced.length > 0)
        return referenced;
    }
    return [this.implicitProject(this.workspaceRoot)];
  }
  nearestConfigFile(startDir) {
    let dir = startDir;
    for (let i = 0;i < 64; i++) {
      for (const name of ["tsconfig.json", "jsconfig.json"]) {
        const candidate = path.join(dir, name);
        if (this.ts.sys.fileExists(candidate))
          return candidate;
      }
      const parent = path.dirname(dir);
      if (parent === dir)
        return;
      dir = parent;
    }
    return;
  }
  allProjects() {
    return [...this.projects.values()];
  }
}

import * as fs2 from "node:fs";
import * as path2 from "node:path";
var DIAGNOSTIC_CAP_PER_FILE = 200;
var PUBLISH_DELAY_MS = 150;
function listedByConfig(state, norm) {
  const nearest = state.configuredProjectFor(norm);
  if (!nearest)
    return false;
  const referred = () => (nearest.listing?.references ?? []).flatMap((ref) => state.loadConfiguredProject(ref) ?? []);
  const listed = () => nearest.fileNames.has(norm) || (nearest.listing?.references ?? []).some((ref) => state.loadConfiguredProject(ref)?.fileNames.has(norm) === true);
  if (listed())
    return true;
  let changedAt;
  try {
    const stat = fs2.statSync(norm);
    changedAt = Math.max(stat.ctimeMs, stat.birthtimeMs);
  } catch (error) {
    passedOver(error);
    return false;
  }
  nearest.listing?.relistAfter(changedAt);
  for (const project of referred()) {
    const inside = path2.relative(project.rootDir, norm);
    if (inside !== "" && !inside.startsWith("..") && !path2.isAbsolute(inside))
      project.listing?.relistAfter(changedAt);
  }
  return listed();
}
function openDiagnosticsDesk(state, door, notify, log) {
  const pendingPublishes = new Map;
  let stopped = false;
  function compute(norm) {
    const project = state.projectFor(norm);
    return format(state.textOf(norm) ?? "", [
      ...project.service.getSyntacticDiagnostics(norm),
      ...project.service.getSemanticDiagnostics(norm)
    ]);
  }
  function format(text, all) {
    const out = [];
    for (const d of all.slice(0, DIAGNOSTIC_CAP_PER_FILE)) {
      const start = d.start ?? 0;
      const length = d.length ?? 0;
      out.push({
        range: spanToRange(text, start, length),
        severity: diagnosticSeverityOf(state.ts, d.category),
        code: d.code,
        source: "mercury-ts",
        message: state.ts.flattenDiagnosticMessageText(d.messageText, `
`)
      });
    }
    return out;
  }
  function of(file) {
    const norm = state.normalize(file);
    if (!door || !listedByConfig(state, norm))
      return compute(norm);
    return door.pull(norm).then((items) => items?.slice(0, DIAGNOSTIC_CAP_PER_FILE) ?? (stopped ? [] : compute(norm)), (error) => {
      log(`the workspace's compiler failed on ${norm}: ${String(error)}`);
      return compute(norm);
    });
  }
  return {
    of,
    batch(files) {
      if (door)
        return [];
      state.refreshDiskVersions();
      const programs = new Map;
      return files.map((file) => {
        const norm = state.normalize(file);
        const project = state.configuredProjectFor(norm);
        if (!project?.fileNames.has(norm))
          return null;
        if (!programs.has(project))
          programs.set(project, project.service.getProgram());
        const program = programs.get(project);
        const source = program?.getSourceFile(norm);
        if (!program || !source || source.text !== state.textOf(norm) || source.text.length > 1e7)
          return null;
        const options = program.getCompilerOptions();
        return format(source.text, [
          ...program.getSyntacticDiagnostics(source),
          ...program.getSemanticDiagnostics(source),
          ...options.declaration ?? options.composite ? program.getDeclarationDiagnostics(source) : []
        ]);
      });
    },
    schedulePublish(file) {
      const norm = state.normalize(file);
      const existing = pendingPublishes.get(norm);
      if (existing)
        stopTimeout(existing);
      pendingPublishes.set(norm, startTimeout(() => {
        pendingPublishes.delete(norm);
        const publish = (diagnostics) => notify("textDocument/publishDiagnostics", { uri: toUri(norm), diagnostics });
        const failed = (e) => log(`publishDiagnostics failed for ${norm}: ${String(e)}`);
        try {
          const answer = of(norm);
          if (Array.isArray(answer))
            publish(answer);
          else
            answer.then(publish).catch(failed);
        } catch (e) {
          failed(e);
        }
      }, PUBLISH_DELAY_MS));
    },
    stop() {
      stopped = true;
      for (const timer of pendingPublishes.values())
        stopTimeout(timer);
      door?.stop();
    }
  };
}

import { execFile as execFile2 } from "node:child_process";
import * as fs3 from "node:fs";
import { createRequire } from "node:module";
import * as path4 from "node:path";

function abortedError(signal) {
  return Object.assign(new Error("The operation was aborted", { cause: signal?.reason }), { code: "ABORT_ERR", name: "AbortError" });
}
function sleep(ms, signal, opts = {}) {
  return new Promise((resolve2, reject) => {
    const finishAbort = () => {
      if (opts.abortError || opts.throwOnAbort === true)
        reject(opts.abortError ? opts.abortError() : abortedError(signal));
      else
        resolve2();
    };
    if (signal?.aborted) {
      finishAbort();
      return;
    }
    const timer = startTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve2();
    }, ms);
    function abort() {
      stopTimeout(timer);
      finishAbort();
    }
    if (opts.unref)
      timer.unref?.();
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function withDeadline(work, limitMs, atLimit, opts = {}) {
  const { signal } = opts;
  return new Promise((resolve2, reject) => {
    let open = true;
    const end = (outcome) => {
      if (!open)
        return;
      open = false;
      stopTimeout(timer);
      signal?.removeEventListener("abort", aborted);
      try {
        resolve2(outcome());
      } catch (error) {
        reject(error);
      }
    };
    const aborted = () => end(opts.onAbort ?? (() => {
      throw abortedError(signal);
    }));
    const timer = Number.isFinite(limitMs) ? startTimeout(() => end(atLimit), limitMs) : undefined;
    if (opts.unref)
      timer?.unref?.();
    work.then((value) => end(() => value), (error) => end(() => {
      throw error;
    }));
    if (signal?.aborted)
      aborted();
    else
      signal?.addEventListener("abort", aborted, { once: true });
  });
}
async function pollUntil(look, everyMs, limitMs, atLimit, opts = {}) {
  const { signal } = opts;
  const until = Date.now() + limitMs;
  for (;; ) {
    if (signal?.aborted) {
      if (opts.onAbort)
        return opts.onAbort();
      throw abortedError(signal);
    }
    const seen = await look();
    if (seen !== undefined)
      return seen;
    const left = until - Date.now();
    if (left <= 0)
      return atLimit();
    await sleep(typeof everyMs === "number" ? everyMs : everyMs(left), signal, { unref: opts.unref });
  }
}

import { accessSync, constants, existsSync as existsSync2, lstatSync, readlinkSync, statSync as statSync3 } from "node:fs";
import * as path3 from "node:path";

import { AsyncLocalStorage } from "node:async_hooks";
var frozenEnv = new AsyncLocalStorage;
function hostEnv() {
  return frozenEnv.getStore() ?? process.env;
}

var WIN32_SPAWNABLE_EXTENSIONS = [".exe", ".com", ".cmd", ".bat"];
function spawnableCommandSpellings(command, platform = process.platform) {
  if (platform !== "win32")
    return [command];
  return [...WIN32_SPAWNABLE_EXTENSIONS.map((ext) => `${command}${ext}`), command];
}
function isSpawnableSpelling(line) {
  const lower = line.toLowerCase();
  return WIN32_SPAWNABLE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}
function pickWin32ExecutableLine(lines) {
  const listed = lines.map((line) => line.trim()).filter((line) => line !== "");
  const spawnable = listed.find(isSpawnableSpelling);
  return spawnable ?? listed[0] ?? null;
}
function programSearchDirs(pathValue, platform) {
  const entries = pathValue.split(platform === "win32" ? ";" : ":");
  if (platform === "win32") {
    return entries.map((entry) => entry.startsWith('"') && entry.endsWith('"') ? entry.slice(1, -1) : entry).filter((entry) => entry !== "");
  }
  return entries.map((entry) => entry === "" ? "." : entry);
}
function isExecutableFile(candidate, platform = process.platform) {
  try {
    if (platform !== "win32")
      accessSync(candidate, constants.X_OK);
    return statSync3(candidate).isFile();
  } catch (error) {
    passedOver(error);
    return false;
  }
}
function commandHasDirectoryPart(command, platform) {
  return command.includes("/") || platform === "win32" && command.includes("\\");
}
function resolveProgramInPath(command, pathValue, platform = process.platform) {
  if (command === "")
    return null;
  const spellings = spawnableCommandSpellings(command, platform);
  if (commandHasDirectoryPart(command, platform)) {
    for (const spelling of spellings) {
      const candidate = path3.resolve(spelling);
      if (isExecutableFile(candidate, platform))
        return candidate;
    }
    return null;
  }
  if (platform === "win32") {
    const listed = [];
    for (const dir of programSearchDirs(pathValue, platform)) {
      for (const spelling of spellings) {
        const candidate = path3.resolve(dir, spelling);
        if (isExecutableFile(candidate, platform))
          listed.push(candidate);
      }
      if (listed.some(isSpawnableSpelling))
        break;
    }
    return pickWin32ExecutableLine(listed);
  }
  for (const dir of programSearchDirs(pathValue, platform)) {
    const candidate = path3.resolve(dir, command);
    if (isExecutableFile(candidate, platform))
      return candidate;
  }
  return null;
}
function executableName(name, platform = process.platform) {
  return platform === "win32" ? `${name}.exe` : name;
}

import { spawn } from "node:child_process";
import { resolve as resolve3 } from "node:path";
import { createInterface } from "node:readline";
const { createMessageConnection, StreamMessageReader, StreamMessageWriter, Trace } = packRequire("vscode-jsonrpc/node");

var on = process.env.MERCURY_LSP_DEBUG === "1" || process.env.MERCURY_LSP_DEBUG === "true";
function logForDebugging(message) {
  if (on)
    process.stderr.write(`${message}
`);
}

function logError(error) {
  logForDebugging(error instanceof Error ? error.stack ?? error.message : String(error));
}

import { execFile, spawnSync } from "child_process";
import { appendFileSync, existsSync as existsSync3, readFileSync as readFileSync2, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { win32 as pathWin32 } from "node:path";

function wasEndedByProcessTreeKill(signalCode, endedCount, exitCode) {
  const platform = process.platform;
  return signalCode !== null || platform === "win32" && endedCount > 0 && exitCode !== 0;
}
function processTreeEndMethod() {
  const platform = process.platform;
  return platform === "win32" ? "win32-taskkill" : "posix-group";
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = isRecord(error) && typeof error.code === "string" ? error.code : undefined;
    if (code === "EPERM")
      return true;
    if (code !== "ESRCH")
      passedOver(error);
    return false;
  }
}

var guardedTrees = new WeakMap;
var REAP_BOUND_MS = 800;
var REAP_POLL_MS = 40;
var MSYS_TABLE_BOUND_MS = 800;
var MSYS_SWEEP_ROUNDS = 3;
function win32TaskkillCommand(pid) {
  return {
    file: pathWin32.join(hostEnv().SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
    args: ["/PID", String(pid), "/T", "/F"]
  };
}
function win32TaskkillSweepCommand(pids) {
  return {
    file: win32TaskkillCommand(0).file,
    args: [...pids.flatMap((pid) => ["/PID", String(pid)]), "/T", "/F"]
  };
}
function taskkillActedPids(stdout) {
  const acted = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /\bPID\s+(\d+)/i.exec(line);
    if (!match)
      continue;
    const pid = Number(match[1]);
    if (Number.isInteger(pid) && pid > 1 && !acted.includes(pid))
      acted.push(pid);
  }
  return acted;
}
function listPosixProcessTable() {
  return new Promise((resolve3) => {
    execFile("ps", ["-A", "-o", "pid=,ppid=,pgid="], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      if (error || typeof stdout !== "string")
        return resolve3([]);
      const rows = [];
      for (const line of stdout.split(`
`)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 3)
          continue;
        const pid = Number(parts[0]);
        const ppid = Number(parts[1]);
        const pgid = Number(parts[2]);
        if (Number.isInteger(pid) && Number.isInteger(ppid) && Number.isInteger(pgid)) {
          rows.push({ pid, ppid, pgid });
        }
      }
      resolve3(rows);
    });
  });
}
function collectPosixTargets(table, roots, groupPgid) {
  const byParent = new Map;
  for (const row of table) {
    const kids = byParent.get(row.ppid);
    if (kids)
      kids.push(row.pid);
    else
      byParent.set(row.ppid, [row.pid]);
  }
  const targets = new Set;
  const queue = [...roots];
  while (queue.length > 0) {
    const pid = queue.pop();
    if (targets.has(pid))
      continue;
    targets.add(pid);
    for (const kid of byParent.get(pid) ?? [])
      queue.push(kid);
  }
  if (groupPgid !== undefined) {
    for (const row of table) {
      if (row.pgid === groupPgid)
        targets.add(row.pid);
    }
  }
  targets.delete(process.pid);
  for (const pid of targets) {
    if (pid <= 1)
      targets.delete(pid);
  }
  return targets;
}
function filterOutZombies(pids) {
  if (pids.length === 0)
    return Promise.resolve([]);
  return new Promise((resolve3) => {
    execFile("ps", ["-o", "pid=,stat=", "-p", pids.join(",")], { windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error || typeof stdout !== "string")
        return resolve3(pids);
      const alive = new Set;
      for (const line of stdout.split(`
`)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 2)
          continue;
        const pid = Number(parts[0]);
        if (Number.isInteger(pid) && !parts[1].startsWith("Z"))
          alive.add(pid);
      }
      resolve3(pids.filter((pid) => alive.has(pid)));
    });
  });
}
function signalPid(pid, signal) {
  try {
    process.kill(pid, signal);
  } catch (error) {
    passedOver(error);
  }
}
var ownProcessGroup;
function processStandsInTree(table, rootPid) {
  const byPid = new Map(table.map((row) => [row.pid, row]));
  const seen = new Set;
  let at = process.pid;
  while (at !== undefined && at > 1 && !seen.has(at)) {
    if (at === rootPid)
      return true;
    const row = byPid.get(at);
    if (row === undefined)
      return false;
    if (row.pgid === rootPid)
      return true;
    seen.add(at);
    at = row.ppid;
  }
  return false;
}
async function endPosixTree(pid, signal) {
  const table = await listPosixProcessTable();
  const own = table.find((row) => row.pid === process.pid);
  if (own !== undefined)
    ownProcessGroup = own.pgid;
  if (ownProcessGroup === pid || processStandsInTree(table, pid))
    return { ended: 0, survivors: pidAlive(pid) ? [pid] : [] };
  const rootRow = table.find((row) => row.pid === pid);
  const groupPgid = rootRow !== undefined && rootRow.pgid === pid ? pid : undefined;
  const targets = table.length > 0 ? collectPosixTargets(table, new Set([pid]), groupPgid) : new Set(pid > 1 && pid !== process.pid ? [pid] : []);
  try {
    process.kill(-pid, signal);
  } catch (error) {
    passedOver(error);
  }
  for (const target of targets)
    signalPid(target, signal);
  await sleep(REAP_POLL_MS);
  const second = await listPosixProcessTable();
  if (second.length > 0) {
    const late = collectPosixTargets(second, new Set([pid, ...targets]), groupPgid);
    for (const target of late) {
      if (!targets.has(target)) {
        signalPid(target, signal);
        targets.add(target);
      }
    }
  }
  const candidates = [...targets];
  let remaining = await reapRemainingPids(candidates);
  if (remaining.length > 0)
    remaining = await filterOutZombies(remaining);
  return { ended: candidates.length - remaining.length, survivors: remaining };
}
function parseMsysProcessTable(stdout) {
  const rows = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^[A-Z ]?\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)(?:\s|$)/.exec(line);
    if (!match)
      continue;
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), winpid: Number(match[4]) });
  }
  return rows;
}
function msysTreeRows(rows, memory, rootWinpids = []) {
  const byPid = new Map;
  const byParent = new Map;
  const byGroup = new Map;
  for (const row of rows) {
    byPid.set(row.pid, row);
    const kids = byParent.get(row.ppid);
    if (kids)
      kids.push(row);
    else
      byParent.set(row.ppid, [row]);
    const members = byGroup.get(row.pgid);
    if (members)
      members.push(row);
    else
      byGroup.set(row.pgid, [row]);
  }
  for (const row of rows) {
    if (row.pid <= 1 || row.winpid === process.pid || !rootWinpids.includes(row.winpid))
      continue;
    memory.pids.add(row.pid);
    if (row.pgid === row.pid)
      memory.groups.add(row.pgid);
  }
  const found = new Map;
  const queue = [];
  const claim = (row) => {
    if (row.pid <= 1 || row.winpid === process.pid || found.has(row.pid))
      return;
    found.set(row.pid, row);
    memory.pids.add(row.pid);
    queue.push(row.pid);
  };
  for (const pid of [...memory.pids]) {
    const row = byPid.get(pid);
    if (row)
      claim(row);
    else
      queue.push(pid);
  }
  for (const group of memory.groups) {
    for (const row of byGroup.get(group) ?? [])
      claim(row);
  }
  while (queue.length > 0) {
    const pid = queue.pop();
    for (const kid of byParent.get(pid) ?? [])
      claim(kid);
  }
  return [...found.values()].filter((row) => row.winpid > 1);
}
var MSYS_TABLE_BY_BUILTINS = "for d in /proc/[0-9]*; do w= pp= pg=; { read w < $d/winpid; read pp < $d/ppid; read pg < $d/pgid; } 2>/dev/null; [[ -n $w && -n $pp && -n $pg ]] && echo ${d#/proc/} $pp $pg $w; done; :";
function msysRuntimesOf(spawnfile, fileExists) {
  const holder = pathWin32.dirname(spawnfile);
  return [holder, pathWin32.join(holder, "..", "usr", "bin")].filter((dir) => fileExists(pathWin32.join(dir, "msys-2.0.dll")) || fileExists(pathWin32.join(dir, "cygwin1.dll")));
}
function msysTableReaderOf(spawnfile) {
  const fileExists = existsSync3;
  if (typeof spawnfile !== "string" || !pathWin32.isAbsolute(spawnfile))
    return;
  const runtimes = msysRuntimesOf(spawnfile, fileExists);
  const ps = runtimes.map((dir) => pathWin32.join(dir, "ps.exe")).find((file) => fileExists(file));
  if (ps !== undefined)
    return { file: ps, args: ["-e", "-l"] };
  return runtimes.length > 0 && /^bash(?:\.exe)?$/i.test(pathWin32.basename(spawnfile)) ? { file: spawnfile, args: ["-o", "privileged", "-c", MSYS_TABLE_BY_BUILTINS] } : undefined;
}
function readersOf(shells) {
  const readers = new Map;
  for (const shell of shells) {
    const reader = msysTableReaderOf(shell);
    if (reader !== undefined)
      readers.set([reader.file, ...reader.args].join(`
`), reader);
  }
  return [...readers.values()];
}
function startsNode(spawnfile) {
  return spawnfile === process.execPath || /^(?:node|bun)(?:\.exe)?$/i.test(pathWin32.basename(spawnfile));
}
function readMsysTable(reader) {
  return new Promise((resolve3) => {
    execFile(reader.file, reader.args, { windowsHide: true, timeout: MSYS_TABLE_BOUND_MS, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      resolve3(error || typeof stdout !== "string" ? [] : parseMsysProcessTable(stdout));
    });
  });
}
async function sweepMsysTree(reader, before, rootWinpids) {
  const memory = { pids: new Set, groups: new Set };
  let found = msysTreeRows(before, memory, rootWinpids);
  const struck = [];
  for (let round = 0;round < MSYS_SWEEP_ROUNDS && memory.pids.size > 0; round++) {
    const live = found.map((row) => row.winpid).filter((winpid) => !struck.includes(winpid) && pidAlive(winpid));
    if (live.length === 0)
      break;
    const { file, args } = win32TaskkillSweepCommand(live);
    const [stdout, table] = await Promise.all([
      new Promise((resolve3) => {
        execFile(file, args, { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (_error, out) => {
          resolve3(typeof out === "string" ? out : String(out ?? ""));
        });
      }),
      readMsysTable(reader)
    ]);
    for (const winpid of [...live, ...taskkillActedPids(stdout)]) {
      if (!struck.includes(winpid))
        struck.push(winpid);
    }
    found = msysTreeRows(table, memory);
  }
  return struck;
}
var shellsNotedHere = new Set;
var saysWhatEnded;
var shellThatServes;
function leftBehindFile(winpid) {
  return pathWin32.join(tmpdir(), `mercury-jobs-${winpid}`);
}
function readRecord(text) {
  const entries = [];
  for (const line of text.split(`
`)) {
    if (line.trim() === "")
      continue;
    let read;
    try {
      read = JSON.parse(line);
    } catch (error) {
      if (!(error instanceof SyntaxError))
        throw error;
      saysWhatEnded?.(`a line of a jobs record is no record and is passed over: ${line.slice(0, 120)}`);
      continue;
    }
    const entry = typeof read === "object" && read !== null ? read : {};
    if (typeof entry.shell !== "string" || !Number.isSafeInteger(entry.pgid) || entry.pgid < 0 || !Array.isArray(entry.members))
      continue;
    const members = entry.members.filter((pair) => Array.isArray(pair) && Number.isSafeInteger(pair[0]) && Number.isSafeInteger(pair[1]));
    entries.push({ shell: entry.shell, pgid: entry.pgid, members });
  }
  return entries;
}
function recordOf(winpid) {
  try {
    return readRecord(readFileSync2(leftBehindFile(winpid), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT")
      saysWhatEnded?.(`the jobs record of process ${winpid} was not read: ${String(error)}`);
    return [];
  }
}
function stillLeftBehind(table, entry) {
  const group = table.filter((row) => row.pgid === entry.pgid);
  if (!entry.members.some(([pid, winpid]) => group.some((row) => row.pid === pid && row.winpid === winpid)))
    return [];
  return msysTreeRows(table, { pids: new Set(group.map((row) => row.pid)), groups: new Set([entry.pgid]) }).map((row) => row.winpid).filter((winpid) => winpid !== process.pid && pidAlive(winpid));
}
async function endLeftBehindOf(winpids) {
  const struck = [];
  for (const winpid of winpids) {
    for (const entry of recordOf(winpid)) {
      const reader = entry.pgid > 1 ? msysTableReaderOf(entry.shell) : undefined;
      if (reader === undefined)
        continue;
      const live = stillLeftBehind(await readMsysTable(reader), entry);
      if (live.length === 0)
        continue;
      const { file, args } = win32TaskkillSweepCommand(live);
      const stdout = await new Promise((resolve3) => {
        execFile(file, args, { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (_error, out) => {
          resolve3(typeof out === "string" ? out : String(out ?? ""));
        });
      });
      for (const ended of [...live, ...taskkillActedPids(stdout)]) {
        if (!struck.includes(ended))
          struck.push(ended);
      }
      saysWhatEnded?.(`ended with process ${winpid}, left running by a finished command of it (MSYS group ${entry.pgid}): Windows pid ${live.join(", ")}`);
    }
    try {
      rmSync(leftBehindFile(winpid), { force: true });
    } catch (error) {
      saysWhatEnded?.(`the jobs record of process ${winpid} was not removed: ${String(error)}`);
    }
  }
  return struck;
}
async function endWin32Tree(pid, spawnfile) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid)
    return { ended: 0, survivors: [] };
  const own = msysTableReaderOf(spawnfile);
  const readers = own !== undefined ? [own] : readersOf([...recordOf(pid).map((entry) => entry.shell), ...spawnfile === undefined || startsNode(spawnfile) ? [shellThatServes?.()] : []]);
  const tables = await Promise.all(readers.map(async (reader) => ({ reader, before: await readMsysTable(reader) })));
  const { file, args } = win32TaskkillCommand(pid);
  const stdout = await new Promise((resolve3) => {
    execFile(file, args, { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (_error, out) => {
      resolve3(typeof out === "string" ? out : String(out ?? ""));
    });
  });
  const acted = taskkillActedPids(stdout);
  for (const { reader, before } of tables) {
    if (before.length === 0)
      continue;
    for (const swept of await sweepMsysTree(reader, before, [pid, ...acted])) {
      if (!acted.includes(swept))
        acted.push(swept);
    }
  }
  for (const left of await endLeftBehindOf([pid, ...acted])) {
    if (!acted.includes(left))
      acted.push(left);
  }
  const watched = acted.includes(pid) ? acted : [pid, ...acted];
  const remaining = await reapRemainingPids(watched);
  const ended = acted.filter((actedPid) => !remaining.includes(actedPid)).length;
  return { ended, survivors: remaining };
}
async function endProcessTree(target, signal = "SIGKILL") {
  const pid = typeof target === "number" ? target : target.pid;
  if (!pid || !Number.isInteger(pid) || pid <= 1 || pid === process.pid)
    return { ended: 0, survivors: [] };
  const spawnfile = typeof target === "number" ? undefined : target.spawnfile;
  if (typeof target !== "number") {
    const end = guardedTrees.get(target);
    if (end !== undefined) {
      const receipt = await end(signal);
      if (receipt !== null)
        return receipt;
    }
  }
  try {
    return processTreeEndMethod() === "win32-taskkill" ? await endWin32Tree(pid, spawnfile) : await endPosixTree(pid, signal);
  } catch {
    if (typeof target !== "number") {
      try {
        target.kill(signal);
      } catch (error) {
        passedOver(error);
      }
    } else {
      signalPid(pid, signal);
    }
    return { ended: 0, survivors: pidAlive(pid) ? [pid] : [] };
  }
}
async function endProcessTreeSurvivors(rootPid, survivors, signal = "SIGKILL") {
  for (const pid of survivors) {
    if (pid > 1 && pid !== process.pid)
      signalPid(pid, signal);
  }
  const walked = await endProcessTree(rootPid, signal);
  await sleep(REAP_POLL_MS);
  const still = survivors.filter((pid) => pidAlive(pid));
  const ended = walked.ended + survivors.length - still.length;
  return { ended, survivors: [...new Set([...walked.survivors, ...still])] };
}
async function reapRemainingPids(pids) {
  let remaining = pids.filter(pidAlive);
  if (remaining.length === 0)
    return remaining;
  return pollUntil(() => {
    remaining = remaining.filter(pidAlive);
    return remaining.length === 0 ? remaining : undefined;
  }, REAP_POLL_MS, REAP_BOUND_MS, () => remaining);
}
var treeEndsStarted = new Set;
var BIRTH_UNREADABLE = new Set(["ENOENT", "ESRCH", "EACCES", "EPERM"]);

var BATCH_SHIM = /\.(cmd|bat)$/i;
function isBatchShim(file, platform = process.platform) {
  return platform === "win32" && BATCH_SHIM.test(file);
}
function envVarKey(name, platform = process.platform) {
  return platform === "win32" ? name.toUpperCase() : name;
}
var SYSTEM_PROGRAM_FOLDERS = new Set([
  "/usr/local/sbin",
  "/usr/local/bin",
  "/usr/sbin",
  "/usr/bin",
  "/sbin",
  "/bin"
]);

var PERCENT_RUN = /%+[^%*?]*%+/g;
var TRAILING_BACKSLASHES = /\\+$/;
function quotedSegment(segment) {
  return '"' + segment.replace(TRAILING_BACKSLASHES, (run) => run + run) + '"';
}
function barePercentRun(run) {
  return run.replace(/^(%+)/, "$1^");
}
function windowsBatchTail(words) {
  const emitted = [];
  for (const word of words) {
    if (word.includes('"'))
      return null;
    if (!word.includes("%")) {
      emitted.push(quotedSegment(word));
      continue;
    }
    const runs = [...word.matchAll(PERCENT_RUN)];
    if (runs.length === 0) {
      emitted.push(quotedSegment(word));
      continue;
    }
    if (runs.length > 1)
      return null;
    const run = runs[0];
    const start = run.index ?? 0;
    const head = word.slice(0, start);
    const tail = word.slice(start + run[0].length);
    if (/^%+$/.test(run[0])) {
      if (head === "" && tail === "")
        return null;
      emitted.push(quotedSegment(word));
      continue;
    }
    if (head.includes("%") || tail.includes("%"))
      return null;
    let piece = "";
    if (head !== "")
      piece += quotedSegment(head);
    piece += barePercentRun(run[0]);
    if (tail !== "")
      piece += quotedSegment(tail);
    emitted.push(piece);
  }
  return '"' + emitted.join(" ") + '"';
}

function hostLookupWorld() {
  return { platform: process.platform, path: hostEnv().PATH ?? "" };
}
function resolveExecutable(command, world = hostLookupWorld()) {
  return resolveProgramInPath(command, world.path, world.platform);
}
var foundExecutables = new Map;
var KEY_JOIN = String.fromCharCode(0);

function hostSpawnWorld() {
  return { ...hostLookupWorld(), comSpec: hostEnv().ComSpec };
}
var LINE_BREAK = /[\r\n\0]/;
function cmdCannotCarry(word) {
  return LINE_BREAK.test(word) || windowsBatchTail([word]) === null;
}
function spawnPlanOf(argv, world = hostSpawnWorld()) {
  const [tool, ...args] = argv;
  if (tool === undefined || tool === "")
    return { refused: "no program named" };
  const resolved = resolveExecutable(tool, world);
  if (resolved === null)
    return { refused: `${tool} is not on PATH`, missing: tool };
  if (!isBatchShim(resolved, world.platform)) {
    return { file: resolved, args, windowsVerbatimArguments: false };
  }
  const words = [resolved, ...args];
  const unsafe = words.find(cmdCannotCarry);
  const line = unsafe === undefined ? windowsBatchTail(words) : null;
  if (line === null) {
    return { refused: `${resolved} is a batch file and the word ${JSON.stringify(unsafe ?? resolved)} carries a character cmd.exe would rewrite (a quote, a line break, or a percent pattern it could expand) — run the command by hand` };
  }
  return {
    file: world.comSpec ?? "cmd.exe",
    args: ["/d", "/s", "/v:off", "/c", line],
    windowsVerbatimArguments: true
  };
}

function createLspMessageWriter(output) {
  const writer = new StreamMessageWriter(output);
  const write = writer.write.bind(writer);
  writer.write = async (message) => {
    if (output.destroyed || output.writableEnded)
      return;
    try {
      await write(message);
    } catch (error) {
      const code = error?.code;
      if ((output.destroyed || output.writableEnded) && (code === "ERR_STREAM_DESTROYED" || code === "ERR_STREAM_WRITE_AFTER_END" || code === "EPIPE"))
        return;
      throw error;
    }
  };
  return writer;
}
function tailStderr(stderr, serverName, stderrTail) {
  const lines = createInterface({ input: stderr });
  lines.on("line", (line) => {
    const trimmed = line.trim();
    if (trimmed !== "") {
      logForDebugging(`[lsp:${serverName}] ${trimmed}`);
      stderrTail.push(trimmed.slice(0, 200));
      if (stderrTail.length > 5)
        stderrTail.shift();
    }
  });
}
function applyQueuedHandlers(conn, serverName, notificationHandlers, requestHandlers) {
  for (const entry of notificationHandlers) {
    conn.onNotification(entry.method, entry.handler);
    logForDebugging(`LSP server ${serverName}: applied notification handler ${entry.method}`);
  }
  for (const entry of requestHandlers) {
    conn.onRequest(entry.method, entry.handler);
    logForDebugging(`LSP server ${serverName}: applied request handler ${entry.method}`);
  }
}
var DEFAULT_GRACEFUL_TIMEOUT_MS = 2000;
function notifyClientCrash(state, error) {
  if (state.isStopping || state.crashNotified)
    return;
  state.crashNotified = true;
  logError(error);
  state.onCrash?.(error);
}
function requireClientConnection(state) {
  if (state.connection === null) {
    throw new Error(`LSP server ${state.serverName} not started`);
  }
  if (state.startFailed) {
    throw state.startError ?? new Error(`LSP server ${state.serverName} failed to start`);
  }
  return state.connection;
}
function launchPlan(command, args, options) {
  const world = hostSpawnWorld();
  if (world.platform !== "win32")
    return { file: command, args, windowsVerbatimArguments: false };
  const cwd = options?.cwd ?? process.cwd();
  const env = options?.env ?? {};
  const pathKey = Object.keys(env).filter((key) => envVarKey(key) === "PATH").sort()[0];
  const path4 = programSearchDirs((pathKey === undefined ? undefined : env[pathKey]) ?? world.path, world.platform).map((dir) => resolve3(cwd, dir)).join(";");
  return spawnPlanOf([/[\\/]/.test(command) ? resolve3(cwd, command) : command, ...args], { ...world, path: path4 });
}
async function startClient(state, command, args, options) {
  const { serverName } = state;
  state.startFailed = false;
  state.startError = undefined;
  state.crashNotified = false;
  state.stderrTail.length = 0;
  state.processDeathPromise = new Promise((_, reject) => {
    state.rejectOnDeath = reject;
  });
  state.processDeathPromise.catch(passedOver);
  try {
    const plan = launchPlan(command, args, options);
    if ("refused" in plan)
      throw new Error(plan.refused);
    const proc = spawn(plan.file, plan.args, {
      stdio: ["pipe", "pipe", "pipe", ...options?.sandboxFds ?? []],
      env: options?.env,
      cwd: options?.cwd,
      windowsHide: true,
      windowsVerbatimArguments: plan.windowsVerbatimArguments
    });
    state.childProcess = proc;
    if (!proc.stdin || !proc.stdout || !proc.stderr) {
      throw new Error(`LSP server ${serverName}: stdio streams are not available`);
    }
    await new Promise((resolve4, reject) => {
      const handleSpawn = () => {
        proc.off("error", handleError);
        resolve4();
      };
      const handleError = (error) => {
        proc.off("spawn", handleSpawn);
        reject(error);
      };
      proc.once("spawn", handleSpawn);
      proc.once("error", handleError);
    });
    tailStderr(proc.stderr, serverName, state.stderrTail);
    state.onChildError = (error) => {
      if (state.childProcess !== proc || state.isStopping)
        return;
      state.startFailed = true;
      state.startError = error;
      logForDebugging(`LSP server ${serverName} process error: ${error.message}`, { level: "error" });
    };
    proc.on("error", state.onChildError);
    state.onChildExit = (code, signal) => {
      if (state.childProcess !== proc || state.isStopping)
        return;
      state.isInitialized = false;
      const baseMessage = code !== null && code !== 0 ? `LSP server ${serverName} crashed with exit code ${code}` : `LSP server ${serverName} exited unexpectedly (code ${code}, signal ${signal ?? "none"})`;
      const tail = state.stderrTail.length > 0 ? ` — server said: ${state.stderrTail.join(" | ")}` : "";
      const exitError = new Error(`${baseMessage}${tail}`);
      state.startFailed = true;
      state.startError = exitError;
      state.rejectOnDeath?.(exitError);
      notifyClientCrash(state, new Error(baseMessage));
    };
    proc.on("exit", state.onChildExit);
    state.onStdinError = (error) => {
      if (!state.isStopping) {
        logForDebugging(`LSP server ${serverName} stdin error: ${error.message}`);
      }
    };
    proc.stdin.on("error", state.onStdinError);
    const reader = new StreamMessageReader(proc.stdout);
    const writer = createLspMessageWriter(proc.stdin);
    const conn = createMessageConnection(reader, writer);
    state.connection = conn;
    conn.onError(([error]) => {
      if (state.connection !== conn || state.isStopping)
        return;
      if (!state.isInitialized) {
        state.startFailed = true;
        state.startError = error;
      }
      logForDebugging(`LSP server ${serverName} connection error: ${error.message}`, { level: "error" });
    });
    conn.onClose(() => {
      if (state.connection !== conn || state.isStopping)
        return;
      logForDebugging(`LSP server ${serverName} connection closed`);
      if (state.isInitialized) {
        state.isInitialized = false;
        notifyClientCrash(state, new Error(`LSP server ${serverName} connection closed`));
      }
    });
    conn.listen();
    try {
      await conn.trace(Trace.Verbose, {
        log(message, data) {
          logForDebugging(`[lsp-trace:${serverName}] ${message}${data ? ` ${data}` : ""}`);
        }
      });
    } catch (error) {
      logForDebugging(`LSP server ${serverName} trace enable failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    applyQueuedHandlers(conn, serverName, state.notificationHandlers, state.requestHandlers);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    state.startFailed = true;
    state.startError = err;
    logForDebugging(`LSP server ${serverName} failed to start: ${err.message}`, { level: "error" });
    throw err;
  }
}
async function workerExited(proc) {
  if (proc.exitCode !== null || proc.signalCode !== null)
    return true;
  const ended = Promise.withResolvers();
  const onExit = () => ended.resolve(true);
  proc.once("exit", onExit);
  try {
    return await withDeadline(ended.promise, DEFAULT_GRACEFUL_TIMEOUT_MS, () => false);
  } finally {
    proc.off("exit", onExit);
  }
}
async function stopClient(state, options) {
  const { serverName } = state;
  state.isStopping = true;
  const startedAt = performance.now();
  let gracefulError = undefined;
  try {
    const proc = state.childProcess;
    const conn = state.connection;
    const listening = proc !== null && proc.exitCode === null && proc.signalCode === null && proc.stdin !== null && proc.stdin.writable && !proc.stdin.destroyed;
    if (conn !== null) {
      if (!listening) {
        logForDebugging(`LSP server ${serverName} is already gone; no shutdown handshake`);
      } else if (options !== "killTree") {
        const budget = options?.gracefulTimeoutMs ?? DEFAULT_GRACEFUL_TIMEOUT_MS;
        try {
          const shutdownReq = conn.sendRequest("shutdown", null);
          shutdownReq.catch(passedOver);
          await withDeadline(shutdownReq, budget, () => {
            throw new Error(`LSP server ${serverName} shutdown timed out after ${budget}ms`);
          });
          await conn.sendNotification("exit", null);
        } catch (error) {
          gracefulError = error instanceof Error ? error : new Error(String(error));
        }
      }
      try {
        conn.dispose();
      } catch (error) {
        logForDebugging(`LSP server ${serverName} connection dispose failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      state.connection = null;
    }
    if (proc !== null) {
      if (state.onChildError !== null)
        proc.off("error", state.onChildError);
      if (state.onChildExit !== null)
        proc.off("exit", state.onChildExit);
      if (state.onStdinError !== null && proc.stdin !== null)
        proc.stdin.off("error", state.onStdinError);
      proc.stderr?.removeAllListeners();
      const wasLive = proc.exitCode === null && proc.signalCode === null;
      let firstEnded = 0;
      let survivors = [];
      if (proc.pid !== undefined) {
        const first = await endProcessTree(proc, options === "killTree" ? "SIGKILL" : "SIGTERM");
        firstEnded = first.ended;
        survivors = first.survivors;
        if (survivors.length > 0) {
          const second = await endProcessTreeSurvivors(proc.pid, survivors, "SIGKILL");
          survivors = second.survivors;
        }
        const exited = await workerExited(proc);
        const released = exited && (options !== "killTree" || (await reapRemainingPids([proc.pid])).length === 0);
        if (released)
          survivors = survivors.filter((pid) => pid !== proc.pid);
        else if (!survivors.includes(proc.pid))
          survivors.push(proc.pid);
      }
      const killed = wasLive && wasEndedByProcessTreeKill(proc.signalCode, firstEnded, proc.exitCode);
      return {
        outcome: killed ? "killed" : "exited",
        elapsedMs: Math.round(performance.now() - startedAt),
        exitCode: proc.exitCode,
        survivors
      };
    }
    return;
  } finally {
    state.childProcess = null;
    state.onChildError = null;
    state.onChildExit = null;
    state.onStdinError = null;
    state.processDeathPromise = null;
    state.rejectOnDeath = null;
    state.isInitialized = false;
    state.capabilities = undefined;
    state.isStopping = false;
    if (gracefulError !== undefined) {
      state.startFailed = true;
      state.startError = gracefulError;
      logForDebugging(`LSP server ${serverName} graceful shutdown failed: ${gracefulError.message}`);
    }
  }
}
function createLSPClient(serverName, onCrash) {
  const state = {
    serverName,
    onCrash,
    childProcess: null,
    connection: null,
    capabilities: undefined,
    isInitialized: false,
    startFailed: false,
    startError: undefined,
    isStopping: false,
    crashNotified: false,
    onChildError: null,
    onChildExit: null,
    onStdinError: null,
    notificationHandlers: [],
    requestHandlers: [],
    stderrTail: [],
    processDeathPromise: null,
    rejectOnDeath: null
  };
  return {
    get capabilities() {
      return state.capabilities;
    },
    get isInitialized() {
      return state.isInitialized;
    },
    get pid() {
      return state.childProcess?.pid;
    },
    start(command, args, options) {
      return startClient(state, command, args, options);
    },
    async initialize(params) {
      const conn = requireClientConnection(state);
      try {
        const initPromise = conn.sendRequest("initialize", params);
        initPromise.catch(passedOver);
        const result = state.processDeathPromise !== null ? await Promise.race([initPromise, state.processDeathPromise]) : await initPromise;
        state.capabilities = result.capabilities;
        await conn.sendNotification("initialized", {});
        state.isInitialized = true;
        logForDebugging(`LSP server ${serverName} initialized`);
        return result;
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logForDebugging(`LSP server ${serverName} initialize failed: ${err.message}`, { level: "error" });
        throw error;
      }
    },
    async sendRequest(method, params, token) {
      const conn = requireClientConnection(state);
      if (!state.isInitialized) {
        throw new Error(`LSP server ${serverName} not initialized`);
      }
      try {
        return token !== undefined ? await conn.sendRequest(method, params, token) : await conn.sendRequest(method, params);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logForDebugging(`LSP server ${serverName} request ${method} failed: ${err.message}`, { level: "error" });
        throw error;
      }
    },
    async sendNotification(method, params) {
      const conn = requireClientConnection(state);
      try {
        await conn.sendNotification(method, params);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logForDebugging(`LSP server ${serverName} notification ${method} failed: ${err.message}`, { level: "error" });
        throw error;
      }
    },
    onNotification(method, handler) {
      state.notificationHandlers.push({ method, handler });
      if (state.connection === null) {
        logForDebugging(`LSP server ${serverName}: queued notification handler ${method} (no connection yet)`);
        return;
      }
      if (state.startFailed) {
        throw state.startError ?? new Error(`LSP server ${serverName} failed to start`);
      }
      state.connection.onNotification(method, handler);
    },
    onRequest(method, handler) {
      state.requestHandlers.push({ method, handler });
      if (state.connection === null) {
        logForDebugging(`LSP server ${serverName}: queued request handler ${method} (no connection yet)`);
        return;
      }
      if (state.startFailed) {
        throw state.startError ?? new Error(`LSP server ${serverName} failed to start`);
      }
      state.connection.onRequest(method, handler);
    },
    stop(options) {
      return stopClient(state, options);
    }
  };
}

var ANSWER_DEADLINE_MS = 30000;
var STARTS_ALLOWED = 2;
var LOOK_EVERY_MS = 2000;
var RELIST_EVERY_MS = 30000;
var LIST_OUTPUT_BYTES = 256 * 1024 * 1024;
var LIST_WITHOUT_READING = 64;
var FILE_CREATED = 1;
var FILE_CHANGED = 2;
var FILE_DELETED = 3;
var CANNOT_FIND_MODULE = 2307;
var NO_DECLARATION_FILE = 7016;
function nativeVersionAt(home) {
  try {
    const manifest = JSON.parse(fs3.readFileSync(path4.join(home, "package.json"), "utf8"));
    if (manifest.name !== "typescript" || typeof manifest.version !== "string")
      return;
    return Number.parseInt(manifest.version, 10) >= 7 ? manifest.version : undefined;
  } catch (error) {
    passedOver(error);
    return;
  }
}
function executableOf(home) {
  try {
    const manifest = createRequire(path4.join(fs3.realpathSync(home), "package.json")).resolve(`@typescript/typescript-${process.platform}-${process.arch}/package.json`);
    const command = path4.join(path4.dirname(manifest), "lib", executableName("tsc"));
    return fs3.existsSync(command) ? { command, args: ["--lsp", "-stdio"] } : {};
  } catch (error) {
    passedOver(error);
    return {};
  }
}
function resolveWorkspaceCompiler(root) {
  let dir = path4.resolve(root);
  for (let i = 0;i < 40; i++) {
    const home = path4.join(dir, "node_modules", "typescript");
    if (fs3.existsSync(path4.join(home, "lib", "typescript.js")))
      return;
    const version = nativeVersionAt(home);
    if (version !== undefined)
      return { version, ...executableOf(home) };
    const parent = path4.dirname(dir);
    if (parent === dir)
      return;
    dir = parent;
  }
  return;
}
function languageOf(file) {
  const ext = path4.extname(file).toLowerCase();
  if (ext === ".tsx")
    return "typescriptreact";
  if (ext === ".jsx")
    return "javascriptreact";
  return ext === ".js" || ext === ".mjs" || ext === ".cjs" ? "javascript" : "typescript";
}
function reportable(item) {
  const found = item;
  const severity = found.severity ?? 1;
  if (!found.range || typeof found.message !== "string" || severity > 2)
    return [];
  return [{ range: found.range, severity, ...found.code !== undefined ? { code: found.code } : {}, source: "mercury-ts", message: found.message }];
}
function statOf(target) {
  try {
    return fs3.statSync(target, { throwIfNoEntry: false });
  } catch (error) {
    passedOver(error);
    return;
  }
}
function stampOf(stat) {
  return stat ? `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}` : "";
}
function dependencyMarks(rootDir, root) {
  const marks = [];
  for (const dir of new Set([rootDir, root])) {
    for (const name of ["package.json", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"])
      marks.push(path4.join(dir, name));
  }
  for (let dir = rootDir;; dir = path4.dirname(dir)) {
    marks.push(path4.join(dir, "node_modules"));
    if (path4.dirname(dir) === dir)
      break;
  }
  return marks;
}
function foldersOf(project) {
  const folders = new Set([project.rootDir]);
  for (const file of project.fileNames) {
    for (let dir = path4.dirname(file);!folders.has(dir); dir = path4.dirname(dir)) {
      folders.add(dir);
      const inside = path4.relative(project.rootDir, dir);
      if (inside === ".." || inside.startsWith(`..${path4.sep}`) || path4.isAbsolute(inside))
        break;
    }
  }
  return folders;
}
function packageHomes(file, specifier) {
  if (specifier === "" || specifier.startsWith(".") || specifier.startsWith("#") || specifier.includes(":") || path4.isAbsolute(specifier))
    return [];
  const name = specifier.match(/^(?:@[^/]*\/)?[^/]*/)?.[0] ?? specifier;
  const homes = [];
  for (const wanted of [name, `@types/${name.replace(/^@/, "").replace("/", "__")}`]) {
    for (let dir = path4.dirname(file);; dir = path4.dirname(dir)) {
      const home = path4.join(dir, "node_modules", wanted);
      if (fs3.existsSync(home)) {
        homes.push(home);
        break;
      }
      if (path4.dirname(dir) === dir)
        break;
    }
  }
  return homes;
}
function projectsBehind(state, shown) {
  const behind = new Map;
  const take = (project) => {
    if (!project || behind.has(project.key))
      return;
    behind.set(project.key, project);
    for (const referred of project.listing?.references ?? [])
      take(state.loadConfiguredProject(referred));
  };
  for (const file of shown)
    take(state.configuredProjectFor(file));
  return [...behind.values()];
}
function lookAt(project, known, program, marks, now, relistEveryMs, moved) {
  const read = new Map;
  const stamp = (target) => {
    const held2 = read.get(target);
    if (held2 !== undefined)
      return held2;
    const fresh = stampOf(statOf(target));
    read.set(target, fresh);
    return fresh;
  };
  project.listing?.relistAfter(now - relistEveryMs);
  const config = stamp(project.key);
  if (known && (config !== known.config || [...known.folders].some(([folder, was]) => stamp(folder) !== was)))
    project.listing?.relistAfter(now);
  const files = new Map;
  for (const file of project.fileNames)
    files.set(file, stamp(file));
  for (const file of program)
    files.set(file, stamp(file));
  for (const mark of marks)
    if (path4.basename(mark) === "package.json")
      files.set(mark, stamp(mark));
  const folders = new Map;
  for (const folder of foldersOf(project))
    folders.set(folder, stamp(folder));
  if (known) {
    if (config !== known.config)
      moved.set(project.key, FILE_CHANGED);
    for (const [file, is] of files) {
      const was = known.files.get(file) ?? "";
      if (was !== is)
        moved.set(file, is === "" ? FILE_DELETED : was === "" ? FILE_CREATED : FILE_CHANGED);
    }
    for (const [file, was] of known.files) {
      if (was !== "" && !files.has(file) && stamp(file) === "")
        moved.set(file, FILE_DELETED);
    }
  }
  return { at: now, config, around: marks.map(stamp).join("|"), folders, files };
}
function openCompilerDoor(compiler, root, state, log) {
  const deadlineMs = compiler.deadlineMs ?? ANSWER_DEADLINE_MS;
  const relistEveryMs = compiler.relistEveryMs ?? RELIST_EVERY_MS;
  const toDisk = new Set;
  const programs = new Map;
  const toList = new Map;
  const imports = new Map;
  const unsaid = new Set;
  let run;
  let starts = 0;
  let tail = Promise.resolve();
  let stopped = false;
  let lister;
  function drop(gone, why) {
    if (run !== gone)
      return;
    run = undefined;
    log(`the workspace's compiler is gone: ${why}`);
    for (const abandon of [...gone.waiting])
      abandon(undefined);
    gone.client.stop().catch(passedOver);
  }
  function start() {
    starts++;
    const client = createLSPClient("workspace-typescript", (error) => {
      if (run?.client === client)
        drop(run, error.message);
    });
    client.onRequest("workspace/configuration", (params) => (params.items ?? []).map(() => null));
    client.onRequest("client/registerCapability", () => null);
    const started = { client, startedAt: Date.now(), mirrored: new Map, looked: new Map, named: new Map, ready: Promise.resolve(false), waiting: new Set };
    run = started;
    started.ready = client.start(compiler.command, compiler.args ?? [], { env: languageServerEnv(), cwd: root }).then(() => withDeadline(client.initialize({
      processId: process.pid,
      rootUri: toUri(root),
      workspaceFolders: [{ uri: toUri(root), name: path4.basename(root) }],
      capabilities: { general: { positionEncodings: ["utf-16"] }, textDocument: { diagnostic: {} }, workspace: { workspaceFolders: true, configuration: true } }
    }), deadlineMs, () => {
      return;
    })).then((answer) => {
      const encoding = answer?.capabilities.positionEncoding;
      if (answer === undefined || encoding !== undefined && encoding !== "utf-16")
        throw new Error(`it did not initialise in UTF-16 positions (${String(encoding ?? "no answer")})`);
      log(`diagnostics by the workspace's typescript@${compiler.version}: ${compiler.command} pid=${String(client.pid)}`);
      return true;
    }).catch((error) => {
      drop(started, error instanceof Error ? error.message : String(error));
      return false;
    });
    return started;
  }
  function asked(to, file) {
    return new Promise((resolve5) => {
      to.waiting.add(resolve5);
      to.client.sendRequest("textDocument/diagnostic", { textDocument: { uri: toUri(file) } }).then(resolve5, (error) => {
        log(`the workspace's compiler refused ${file}: ${error instanceof Error ? error.message : String(error)}`);
        resolve5(undefined);
      }).finally(() => to.waiting.delete(resolve5));
    });
  }
  function tell(to, method, params) {
    to.client.sendNotification(method, params).catch((error) => drop(to, error instanceof Error ? error.message : String(error)));
  }
  function opened(to, file, version, text) {
    tell(to, "textDocument/didOpen", { textDocument: { uri: toUri(file), languageId: languageOf(file), version, text } });
  }
  function closed(to, file) {
    tell(to, "textDocument/didClose", { textDocument: { uri: toUri(file) } });
  }
  function importsMoved(file) {
    const text = state.textOf(file);
    if (text === undefined)
      return true;
    const read = state.ts.preProcessFile(text, true, true);
    const now = [...read.importedFiles, ...read.referencedFiles, ...read.typeReferenceDirectives, ...read.libReferenceDirectives].map((named) => named.fileName).sort().join(`
`);
    const was = imports.get(file);
    imports.set(file, now);
    return was !== now;
  }
  function took(project, files, ms) {
    const last = programs.get(project.key);
    programs.set(project.key, files);
    log(`the workspace's compiler lists ${files.size} files for ${project.key} (${ms} ms)`);
    const known = run?.looked.get(project.key);
    if (!run || !known)
      return;
    for (const file of files) {
      if (known.files.has(file))
        continue;
      const stat = statOf(file);
      known.files.set(file, stampOf(stat));
      if (stat && (last ? !last.has(file) : stat.ctimeMs > run.startedAt))
        unsaid.add(file);
    }
  }
  function listNext() {
    const project = toList.values().next().value;
    if (stopped || lister || !project)
      return;
    toList.delete(project.key);
    const began = Date.now();
    try {
      lister = execFile2(compiler.command, [...compiler.list ?? [], "--project", project.key, "--listFilesOnly"], { cwd: project.rootDir, env: { ...languageServerEnv() }, windowsHide: true, timeout: deadlineMs, maxBuffer: LIST_OUTPUT_BYTES, encoding: "utf8" }, (error, stdout) => {
        lister = undefined;
        if (stopped)
          return;
        const files = stdout.split(/\r?\n/).filter((line) => path4.isAbsolute(line) && !/: error TS\d+:/.test(line)).map((line) => path4.resolve(line));
        if (error === null || typeof error.code === "number" && files.length > 0)
          took(project, new Set(files), Date.now() - began);
        else
          log(`the workspace's compiler did not list ${project.key}: ${error.message.slice(0, 300)}`);
        listNext();
      });
    } catch (error) {
      log(`the workspace's compiler did not list ${project.key}: ${error instanceof Error ? error.message : String(error)}`);
      listNext();
    }
  }
  function arrived(to, file, text, items) {
    const homes = [];
    for (const item of items) {
      const found = item;
      if (found.code !== CANNOT_FIND_MODULE && found.code !== NO_DECLARATION_FILE || !found.range)
        continue;
      for (const home of packageHomes(file, text.slice(offsetAt(text, found.range.start) + 1, offsetAt(text, found.range.end) - 1))) {
        const stamp = stampOf(statOf(home));
        if (to.named.get(home) === stamp)
          continue;
        to.named.set(home, stamp);
        homes.push(home);
      }
    }
    return homes;
  }
  function look(to, shown) {
    const now = Date.now();
    const listed = [...unsaid];
    unsaid.clear();
    const moved = new Map;
    for (const file of toDisk) {
      if (importsMoved(file))
        for (const project of projectsBehind(state, [file]))
          toList.set(project.key, project);
    }
    for (const project of projectsBehind(state, shown)) {
      const known = to.looked.get(project.key);
      if (known && now - known.at < LOOK_EVERY_MS)
        continue;
      const found = new Map;
      const next = lookAt(project, known, programs.get(project.key) ?? [], dependencyMarks(project.rootDir, root), now, relistEveryMs, found);
      to.looked.set(project.key, next);
      for (const [file, kind] of found)
        moved.set(file, kind);
      const listMoved = known ? next.around !== known.around || found.size > LIST_WITHOUT_READING || [...found].some(([file, kind]) => kind !== FILE_CHANGED || file === project.key || importsMoved(file)) : !programs.has(project.key);
      if (listMoved)
        toList.set(project.key, project);
    }
    const changes = [
      ...listed.filter((file) => moved.get(file) !== FILE_DELETED).flatMap((file) => [FILE_CHANGED, FILE_CREATED].map((type) => ({ uri: toUri(file), type }))),
      ...[...moved].map(([file, type]) => ({ uri: toUri(file), type }))
    ];
    if (changes.length > 0)
      tell(to, "workspace/didChangeWatchedFiles", { changes });
  }
  function settle(to, lent) {
    for (const [file, doc] of state.openDocs) {
      const sent = to.mirrored.get(file);
      if (sent === doc.version)
        continue;
      if (sent === undefined)
        opened(to, file, doc.version, doc.text);
      else
        tell(to, "textDocument/didChange", { textDocument: { uri: toUri(file), version: doc.version }, contentChanges: [{ text: doc.text }] });
      to.mirrored.set(file, doc.version);
    }
    for (const file of [...to.mirrored.keys()]) {
      if (state.openDocs.has(file))
        continue;
      closed(to, file);
      to.mirrored.delete(file);
      toDisk.delete(file);
    }
    for (const file of toDisk) {
      if (to.mirrored.has(file))
        continue;
      const text = state.textOf(file);
      if (text === undefined) {
        tell(to, "workspace/didChangeWatchedFiles", { changes: [{ uri: toUri(file), type: FILE_DELETED }] });
      } else if (file !== lent) {
        opened(to, file, 0, text);
        closed(to, file);
      }
    }
    toDisk.clear();
  }
  async function answerFor(file) {
    if (stopped)
      return;
    const live = run ?? (starts < STARTS_ALLOWED ? start() : undefined);
    if (!live || !await live.ready || run !== live)
      return;
    const lent = !state.openDocs.has(file);
    look(live, [file, ...state.openDocs.keys(), ...toDisk]);
    settle(live, lent ? file : undefined);
    const shown = lent ? state.textOf(file) : state.openDocs.get(file)?.text;
    if (shown === undefined)
      return;
    if (lent)
      opened(live, file, 0, shown);
    const ask = () => withDeadline(asked(live, file), deadlineMs, () => {
      drop(live, `no answer for ${file} in ${deadlineMs} ms`);
      return;
    });
    let answer = await ask();
    const homes = run === live && Array.isArray(answer?.items) ? arrived(live, file, shown, answer.items) : [];
    if (homes.length > 0) {
      const behind = projectsBehind(state, [file]);
      for (const project of behind)
        toList.set(project.key, project);
      tell(live, "workspace/didChangeWatchedFiles", { changes: [...homes.map((home) => ({ uri: toUri(home), type: FILE_CREATED })), ...behind.map((project) => ({ uri: toUri(project.key), type: FILE_CHANGED }))] });
      answer = await ask();
    }
    if (lent && run === live)
      closed(live, file);
    listNext();
    return Array.isArray(answer?.items) ? answer.items.flatMap(reportable) : undefined;
  }
  return {
    pull(file) {
      const next = tail.then(() => answerFor(file));
      tail = next.catch(passedOver);
      return next;
    },
    settled(file) {
      if (run)
        toDisk.add(file);
    },
    stop() {
      stopped = true;
      lister?.kill();
      if (run)
        drop(run, "the sidecar is ending");
    }
  };
}

function spansToLocations(st, entries) {
  const out = [];
  for (const entry of entries) {
    const file = st.normalize(entry.fileName);
    const text = st.textOf(file);
    if (text === undefined)
      continue;
    out.push({
      uri: toUri(file),
      range: spanToRange(text, entry.textSpan.start, entry.textSpan.length)
    });
  }
  return out;
}
function navTreeToSymbols(text, items) {
  return items ? symbolsOf(linesOf(text), items) : [];
}
function symbolsOf(lines, items) {
  if (!items)
    return [];
  const out = [];
  for (const item of items) {
    const spans = item.spans;
    if (!spans || spans.length === 0) {
      out.push(...symbolsOf(lines, item.childItems));
      continue;
    }
    const first = spans[0];
    let minStart = first.start;
    let maxEnd = first.start + first.length;
    for (const s of spans) {
      minStart = Math.min(minStart, s.start);
      maxEnd = Math.max(maxEnd, s.start + s.length);
    }
    const selection = item.nameSpan ?? first;
    const children = symbolsOf(lines, item.childItems);
    const symbol = {
      name: item.text,
      kind: symbolKindOf(item.kind),
      range: lines.spanToRange(minStart, maxEnd - minStart),
      selectionRange: lines.spanToRange(selection.start, selection.length)
    };
    if (children.length > 0)
      symbol.children = children;
    out.push(symbol);
  }
  return out;
}
function callItemOf(st, item) {
  const file = st.normalize(item.file);
  const text = st.textOf(file);
  if (text === undefined)
    return;
  const mapped = {
    name: item.name,
    kind: symbolKindOf(item.kind),
    uri: toUri(file),
    range: spanToRange(text, item.span.start, item.span.length),
    selectionRange: spanToRange(text, item.selectionSpan.start, item.selectionSpan.length)
  };
  if (item.containerName)
    mapped.detail = item.containerName;
  return mapped;
}
function fileTextChangesToWorkspaceEdit(st, changesList) {
  const changes = {};
  for (const fileChanges of changesList) {
    const file = st.normalize(fileChanges.fileName);
    const text = st.textOf(file);
    if (text === undefined)
      continue;
    const uri = toUri(file);
    const edits = changes[uri] ??= [];
    for (const tc of fileChanges.textChanges) {
      edits.push({
        range: spanToRange(text, tc.span.start, tc.span.length),
        newText: tc.newText
      });
    }
  }
  return { changes };
}
function fileTextChangesToDocumentChanges(st, changesList) {
  const documentChanges = [];
  for (const fileChanges of changesList) {
    const file = st.normalize(fileChanges.fileName);
    const text = fileChanges.isNewFile ? "" : st.textOf(file);
    if (text === undefined)
      continue;
    const uri = toUri(file);
    if (fileChanges.isNewFile) {
      documentChanges.push({ kind: "create", uri, options: { overwrite: false, ignoreIfExists: false } });
    }
    documentChanges.push({
      textDocument: { uri, version: null },
      edits: fileChanges.textChanges.map((tc) => ({
        range: spanToRange(text, tc.span.start, tc.span.length),
        newText: tc.newText
      }))
    });
  }
  return { documentChanges };
}
function declarationNamesOf(ts, statement, sourceFile) {
  const spanOf = (node) => ({
    name: node.getText(sourceFile),
    start: node.getStart(sourceFile),
    end: node.end
  });
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.map((d) => spanOf(d.name));
  }
  if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)) && statement.name) {
    return [spanOf(statement.name)];
  }
  return [];
}
var FORMAT_OPTIONS = {
  indentSize: 2,
  tabSize: 2,
  convertTabsToSpaces: true,
  newLineCharacter: `
`,
  insertSpaceAfterCommaDelimiter: true,
  insertSpaceAfterKeywordsInControlFlowStatements: true,
  insertSpaceBeforeAndAfterBinaryOperators: true,
  semicolons: "ignore"
};

function definitionRequest(params, docContext) {
  const { st, project, file, offset } = docContext(params);
  const info = project.service.getDefinitionAndBoundSpan(file, offset);
  return spansToLocations(st, info?.definitions ?? []);
}
function implementationRequest(params, docContext) {
  const { st, project, file, offset } = docContext(params);
  const impls = project.service.getImplementationAtPosition(file, offset);
  return spansToLocations(st, impls ?? []);
}
function typeDefinitionRequest(params, docContext) {
  const { st, project, file, offset } = docContext(params);
  const defs = project.service.getTypeDefinitionAtPosition(file, offset);
  return spansToLocations(st, defs ?? []);
}
function referencesRequest(params, docContext) {
  const { st, project, file, offset } = docContext(params);
  const p = params;
  const includeDecl = p.context?.includeDeclaration !== false;
  const refs = project.service.getReferencesAtPosition(file, offset);
  const filtered = (refs ?? []).filter((r) => includeDecl || !r.isDefinition);
  return spansToLocations(st, filtered);
}
function hoverRequest(params, docContext) {
  const { st, project, file, text, offset } = docContext(params);
  const info = project.service.getQuickInfoAtPosition(file, offset);
  if (!info)
    return null;
  const signature = st.ts.displayPartsToString(info.displayParts ?? []);
  const docs = st.ts.displayPartsToString(info.documentation ?? []);
  const value = "```typescript\n" + signature + "\n```" + (docs ? `
${docs}` : "");
  return {
    contents: { kind: "markdown", value },
    range: spanToRange(text, info.textSpan.start, info.textSpan.length)
  };
}
function documentSymbolRequest(params, docContext) {
  const { project, file, text } = docContext(params);
  const tree = project.service.getNavigationTree(file);
  return navTreeToSymbols(text, tree.childItems);
}
function workspaceSymbolRequest(params, requireState) {
  const st = requireState();
  const p = params;
  const query = p.query ?? "";
  const seen = new Set;
  const out = [];
  let firstError;
  for (const project of new Set([...st.workspaceProjects(), ...st.allProjects()])) {
    let items = [];
    try {
      items = project.service.getNavigateToItems(query, 128, undefined, false, true);
    } catch (error) {
      passedOver(error);
      if (firstError === undefined)
        firstError = error instanceof Error ? error.message : String(error);
      logForDebugging(`tsSidecar workspace/symbol skipped throwing project ${project.key}: ${String(error)}`);
      continue;
    }
    for (const item of items) {
      const file = st.normalize(item.fileName);
      const text = st.textOf(file);
      if (text === undefined)
        continue;
      const key = `${file}:${item.textSpan.start}:${item.name}`;
      if (seen.has(key))
        continue;
      seen.add(key);
      const entry = {
        name: item.name,
        kind: symbolKindOf(item.kind),
        location: {
          uri: toUri(file),
          range: spanToRange(text, item.textSpan.start, item.textSpan.length)
        }
      };
      if (item.containerName)
        entry.containerName = item.containerName;
      out.push(entry);
      if (out.length >= 256)
        break;
    }
    if (out.length >= 256)
      break;
  }
  return firstError !== undefined ? { symbols: out, incompleteError: firstError } : out;
}
function projectUseInput(params, docContext, typescriptPath) {
  const { st, file, text, project } = docContext(params);
  const { configs, positions } = params;
  if (!Array.isArray(configs) || configs.length > 8 || !configs.every((path5) => typeof path5 === "string") || !Array.isArray(positions) || positions.length > 24)
    throw new Error("invalid project read");
  const options = project.service.getProgram()?.getCompilerOptions();
  let outputs = [];
  if (options?.configFilePath) {
    const compilerPath = (name) => name.replaceAll("\\", "/");
    const source = compilerPath(file);
    const fileNames = Array.from(project.fileNames, compilerPath);
    try {
      if (fileNames.includes(source))
        outputs = st.ts.getOutputFileNames({ options, fileNames, errors: [] }, source, !st.ts.sys.useCaseSensitiveFileNames).filter((name) => /\.d\.[cm]?ts$/.test(name));
    } catch (error) {
      passedOver(error);
    }
  }
  return { root: st.workspaceRoot, typescriptPath, file, text, outputs, configs, positions };
}
function programInputs(program) {
  const chain = (file) => file ? [file.fileName, ...file.extendedSourceFiles ?? []] : [];
  const referenced = (refs) => (refs ?? []).flatMap((ref) => ref ? [...chain(ref.sourceFile), ...referenced(ref.references)] : []);
  return [...program.getSourceFiles().map((source) => source.fileName), ...chain(program.getCompilerOptions().configFile), ...referenced(program.getResolvedProjectReferences())];
}
function readProjectUses(ts, { root, file, text, outputs, positions }, config) {
  const uses = [];
  const missed = (reason) => ({ config, status: "not read", reason, uses });
  const local = new SidecarState(ts, root);
  try {
    const consumer = local.loadConfiguredProject(config);
    if (!consumer)
      return missed("configuration could not be loaded");
    const service = consumer.service;
    const program = service.getProgram();
    if (!program)
      return missed("no program");
    const source = program.getSourceFile(file);
    if (!source) {
      if (outputs.some((output) => program.getSourceFile(output)?.isDeclarationFile))
        return { config, status: "declarations only", uses, files: programInputs(program) };
      return { ...missed("the source is not in this program"), files: programInputs(program) };
    }
    if (source.text !== text)
      return missed("the source changed during the read");
    for (const position of positions) {
      const offset = offsetAt(text, position);
      const refs = service.getReferencesAtPosition(file, offset) ?? [];
      uses.push(...spansToLocations(local, refs));
      for (const call of service.provideCallHierarchyIncomingCalls(file, offset)) {
        const body = program.getSourceFile(call.from.file)?.text;
        if (body === undefined)
          continue;
        for (const span of call.fromSpans)
          uses.push({ caller: call.from.name, uri: toUri(call.from.file), range: spanToRange(body, span.start, span.length) });
      }
    }
    return { config, status: "read", uses, files: programInputs(program) };
  } catch (error) {
    return missed(error instanceof Error ? error.message : "project lookup failed");
  } finally {
    for (const held2 of local.allProjects())
      held2.service.dispose();
  }
}

function prepareCallHierarchyRequest(params, docContext) {
  const { st, project, file, offset } = docContext(params);
  const prepared = project.service.prepareCallHierarchy(file, offset);
  if (!prepared)
    return null;
  const items = Array.isArray(prepared) ? prepared : [prepared];
  return items.map((i) => callItemOf(st, i)).filter((i) => i !== undefined);
}
function incomingCallsRequest(params, requireState) {
  const st = requireState();
  const p = params;
  const file = st.normalize(fromUri(p.item.uri));
  const text = st.textOf(file) ?? "";
  const project = st.projectFor(file);
  const offset = offsetAt(text, p.item.selectionRange.start);
  const calls = project.service.provideCallHierarchyIncomingCalls(file, offset);
  const out = [];
  for (const call of calls) {
    const from = callItemOf(st, call.from);
    if (!from)
      continue;
    const fromText = st.textOf(st.normalize(call.from.file)) ?? "";
    out.push({
      from,
      fromRanges: call.fromSpans.map((s) => spanToRange(fromText, s.start, s.length))
    });
  }
  return out;
}
function outgoingCallsRequest(params, requireState) {
  const st = requireState();
  const p = params;
  const file = st.normalize(fromUri(p.item.uri));
  const text = st.textOf(file) ?? "";
  const project = st.projectFor(file);
  const offset = offsetAt(text, p.item.selectionRange.start);
  const calls = project.service.provideCallHierarchyOutgoingCalls(file, offset);
  const out = [];
  for (const call of calls) {
    const to = callItemOf(st, call.to);
    if (!to)
      continue;
    out.push({
      to,
      fromRanges: call.fromSpans.map((s) => spanToRange(text, s.start, s.length))
    });
  }
  return out;
}

function formattingRequest(params, requireState) {
  const st = requireState();
  const p = params;
  const file = st.normalize(fromUri(p.textDocument.uri));
  const text = st.textOf(file);
  if (text === undefined)
    return [];
  const project = st.projectFor(file);
  const settings = {
    ...FORMAT_OPTIONS,
    indentSize: p.options?.tabSize ?? FORMAT_OPTIONS.indentSize,
    tabSize: p.options?.tabSize ?? FORMAT_OPTIONS.tabSize,
    convertTabsToSpaces: p.options?.insertSpaces ?? true
  };
  const edits = project.service.getFormattingEditsForDocument(file, settings);
  return edits.map((e) => ({
    range: spanToRange(text, e.span.start, e.span.length),
    newText: e.newText
  }));
}
function rangeFormattingRequest(params, requireState) {
  const st = requireState();
  const p = params;
  const file = st.normalize(fromUri(p.textDocument.uri));
  const text = st.textOf(file);
  if (text === undefined)
    return [];
  const project = st.projectFor(file);
  const settings = {
    ...FORMAT_OPTIONS,
    indentSize: p.options?.tabSize ?? FORMAT_OPTIONS.indentSize,
    tabSize: p.options?.tabSize ?? FORMAT_OPTIONS.tabSize,
    convertTabsToSpaces: p.options?.insertSpaces ?? true
  };
  const edits = project.service.getFormattingEditsForRange(file, offsetAt(text, p.range.start), offsetAt(text, p.range.end), settings);
  return edits.map((e) => ({
    range: spanToRange(text, e.span.start, e.span.length),
    newText: e.newText
  }));
}

import * as path5 from "node:path";
function applyTextChanges(text, changes) {
  const ordered = [...changes].sort((a, b) => b.start - a.start);
  let out = text;
  for (const change of ordered) {
    out = out.slice(0, change.start) + change.newText + out.slice(change.start + change.length);
  }
  return out;
}
function offsetMapper(changes) {
  const ordered = [...changes].sort((a, b) => a.start - b.start);
  return (offset) => {
    let delta = 0;
    for (const change of ordered) {
      if (change.start + change.length <= offset) {
        delta += change.newText.length - change.length;
        continue;
      }
      if (change.start < offset)
        return change.start + delta;
      break;
    }
    return offset + delta;
  };
}
function isIdentifierName(ts, name, target) {
  if (name.length === 0)
    return false;
  let first = true;
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0;
    const ok = first ? ts.isIdentifierStart(code, target) : ts.isIdentifierPart(code, target);
    if (!ok)
      return false;
    first = false;
  }
  return true;
}
function reservedWordProblem(ts, name) {
  const stringToToken = ts.stringToToken;
  if (typeof stringToToken !== "function")
    return;
  const token = stringToToken(name);
  if (token === undefined)
    return;
  if (token >= ts.SyntaxKind.FirstReservedWord && token <= ts.SyntaxKind.LastReservedWord) {
    return `'${name}' is a reserved word and cannot name a symbol`;
  }
  return;
}
function tokenOccurrences(ts, text, word, target) {
  const out = [];
  let from = 0;
  for (;; ) {
    const at = text.indexOf(word, from);
    if (at === -1)
      return out;
    from = at + 1;
    const before = at > 0 ? text.codePointAt(at - 1) ?? 0 : 0;
    const after = at + word.length < text.length ? text.codePointAt(at + word.length) ?? 0 : 0;
    if (at > 0 && ts.isIdentifierPart(before, target))
      continue;
    if (after !== 0 && ts.isIdentifierPart(after, target))
      continue;
    out.push(at);
  }
}
function positionLabel(root, file, text, offset) {
  const pos = positionAt(text, offset);
  const rel = path5.relative(root, file);
  const shown = rel === "" || rel.startsWith("..") || path5.isAbsolute(rel) ? file : rel;
  return `${shown}:${pos.line + 1}:${pos.character + 1}`;
}
function errorKeysOf(ts, diagnostics) {
  const out = new Map;
  for (const d of diagnostics) {
    if (d.category !== ts.DiagnosticCategory.Error)
      continue;
    const key = `${d.code}|${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
    const list = out.get(key) ?? [];
    list.push(d);
    out.set(key, list);
  }
  return out;
}
function newErrorsAgainst(ts, before, after) {
  const budget = new Map;
  for (const [key, list] of before)
    budget.set(key, list.length);
  const fresh = [];
  for (const [key, list] of errorKeysOf(ts, after)) {
    const allowed = budget.get(key) ?? 0;
    for (const d of list.slice(allowed))
      fresh.push(d);
  }
  return fresh;
}
function propertyKeySiteKind(ts, sf, pos) {
  if (!sf)
    return "plain";
  let found;
  const visit = (node) => {
    if (pos < node.getStart(sf) || pos >= node.getEnd())
      return;
    found = node;
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  const parent = found?.parent;
  if (!parent)
    return "plain";
  if (ts.isShorthandPropertyAssignment(parent) && parent.name === found)
    return "shorthand";
  if (ts.isBindingElement(parent) && parent.propertyName === undefined && parent.name === found && ts.isObjectBindingPattern(parent.parent))
    return "binding";
  return "plain";
}
function renameSafetyProblem(st, project, displayName, newName, plans) {
  const ts = st.ts;
  const target = project.service.getProgram()?.getCompilerOptions().target ?? ts.ScriptTarget.ES2022;
  const beforeTexts = new Map;
  const mappers = new Map;
  const sensitive = new Set;
  const existingUses = new Map;
  for (const plan of plans) {
    const text = st.textOf(plan.file) ?? "";
    beforeTexts.set(plan.file, text);
    mappers.set(plan.file, offsetMapper(plan.changes));
    const renamedStarts = new Set(plan.changes.map((c) => c.start));
    const occurrences = tokenOccurrences(ts, text, newName, target);
    const uses = occurrences.filter((at) => !renamedStarts.has(at));
    if (occurrences.length > 0)
      sensitive.add(plan.file);
    if (uses.length > 0)
      existingUses.set(plan.file, uses);
  }
  const defKey = (file, offset) => `${st.normalize(file)}:${offset}`;
  const mappedDefKeys = (defs) => {
    const out = [];
    for (const def of defs ?? []) {
      const file = st.normalize(def.fileName);
      const map = mappers.get(file);
      out.push(defKey(file, map ? map(def.textSpan.start) : def.textSpan.start));
    }
    return out;
  };
  const renamedExpected = new Set;
  const renamedProbe = [];
  for (const plan of plans) {
    if (!sensitive.has(plan.file))
      continue;
    for (const change of plan.changes) {
      if (change.probeAt === null)
        continue;
      renamedProbe.push({ file: plan.file, offset: change.start, valueShift: change.probeAt ?? 0 });
      for (const key of mappedDefKeys(project.service.getDefinitionAtPosition(plan.file, change.start)))
        renamedExpected.add(key);
    }
  }
  const usesBefore = new Map;
  for (const [file, offsets] of existingUses) {
    usesBefore.set(file, offsets.map((offset) => mappedDefKeys(project.service.getDefinitionAtPosition(file, offset))));
  }
  const syntacticBefore = new Map;
  const semanticBefore = new Map;
  for (const plan of plans) {
    syntacticBefore.set(plan.file, errorKeysOf(ts, project.service.getSyntacticDiagnostics(plan.file)));
    if (sensitive.has(plan.file))
      semanticBefore.set(plan.file, errorKeysOf(ts, project.service.getSemanticDiagnostics(plan.file)));
  }
  const saved = new Map;
  for (const plan of plans) {
    saved.set(plan.file, st.openDocs.get(plan.file));
    st.changeDoc(plan.file, applyTextChanges(beforeTexts.get(plan.file) ?? "", plan.changes));
  }
  try {
    const describe = (file, d) => {
      const text = st.textOf(file) ?? "";
      return `${positionLabel(st.workspaceRoot, file, text, d.start ?? 0)}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
    };
    for (const plan of plans) {
      const fresh = newErrorsAgainst(ts, syntacticBefore.get(plan.file) ?? new Map, project.service.getSyntacticDiagnostics(plan.file));
      if (fresh[0])
        return `renaming '${displayName}' to '${newName}' would collide — ${describe(plan.file, fresh[0])}`;
    }
    for (const plan of plans) {
      if (!sensitive.has(plan.file))
        continue;
      const fresh = newErrorsAgainst(ts, semanticBefore.get(plan.file) ?? new Map, project.service.getSemanticDiagnostics(plan.file));
      if (fresh[0])
        return `renaming '${displayName}' to '${newName}' would collide — ${describe(plan.file, fresh[0])}`;
    }
    for (const probe of renamedProbe) {
      const map = mappers.get(probe.file);
      const at = map(probe.offset) + probe.valueShift;
      const after = mappedDefKeys(project.service.getDefinitionAtPosition(probe.file, at));
      if (after.length > 0 && !after.some((key) => renamedExpected.has(key))) {
        const text = st.textOf(probe.file) ?? "";
        return `renaming '${displayName}' to '${newName}' would leave the occurrence at ${positionLabel(st.workspaceRoot, probe.file, text, at)} bound to another '${newName}'`;
      }
    }
    for (const [file, offsets] of existingUses) {
      const map = mappers.get(file);
      const before = usesBefore.get(file) ?? [];
      for (let i = 0;i < offsets.length; i++) {
        const after = mappedDefKeys(project.service.getDefinitionAtPosition(file, map(offsets[i])));
        const expected = before[i] ?? [];
        const same = after.length === expected.length && after.every((key) => expected.includes(key));
        if (!same) {
          const text = st.textOf(file) ?? "";
          return `renaming '${displayName}' to '${newName}' would change what '${newName}' at ${positionLabel(st.workspaceRoot, file, text, map(offsets[i]))} refers to`;
        }
      }
    }
    return;
  } finally {
    for (const plan of plans) {
      const prior = saved.get(plan.file);
      if (prior)
        st.changeDoc(plan.file, prior.text);
      else
        st.closeDoc(plan.file);
    }
  }
}

function willRenameFilesRequest(params, requireState) {
  const st = requireState();
  const p = params;
  const merged = {};
  for (const f of p.files ?? []) {
    const oldFile = st.normalize(fromUri(f.oldUri));
    const newFile = st.normalize(fromUri(f.newUri));
    const project = st.projectFor(oldFile);
    const changes = project.service.getEditsForFileRename(oldFile.replaceAll("\\", "/"), newFile.replaceAll("\\", "/"), FORMAT_OPTIONS, {});
    const edit = fileTextChangesToWorkspaceEdit(st, changes);
    for (const [uri, edits] of Object.entries(edit.changes)) {
      (merged[uri] ??= []).push(...edits);
    }
  }
  return { changes: merged };
}
function prepareRenameRequest(params, docContext) {
  const { project, file, text, offset } = docContext(params);
  const info = project.service.getRenameInfo(file, offset, {});
  if (!info.canRename)
    return null;
  return {
    range: spanToRange(text, info.triggerSpan.start, info.triggerSpan.length),
    placeholder: info.displayName
  };
}
function renameRequest(params, docContext) {
  const { st, project, file, offset } = docContext(params);
  const p = params;
  const info = project.service.getRenameInfo(file, offset, {});
  if (!info.canRename) {
    throw Object.assign(new Error(info.localizedErrorMessage || "cannot rename here"), { rpcCode: RPC_INTERNAL_ERROR });
  }
  const target = project.service.getProgram()?.getCompilerOptions().target ?? st.ts.ScriptTarget.ES2022;
  if (p.newName === info.displayName) {
    throw Object.assign(new Error(`'${p.newName}' is already the symbol's name`), {
      rpcCode: RPC_INTERNAL_ERROR
    });
  }
  if (isIdentifierName(st.ts, info.displayName, target)) {
    const reserved = reservedWordProblem(st.ts, p.newName);
    if (reserved)
      throw Object.assign(new Error(reserved), { rpcCode: RPC_INTERNAL_ERROR });
    if (!isIdentifierName(st.ts, p.newName, target)) {
      throw Object.assign(new Error(`'${p.newName}' is not a valid identifier`), {
        rpcCode: RPC_INTERNAL_ERROR
      });
    }
  }
  const locations = project.service.findRenameLocations(file, offset, false, false, { providePrefixAndSuffixTextForRename: false }) ?? [];
  const plans = new Map;
  const program = project.service.getProgram();
  const siteKey = (f, start) => `${st.normalize(f)}:${start}`;
  const siteKinds = new Map;
  for (const loc of locations)
    siteKinds.set(siteKey(loc.fileName, loc.textSpan.start), propertyKeySiteKind(st.ts, program?.getSourceFile(loc.fileName), loc.textSpan.start));
  const defsOf = (file2, start) => (project.service.getDefinitionAtPosition(st.normalize(file2), start) ?? []).map((def) => siteKey(def.fileName, def.textSpan.start));
  const renamedKeys = new Set;
  const chainBindings = new Set;
  for (const loc of locations) {
    const key = siteKey(loc.fileName, loc.textSpan.start);
    const kind = siteKinds.get(key);
    if (kind === "shorthand")
      continue;
    for (const defKey of defsOf(loc.fileName, loc.textSpan.start)) {
      if (siteKinds.get(defKey) === "shorthand")
        renamedKeys.add(defKey);
      if (kind === "binding" && siteKinds.has(defKey))
        chainBindings.add(key);
    }
  }
  for (const loc of locations) {
    const locFile = st.normalize(loc.fileName);
    const locText = st.textOf(locFile);
    if (locText === undefined)
      continue;
    const key = siteKey(loc.fileName, loc.textSpan.start);
    const kind = siteKinds.get(key);
    const oldText = locText.slice(loc.textSpan.start, loc.textSpan.start + loc.textSpan.length);
    let newText = p.newName;
    let probeAt = 0;
    if (kind === "shorthand") {
      const valueRenamed = defsOf(loc.fileName, loc.textSpan.start).some((defKey) => defKey !== key && siteKinds.has(defKey));
      if (!renamedKeys.has(key)) {
        newText = `${oldText}: ${p.newName}`;
        probeAt = oldText.length + 2;
      } else if (!valueRenamed) {
        newText = `${p.newName}: ${oldText}`;
        probeAt = null;
      }
    } else if (kind === "binding" && !chainBindings.has(key)) {
      newText = `${oldText}: ${p.newName}`;
      probeAt = oldText.length + 2;
    }
    const plan = plans.get(locFile) ?? { file: locFile, changes: [] };
    plan.changes.push({ start: loc.textSpan.start, length: loc.textSpan.length, newText, probeAt });
    plans.set(locFile, plan);
  }
  const problem = renameSafetyProblem(st, project, info.displayName, p.newName, [...plans.values()]);
  if (problem)
    throw Object.assign(new Error(problem), { rpcCode: RPC_INTERNAL_ERROR });
  const changes = {};
  for (const plan of plans.values()) {
    const locText = st.textOf(plan.file);
    if (locText === undefined)
      continue;
    changes[toUri(plan.file)] = plan.changes.map((change) => ({
      range: spanToRange(locText, change.start, change.length),
      newText: change.newText
    }));
  }
  return { changes };
}

function codeActionRequest(params, docContext) {
  const { st, project, file, text } = docContext(params);
  const p = params;
  const start = offsetAt(text, p.range.start);
  const end = offsetAt(text, p.range.end);
  const only = p.context?.only;
  const wanted = (kind) => !only || only.some((o) => kind === o || kind.startsWith(`${o}.`));
  const actions = [];
  if (wanted("quickfix")) {
    let codes = (p.context?.diagnostics ?? []).map((d) => typeof d.code === "number" ? d.code : Number(d.code)).filter((c) => Number.isFinite(c));
    if (codes.length === 0) {
      const own = [
        ...project.service.getSyntacticDiagnostics(file),
        ...project.service.getSemanticDiagnostics(file)
      ];
      codes = own.filter((d) => {
        const ds = d.start ?? 0;
        const de = ds + (d.length ?? 0);
        return ds <= end && de >= start;
      }).map((d) => d.code);
    }
    const uniqueCodes = [...new Set(codes)];
    if (uniqueCodes.length > 0) {
      const fixes = project.service.getCodeFixesAtPosition(file, start, end, uniqueCodes, FORMAT_OPTIONS, {});
      for (const fix of fixes) {
        actions.push({
          title: fix.description,
          kind: "quickfix",
          edit: fileTextChangesToWorkspaceEdit(st, fix.changes)
        });
      }
    }
  }
  const wholeFile = { type: "file", fileName: file };
  const sourceActions = [
    {
      kind: "source.organizeImports",
      title: "Organize imports",
      compute: () => project.service.organizeImports({ ...wholeFile, mode: st.ts.OrganizeImportsMode.All }, FORMAT_OPTIONS, {})
    },
    {
      kind: "source.removeUnusedImports",
      title: "Remove unused imports",
      compute: () => project.service.organizeImports({ ...wholeFile, mode: st.ts.OrganizeImportsMode.RemoveUnused }, FORMAT_OPTIONS, {})
    },
    {
      kind: "source.addMissingImports",
      title: "Add all missing imports",
      compute: () => project.service.getCombinedCodeFix(wholeFile, "fixMissingImport", FORMAT_OPTIONS, {}).changes
    },
    {
      kind: "source.removeUnused",
      title: "Remove all unused declarations",
      compute: () => project.service.getCombinedCodeFix(wholeFile, "unusedIdentifier_delete", FORMAT_OPTIONS, {}).changes
    }
  ];
  for (const source of sourceActions) {
    if (only === undefined || !wanted(source.kind))
      continue;
    let changes;
    try {
      changes = source.compute();
    } catch (error) {
      passedOver(error);
      continue;
    }
    const edit = fileTextChangesToWorkspaceEdit(st, changes);
    if (Object.values(edit.changes).every((list) => list.length === 0))
      continue;
    actions.push({ title: source.title, kind: source.kind, edit });
  }
  const wantsRefactor = wanted("refactor") || (only?.some((o) => o.startsWith("refactor.")) ?? false);
  if (wantsRefactor) {
    const refactorOnly = only?.filter((o) => o === "refactor" || o.startsWith("refactor."));
    const requestedKind = refactorOnly && refactorOnly.length === 1 && refactorOnly[0].startsWith("refactor.") ? refactorOnly[0] : undefined;
    const refactors = project.service.getApplicableRefactors(file, start === end ? start : { pos: start, end }, {}, "invoked", requestedKind);
    for (const refactor of refactors) {
      for (const action of refactor.actions) {
        if (action.notApplicableReason)
          continue;
        const kind = action.kind ?? "refactor";
        if (!wanted(kind))
          continue;
        actions.push({
          title: refactor.description === action.description ? action.description : `${refactor.description}: ${action.description}`,
          kind,
          data: {
            uri: toUri(file),
            refactorName: refactor.name,
            actionName: action.name,
            start,
            end
          }
        });
      }
    }
  }
  return actions;
}
function codeActionResolveRequest(params, requireState) {
  const st = requireState();
  const action = params;
  const data = action.data;
  if (!data?.uri || !data.refactorName || !data.actionName)
    return action;
  const file = st.normalize(fromUri(data.uri));
  const project = st.projectFor(file);
  const start = data.start ?? 0;
  const end = data.end ?? start;
  const info = project.service.getEditsForRefactor(file, FORMAT_OPTIONS, start === end ? start : { pos: start, end }, data.refactorName, data.actionName, {});
  if (!info) {
    throw Object.assign(new Error(`the refactor '${action.title}' produced no edit`), {
      rpcCode: RPC_INTERNAL_ERROR
    });
  }
  if (info.edits.some((e) => e.isNewFile)) {
    throw Object.assign(new Error(`the refactor '${action.title}' would create a file — a symbol move that creates its target goes through moveSymbol`), { rpcCode: RPC_INTERNAL_ERROR });
  }
  return { ...action, edit: fileTextChangesToWorkspaceEdit(st, info.edits) };
}

import * as fs4 from "node:fs";
import * as path6 from "node:path";
function moveToFileRequest(params, docContext) {
  const { st, project, file, offset } = docContext(params);
  const p = params;
  const refuse = (message) => {
    throw Object.assign(new Error(message), { rpcCode: RPC_INTERNAL_ERROR });
  };
  const targetFile = st.normalize(fromUri(p.targetUri));
  if (targetFile === file)
    return refuse("the target must differ from the source file");
  const sourceExt = path6.extname(file).toLowerCase();
  const targetExt = path6.extname(targetFile).toLowerCase();
  const families = [[".ts", ".tsx"], [".js", ".jsx"], [".mts"], [".cts"], [".mjs"], [".cjs"]];
  const family = families.find((f) => f.includes(sourceExt));
  if (!family || !family.includes(targetExt)) {
    return refuse(`the target must be a ${(family ?? [sourceExt]).join(" or ")} file to match ${path6.basename(file)} (got '${targetExt || "no extension"}')`);
  }
  let targetIsDirectory = false;
  try {
    targetIsDirectory = fs4.statSync(targetFile).isDirectory();
  } catch {
    targetIsDirectory = false;
  }
  if (targetIsDirectory)
    return refuse(`the target ${targetFile} is a directory — name a file`);
  const sourceFile = project.service.getProgram()?.getSourceFile(file);
  if (!sourceFile)
    return refuse("the source file is not part of the project");
  const statement = sourceFile.statements.find((s) => s.getStart(sourceFile) <= offset && offset < s.end);
  if (!statement) {
    return refuse("the position is not inside a top-level statement — point at the name of the declaration to move");
  }
  const names = declarationNamesOf(st.ts, statement, sourceFile);
  if (names.length === 0) {
    return refuse(`the statement at the position (${st.ts.SyntaxKind[statement.kind]}) is not a declaration that can move — point at the name of a function, class, interface, type, enum or variable declared at the top level`);
  }
  const headerEnd = Math.max(...names.map((n) => n.end));
  if (offset > headerEnd) {
    const text = st.textOf(file) ?? "";
    return refuse(`the position is inside the body of '${names[0].name}' — point at its name (${positionLabel(st.workspaceRoot, file, text, names[0].start)}) to move the whole declaration`);
  }
  const range = { pos: statement.getStart(sourceFile), end: statement.end };
  let info;
  try {
    info = project.service.getEditsForRefactor(file, FORMAT_OPTIONS, range, "Move to file", "Move to file", { allowTextChangesInNewFiles: true }, { targetFile });
  } catch (e) {
    return refuse(`the service refused the move: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!info)
    return refuse("the service offered no move for this declaration");
  if (info.notApplicableReason)
    return refuse(`the service refused the move: ${info.notApplicableReason}`);
  return fileTextChangesToDocumentChanges(st, info.edits);
}

function diagnosticRequest(params, docContext, diagnosticsOf) {
  const { file } = docContext(params);
  const items = diagnosticsOf(file);
  return Array.isArray(items) ? { kind: "full", items } : items.then((list) => ({ kind: "full", items: list }));
}

function handleNotification(method, params, requireState, schedulePublish, finish, shutdownRequested) {
  switch (method) {
    case "initialized":
      return;
    case "exit":
      finish(shutdownRequested ? 0 : 1);
      return;
    case "textDocument/didOpen": {
      const st = requireState();
      const p = params;
      const file = st.normalize(fromUri(p.textDocument.uri));
      st.openDoc(file, p.textDocument.text);
      schedulePublish(file);
      return;
    }
    case "textDocument/didChange": {
      const st = requireState();
      const p = params;
      const file = st.normalize(fromUri(p.textDocument.uri));
      const last = p.contentChanges[p.contentChanges.length - 1];
      if (last)
        st.changeDoc(file, last.text);
      schedulePublish(file);
      return;
    }
    case "textDocument/didSave": {
      const st = requireState();
      const p = params;
      const file = st.normalize(fromUri(p.textDocument.uri));
      st.closeDoc(file);
      schedulePublish(file);
      return;
    }
    case "textDocument/didClose": {
      const st = requireState();
      const p = params;
      st.closeDoc(st.normalize(fromUri(p.textDocument.uri)));
      return;
    }
    case "workspace/didRenameFiles": {
      const st = requireState();
      const p = params;
      for (const f of p.files ?? []) {
        st.closeDoc(st.normalize(fromUri(f.oldUri)));
      }
      return;
    }
    default:
      return;
  }
}

function resolveWorkspaceTypescript(root) {
  let dir = path7.resolve(root);
  for (let i = 0;i < 40; i++) {
    const candidate = path7.join(dir, "node_modules", "typescript", "lib", "typescript.js");
    if (fs5.existsSync(candidate))
      return candidate;
    const parent = path7.dirname(dir);
    if (parent === dir)
      return;
    dir = parent;
  }
  return;
}
function loadTypescript(tsPath) {
  const req = createRequire2(tsPath);
  const target = tsPath;
  return req(target);
}
function runTsLspSidecar(input, output, opts = {}) {
  const log = opts.log ?? (() => {});
  const write = createFrameWriter(output);
  let typescriptPath;
  let reading;
  let state;
  let desk;
  let shutdownRequested = false;
  return new Promise((resolve6) => {
    let settled = false;
    const finish = (code) => {
      if (settled)
        return;
      settled = true;
      reading?.controller.abort();
      desk?.stop();
      resolve6(code);
    };
    function respond(id, result) {
      write({ jsonrpc: "2.0", id, result });
    }
    function respondError(id, code, message) {
      write({ jsonrpc: "2.0", id, error: { code, message } });
    }
    function notify(method, params) {
      write({ jsonrpc: "2.0", method, params });
    }
    function refuse(id, e) {
      respondError(id, e.rpcCode ?? RPC_INTERNAL_ERROR, e instanceof Error ? e.message : String(e));
    }
    function requireState() {
      if (!state) {
        throw Object.assign(new Error("server not initialized"), {
          rpcCode: RPC_SERVER_NOT_INITIALIZED
        });
      }
      return state;
    }
    function docContext(params) {
      const st = requireState();
      const p = params;
      const file = st.normalize(fromUri(p.textDocument.uri));
      const text = st.textOf(file) ?? "";
      const project = st.projectFor(file);
      const offset = p.position ? offsetAt(text, p.position) : 0;
      return { st, file, text, project, offset };
    }
    function handleRequest(id, method, params) {
      switch (method) {
        case "initialize": {
          const p = params;
          const firstFolder = p.workspaceFolders?.[0]?.uri;
          const root = path7.resolve(firstFolder ? fromUri(firstFolder) : p.rootUri ? fromUri(p.rootUri) : p.rootPath ?? process.cwd());
          const tsPath = p.initializationOptions?.typescriptPath ?? resolveWorkspaceTypescript(root);
          if (!tsPath) {
            throw Object.assign(new Error(`no resolvable 'typescript' package from workspace root ${root}`), { rpcCode: RPC_INTERNAL_ERROR });
          }
          const ts = loadTypescript(tsPath);
          typescriptPath = tsPath;
          const st = new SidecarState(ts, root);
          desk?.stop();
          state = st;
          log(`initialized: typescript@${ts.version} root=${root}`);
          const compiler = resolveWorkspaceCompiler(root);
          const door = compiler?.command !== undefined ? openCompilerDoor({ ...compiler, command: compiler.command }, root, st, log) : undefined;
          if (door)
            st.settled = (file) => door.settled(file);
          else if (compiler)
            log(`the workspace's typescript@${compiler.version} has no executable for ${process.platform}-${process.arch}; typescript@${ts.version} answers its diagnostics`);
          desk = openDiagnosticsDesk(st, door, notify, log);
          return {
            capabilities: {
              textDocumentSync: {
                openClose: true,
                change: 1,
                save: { includeText: false }
              },
              definitionProvider: true,
              referencesProvider: true,
              hoverProvider: true,
              documentFormattingProvider: true,
              documentRangeFormattingProvider: true,
              documentSymbolProvider: true,
              workspaceSymbolProvider: true,
              implementationProvider: true,
              typeDefinitionProvider: true,
              callHierarchyProvider: true,
              renameProvider: { prepareProvider: true },
              codeActionProvider: {
                codeActionKinds: [
                  "quickfix",
                  "refactor",
                  "source.organizeImports",
                  "source.removeUnusedImports",
                  "source.addMissingImports",
                  "source.removeUnused"
                ],
                resolveProvider: true
              },
              diagnosticProvider: {
                interFileDependencies: true,
                workspaceDiagnostics: false
              },
              workspace: {
                fileOperations: {
                  willRename: {
                    filters: [
                      {
                        pattern: {
                          glob: "**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}"
                        }
                      }
                    ]
                  }
                }
              }
            },
            serverInfo: { name: "mercury-ts", version: ts.version }
          };
        }
        case "shutdown":
          shutdownRequested = true;
          return null;
        case "textDocument/definition":
          return definitionRequest(params, docContext);
        case "textDocument/implementation":
          return implementationRequest(params, docContext);
        case "textDocument/typeDefinition":
          return typeDefinitionRequest(params, docContext);
        case "workspace/willRenameFiles":
          return willRenameFilesRequest(params, requireState);
        case "textDocument/formatting":
          return formattingRequest(params, requireState);
        case "textDocument/rangeFormatting":
          return rangeFormattingRequest(params, requireState);
        case "textDocument/references":
          return referencesRequest(params, docContext);
        case "textDocument/hover":
          return hoverRequest(params, docContext);
        case "textDocument/documentSymbol":
          return documentSymbolRequest(params, docContext);
        case "workspace/symbol":
          return workspaceSymbolRequest(params, requireState);
        case "textDocument/prepareCallHierarchy":
          return prepareCallHierarchyRequest(params, docContext);
        case "callHierarchy/incomingCalls":
          return incomingCallsRequest(params, requireState);
        case "callHierarchy/outgoingCalls":
          return outgoingCallsRequest(params, requireState);
        case "textDocument/prepareRename":
          return prepareRenameRequest(params, docContext);
        case "textDocument/rename":
          return renameRequest(params, docContext);
        case "textDocument/codeAction":
          return codeActionRequest(params, docContext);
        case "codeAction/resolve":
          return codeActionResolveRequest(params, requireState);
        case "mercury/moveToFile":
          return moveToFileRequest(params, docContext);
        case "mercury/projectUses": {
          if (!typescriptPath || !opts.readProjects)
            throw new Error("no TypeScript project reader available");
          if (reading)
            throw new Error("a dependent project read is already in progress");
          const input2 = projectUseInput(params, docContext, typescriptPath);
          reading = { id, controller: new AbortController };
          return opts.readProjects(input2, reading.controller.signal).finally(() => {
            reading = undefined;
          });
        }
        case "mercury/batchDiagnostics": {
          const files = params.files;
          return Array.isArray(files) && files.every((file) => typeof file === "string") ? desk?.batch(files) ?? [] : [];
        }
        case "textDocument/diagnostic":
          return diagnosticRequest(params, docContext, (file) => desk?.of(file) ?? []);
        default:
          throw Object.assign(new Error(`method not found: ${method}`), {
            rpcCode: RPC_METHOD_NOT_FOUND
          });
      }
    }
    const readChunk = createFrameReader((msg) => {
      if (msg.method !== undefined) {
        if (msg.id !== undefined && msg.id !== null) {
          const id = msg.id;
          try {
            const result = handleRequest(id, msg.method, msg.params);
            if (result instanceof Promise)
              result.then((value) => respond(id, value), (e) => refuse(id, e));
            else
              respond(id, result);
          } catch (e) {
            refuse(id, e);
          }
        } else {
          try {
            if (msg.method === "$/cancelRequest" && reading && msg.params?.id === reading.id) {
              reading.controller.abort();
              return;
            }
            handleNotification(msg.method, msg.params, requireState, (file) => desk?.schedulePublish(file), finish, shutdownRequested);
          } catch (e) {
            log(`notification ${msg.method} failed: ${String(e)}`);
          }
        }
      }
    }, (err) => {
      log(`protocol error: ${err.message}`);
      write({
        jsonrpc: "2.0",
        id: null,
        error: { code: RPC_PARSE_ERROR, message: err.message }
      });
    });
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

function flagEnv(name) {
  return process.env[name];
}

var PROJECT_READ = "--project-uses";
async function readProjects(input, signal) {
  const child = fork(process.argv[1], ["--lsp-ts-sidecar", PROJECT_READ], {
    execPath: process.execPath,
    execArgv: [],
    cwd: input.root,
    env: languageServerEnv(),
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    windowsHide: true
  });
  const reports = new Map;
  let reason = "the reader exited without an answer";
  const kill = () => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
  };
  const abort = () => {
    reason = "cancelled";
    kill();
  };
  const timer = startTimeout(() => {
    reason = "time limit";
    kill();
  }, 8000);
  const unregisterExit = registerSyncExit(kill);
  signal.addEventListener("abort", abort, { once: true });
  try {
    await new Promise((resolve6) => {
      child.on("message", (report) => reports.set(report.config, report));
      child.once("error", (error) => {
        reason = error.message;
        kill();
      });
      child.once("close", () => resolve6());
      child.send(input);
    });
    return input.configs.map((config) => reports.get(config) ?? { config, status: "not read", reason, uses: [] });
  } finally {
    stopTimeout(timer);
    signal.removeEventListener("abort", abort);
    unregisterExit();
    kill();
  }
}
async function answerOnce() {
  if (parentPort) {
    const input2 = workerData;
    const ts = loadTypescript(input2.typescriptPath);
    for (const config of input2.configs)
      parentPort.postMessage(readProjectUses(ts, input2, config));
    process.exit(0);
  }
  if (!process.send || !process.connected)
    process.exit(1);
  process.once("disconnect", () => process.kill(process.pid, "SIGKILL"));
  const input = await new Promise((resolve6) => process.once("message", resolve6));
  const worker = new Worker(process.argv[1], { argv: ["--lsp-ts-sidecar", PROJECT_READ], workerData: input });
  const sent = [];
  worker.on("message", (report) => {
    sent.push(new Promise((resolve6) => process.send(report, (error) => {
      if (error)
        process.exit(1);
      resolve6();
    })));
  });
  const [code] = await once(worker, "exit");
  await Promise.all(sent);
  process.exit(code);
}
async function runLspSidecarEntry() {
  if (process.argv[3] === PROJECT_READ)
    return answerOnce();
  const debug = flagEnv("MERCURY_LSP_DEBUG") === "1" || flagEnv("MERCURY_LSP_DEBUG") === "true";
  const code = await runTsLspSidecar(process.stdin, process.stdout, {
    readProjects,
    log: debug ? (line) => process.stderr.write(`[mercury-ts] ${line}
`) : undefined
  });
  process.exit(code);
}
await runLspSidecarEntry();
