# The language service: questions and refactors

Mercury speaks to the workspace's language servers: the built-in TypeScript
and JavaScript sidecar (`mercury-ts`, using the project's own `typescript`
package, else the one packaged with Mercury), the Python, C/C++, GDScript and
C# lanes, and any server an extension or `MERCURY_LSP_SERVERS` adds. Beyond
those, Mercury knows a catalogue of language servers: `mercury lsp list` shows
each as installed (with its binary) or absent (with its install remedy), and
`mercury lsp install <server>` shows that remedy, asks, runs exactly it and
reports where the binary landed. Mercury never installs a language server on
its own.

In a project on TypeScript 7, the sidecar takes diagnostics from that
project's own compiler, run as a language server, and everything else from the
TypeScript packaged with Mercury. The health check's IDE-hands row says which
compiler answers, for example
`typescript@6.0.3 · diagnostics by the project's typescript@7.1.0-beta`; where
the project's compiler has no executable for this machine it reads
`the project's typescript@7.1.0-beta has no executable for linux-x64, so 6.0.3 answers; run the project's install on this machine`.
`mercury://ide/typescript/project` gives the same words. A file that neither
its nearest `tsconfig.json` nor a project that one refers to lists keeps the
packaged compiler's answer, and a workspace with two compilers uses the one
nearest its root. Another program's write to a TypeScript 7 project's files,
a file it makes or removes there included, and to the files its compiler lists
for its program, a dependency's declarations under `node_modules` among them,
shows in diagnostics at the first ask made two seconds or more after the
sidecar last checked them on disk; a first file in a folder that held none of
the project's files shows at the first ask after its file list is 30 seconds
old. A package installed after an import of it failed shows in the first
diagnostics after it arrives.

`LspRead` asks those servers about definitions, references, types,
documentation, callers, callees, symbols, diagnostics and server status.
Those questions only read. The separate `check` operation runs commands
under the same permissions as Bash. A configured server is visible even
when unhealthy; `serverStatus` can explain the failure.

Six other tools work with the same servers:

| Tool | What it does |
| --- | --- |
| `LspRename` | Rename a symbol and every reference to it |
| `LspMoveSymbol` | Move a top-level declaration and rewrite its imports |
| `LspMoveFile` | Move a file or directory and update its imports |
| `LspCodeAction` | List, preview and apply fixes, refactors and source actions |
| `LspFormat` | Format a file or whole-line range, or organize imports |
| `LspRequest` | Send a raw protocol request; its answer is never applied |

On OpenAI from GPT-5.4, the language tools available at the start load in
full. Where a tool is deferred, `ToolSearch` loads its description and
schema, for example `{"query":"select:LspRename"}` for a rename.
The writing tools have no `operation` field;
their required arguments are part of their own schemas.

Discovery reads local configurations, installed binaries and bundled servers;
server processes start lazily. The TypeScript and JavaScript sidecar stops ten
minutes after its last request, which gives its memory back, and starts again
at the next file it claims; `serverStatus` shows it `stopped` in between.
`MERCURY_LSP=0` and `--lean` leave all seven tools out. A configured server
that fails remains visible through `LspRead`.

## Questions and diagnostics

Positions use the 1-based `line` and `character` that Read shows.

- `goToDefinition`, `findReferences`, `hover`, `goToImplementation`,
  `typeDefinition`, `incomingCalls` and `outgoingCalls` take `filePath`, `line`
  and `character`.
- `documentSymbol` takes `filePath`.
- `workspaceSymbol` takes `query`, optionally `limit` (default 50, at most 200)
  and `filePath` to choose a language server.
- `diagnostics` takes `filePath` for one file, or `paths` for files or
  directories. It checks distinct files in batches. On scans over 500 files
  it finishes the current batch after 30 seconds and gives a `cursor` if more
  remain. Set `limit` to request a smaller page of up to 200 files. Repeat
  the same paths with that cursor. A partial result starts
  with counts of checked and missed files; earlier batches are not repeated.
- `check` runs the project checker for `filePath` or `paths` (project roots or
  manifests, defaulting to the current directory when both are omitted).
  It uses the local `tsc` with `tsconfig.json`
  and no emit, or build mode for references; Cargo checks all workspace
  targets. Go runs `go build ./...` and `go vet ./...` per module. A
  `go.work` selects the local members; to select just one module, name
  its `go.mod`. Python uses Pyright's JSON report. C and C++ use
  `cmake --build` in a configured build directory. Each command needs
  the same permission as in Bash and is recorded as a check. The first
  line names what ran and what did not. Builds can run project code and
  write output; `diagnostics` does not run these commands.
- `impact` takes a `filePath` and optionally `line` and `character` to focus
  on one symbol, or `paths` for multiple changed files. Omit both to use the
  open transaction's changes since its last check, passed or failed. Before
  the first check this includes all changes recorded in that transaction.
  `impact` groups callers and uses by package, follows reverse project
  dependencies, and suggests commands without running them. For each test it
  gives the reason: a symbol reference, a change to the test itself, an import
  chain, the repository's test map or package membership. For an import chain
  it names the files in between; for the test map, the source pattern that
  matched. These suggestions do not prove runtime coverage. `limit` controls
  how many locations are shown (100 by default). When the report says you can
  continue, repeat the same request in the same session. Mercury checks
  previously read files and shows the next locations. It reads up to 24
  symbols and eight dependent TypeScript programs per call, with a 20-second
  time limit. If the report reaches the 256-chunk cap, ask about fewer
  files or give a line and character to focus on one symbol.
  Test selection reads declared test folders and patterns, including Node
  scripts, Jest and Vitest settings, pytest file names, Go build constraints
  and Cargo integration targets. A package without a declared test run falls
  back to common test names. Mercury reports limits such as settings it
  cannot read without executing the configuration.
  The answer names dependent TypeScript programs that only see declarations
  or could not be read and reports incomplete language-server results.
- `serverStatus` lists each server's state, restarts, last error and capabilities;
  optional `filePath` marks the server that covers it.

An advertised argument an operation does not read is ignored. Every named
read path takes the ordinary read-permission check.

A diagnostics result says whether a server checked the files. A failed start,
an unanswered request or an uncovered file is not a clean report: the answer
names the cause and what helps. Finding zero symbols is a normal result.

After three consecutive server faults for the same call in the same situation,
Mercury pauses that call. A changed named file or server state sends it again
at once; otherwise the answer gives the retry time. The pause starts at 60
seconds after the third failure and grows to at most five minutes. Argument,
path and apply refusals do not count, nor does an interruption. A successful,
unchanged or indeterminate answer clears the call's fault count.

A failed server start has its own 15-second to five-minute backoff. Calls during
that backoff do not count as new starts or extend it. An explicit restart or `/extensions reload` allows a fresh start; when
`rust-analyzer` cannot start because its `rustup` component is missing, the
failure names `rustup component add rust-analyzer` and the next call tries again
without waiting for the 15-second backoff.

From the composer, `/lsp status` prints the `serverStatus` rows and `/lsp
restart <server>` stops and starts one server at once; `/lsp restart` alone
restarts the whole language service for the workspace, re-reading its
configuration, and each server then starts on the first file it claims. A name
that is not configured is refused with the roster.

## Map source files to tests of the built product

Some tests exercise the built product. They start the server, run the
command-line program or load a compiled file, and import none of the source
they cover, so `impact` cannot reach them through imports. A repository names
them in `.mercury/test-map.json`:

```json
{
  "schema": 1,
  "areas": [
    { "sources": ["src/server/**", "schema/*.sql"], "tests": ["e2e/api.test.mjs", "e2e/smoke"] },
    { "sources": ["crates/cli"], "tests": ["e2e/cli/**"] }
  ]
}
```

Each area lists `sources` and `tests` as paths or patterns from the repository
root, with `/` between folders. A path without a wildcard names a file or a
whole folder. The file may hold comments. It holds no command: a mapped test
runs the way its own project already runs it.

When a changed file lies in an area's sources, `impact` lists the area's tests
under `Tests .mercury/test-map.json declares`, each with the source pattern
that matched. It suggests the run that collects them (Node scripts, Jest,
Vitest, Bun or pytest), their Go package, or their Cargo integration target.
The source can be in any language: a Rust crate or a schema file can map to
Node or pytest tests.

A mapped test that also changed, uses a changed symbol or imports the change
keeps that reason and is listed once. A mapped test that otherwise only shares
a package with the change is listed as declared.

The combined check of `finish` and of a fold selects tests for the files both
contributors changed and for the files where their changes meet. It also takes
the mapped tests of those files: at most eight, in the order the map lists
them, and only those collected by a main Jest, Vitest, `node --test` or pytest
run that the Test tool can repeat. A configured `fold.verifyCmd` takes
precedence. Mercury does not build the product first. A mapped test must
build or find what it needs, as it does under the project's own test command.

`impact` says under `Limits` what the map could not give:

- the file is not JSON or not of the shape above; it then declares nothing;
- a path that is absolute, starts with `~` or `!`, or holds `..` or a
  backslash; it is skipped;
- a test path or pattern that matches no file;
- a named file that no declared test run collects;
- a file the session may not read;
- a CTest file, since CTest selects tests by target rather than by file;
- paths longer than 256 characters, or more than 64 areas, 32 paths in one
  list or 400 matching files; extra entries are left out.

The map is read under the session's read permission, like any other file, and
only in a folder you have trusted with project settings enabled. Otherwise
`impact` says that it was not read.

## Preview, then apply

`LspRename`, `LspMoveSymbol`, `LspMoveFile`, `LspCodeAction` and `LspFormat`
preview until `apply: true` is passed.

- The preview writes nothing. It lists each edit's file, 1-based range and
  before/after text, with up to 40 edits per file and any omitted edits counted.
  The output also carries the edit rows and a `plan: lsp-…` token for the exact
  edit set.
- With `apply: true` and `plan`, the tool writes exactly the previewed edits.
  A touched file changed since the preview refuses the whole apply.
- Without `plan`, apply requires current read knowledge covering every touched
  line of every edited file. A missing or stale read refuses the whole apply
  and names the files and lines to read.
- The same permissions, journaled commit walk, drift checks, file-history
  snapshots and change receipts as Edit protect the writes. After writing,
  read state is refreshed, servers are synchronized and diagnostics reported.

A refused apply writes nothing. A file move whose server returns no import
updates previews that fact; it may then move the path without an edit token.

## `LspRename`: rename a symbol across the workspace

Pass `filePath`, `line`, `character` and `newName`, pointing at any occurrence
of the name. The server includes declarations, imports, re-exports, JSX tags
and attributes, and JavaScript references in the same project. A comment or
string containing the name is not a reference.

The TypeScript sidecar checks the proposed name and refuses a reserved word,
a collision, a captured binding or a rename the language service itself
rejects. The answer carries the reason and position.

Example: `LspRename {"filePath":"/repo/src/core/greeting.ts","line":8,
"character":17,"newName":"craftGreeting"}` previews. Repeat those arguments
with `"apply":true` and the returned `plan` to write them.

## `LspMoveSymbol`: move a declaration to another file

Pass `filePath`, `line` and `character` at the declaration's name, plus
`targetPath`. The move and its reference edits use one plan.

- TypeScript and JavaScript: move a top-level function, class, interface,
  type, enum or variable to a new or existing file, rewriting its imports.
- Rust: move a top-level function, type, trait, constant or static into an
  existing module in the same crate or a new child module. For example, move
  a function from `src/shapes.rs` to `src/report.rs` or `src/shapes/measure.rs`.
  Mercury uses `rust-analyzer` to update references and preserve public paths.
  It refuses a move when it cannot keep a dependency visible from the target.
- Go: `gopls` moves a declaration to another file in its package. With
  `gopls` v0.25 or later it can also move a declaration to another package
  in the workspace and update callers. Mercury prepares the edits in a
  private copy. A move that would break a build constraint, make an import
  illegal or hide a name is refused.
- C and C++: `clangd` moves a function body between its declaration and its
  out-of-line definition, not to an arbitrary file. Point at the function
  name and name the matching source or header. Use a project index with
  `compile_commands.json` for reliable results.
- Python: move a top-level function, class or constant to a `.py` module
  in the same workspace. Rope plans the move and updates Python imports
  and references. The destination can be a new file in an existing package.

## `LspMoveFile`: move a file or directory with its imports

Pass `filePath` and `newPath`. The destination must not exist. The tool asks
claiming servers for import updates, previews them and applies the edits and
move together. Directory moves find claimants from the files they contain.
A move touching imports in more than 100 files is refused; split it into
smaller steps.

## `LspCodeAction`: fixes, refactors and source actions

Pass `filePath`, `line` and `character`, optionally `endLine` and
`endCharacter`. The list names each action with a stable `actionId`.

- To skip the list, give `refactor` instead of an action selector. For
  example, `LspCodeAction {"filePath":"/repo/src/lib.rs","line":3,
  "character":13,"endCharacter":18,"refactor":"extractFunction",
  "newName":"offset","apply":true}` extracts the selected code and names
  the new function. Positions are one-based; the end is exclusive.
- Rust and Go support `extractFunction`, `extractVariable` and `inline`
  where offered. `extractMethod` uses a receiver. With Go, point at a
  parameter for `removeParameter` (unused), `moveParameterLeft` or
  `moveParameterRight`. Use gopls v0.19 or later for variable inlining.
- C and C++: use `extractFunction` or `extractVariable` where offered. `clangd`
  does not inline a call or change a signature. Moving a body into a header
  changes the definition, not the calls.
- Python: give `newName` for `extractFunction`, `extractMethod` or
  `extractVariable`. Use `inline` at a call or variable. For a simple
  signature, select a parameter to remove or move it, or point at the
  function name with `refactor: "addParameter"`, `newName` and a `value`
  expression for existing calls. For example, `"value":"0"` adds a zero
  argument. Use ChangeSet for annotated or variadic parameters.
- Python refactors use the optional Rope pack or Rope 1.16.0 installed in
  the project's Python: the `MERCURY_PYTHON` pin, the active or project
  venv, else `python3` or `python` on PATH, else the Python Mercury ships.
  Without Rope, the refusal names the Python Mercury ran and the command
  that installs Rope into it. A Python without pip, such as a venv made
  with `--without-pip`, gets no command: the refusal says it has no pip.
  The Python Mercury ships cannot install packages, so then the refusal
  asks for a Python 3 of your own. Mercury installs nothing. It asks Rope
  for edits on a temporary copy of readable Python sources and uses the
  language server for diagnostics.
- With current read coverage, `apply: true` writes a named change directly.
  Otherwise it returns the preview and plan. The answer names any changed
  file that could not be checked and reports errors and warnings.
- `kind` filters quick fixes, refactors or source actions such as
  `source.organizeImports`, `source.addMissingImports`,
  `source.removeUnusedImports` and `source.removeUnused`.
- `actionId` without apply previews the action's edits and plan.
- `apply: true` with an action selector applies it; a kind that leaves exactly
  one action can select that action itself. `actionIndex` is positional;
  `actionId` is the safer selector.
- A command-backed action runs in a separate read-only server on supported
  macOS and Linux hosts. Mercury captures one workspace edit for the same
  preview and apply checks. If confinement is unavailable, or the command
  returns no edit or multiple edits, nothing is applied.

## LspFormat and LspRequest

`LspFormat` takes `filePath`. Give both `line` and `endLine` to format an
inclusive range of whole lines, or neither for the whole file.
`organizeImports: true` works on the whole file and cannot be combined with a
range. Python formatting uses ruff when installed. Already formatted files
come back unchanged.

`LspRequest` takes `filePath`, `method` and optional JSON-text `params`. Params
are sent as given; document and position fields are not filled in. The tool
always takes write permission.
Known edit-class methods are refused in favor of the typed tools, and nothing
returned by a raw request is applied.

## Saved tool-family settings

`LSP` is a setting-family selector for all seven language-service tools. A
tool-wide allow, ask or deny rule, an allowed/blocked CLI tool list, an agent's
tool list, or a capability kill using that selector covers the whole family.
Name individual tools to narrow it. Content-qualified rules do not acquire
family semantics.

A hook's `match`, including a pipe-separated list, uses the same family
selector. A regular-expression match keeps its regex meaning; a startup note
identifies one that matched the family name but matches none of its tools.
Hook payloads carry the actual tool name and input; only `LspRead` takes an
input `operation`. Result objects retain the engine operation,
edits, plan and change-view fields.

## JavaScript projects

The sidecar finds the nearest `tsconfig.json` or `jsconfig.json`. A
`jsconfig.json` project is analyzed whole, so a rename reaches references in
other JavaScript files. A file under neither belongs to an inferred project
holding the files the session has opened.
