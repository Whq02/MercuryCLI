# Mercury — build notes

Mercury builds from source into one self-contained, node-targeted ESM bundle.
`build.ts` is the whole build: a `Bun.build` call with a small resolver
plugin, a set of `define` constants, post-build payload vendoring, in-build
integrity tripwires, and a machine-readable artifact manifest. There is no
macro layer and no source transform — the source is what builds.

This file covers the build, packaging, vendored payloads, launchers, and
runtime constraints. The running product's surface (boot, update, recovery)
is `docs/TERMINAL-RUNTIME.md`.

## The build command

```sh
bun run setup        # once; bun install + the vendored packs (network)
bun run build.ts     # -> dist/mercury.mjs + manifest.json + vendor payloads
node dist/mercury.mjs --version    # "Mercury <package.json version>"
```

`MERCURY_BUILD_OUTDIR` redirects the output directory, so a harness can
build into scratch space without touching the live `dist/`.

The build does not type-check. The type floor is `bun run typecheck`,
documented below.

## Outputs

A successful build writes, under `dist/`:

- `mercury.mjs` — the product bundle (entrypoint `src/boot/entrypoints/cli.tsx`;
  `target: 'node'`, `format: 'esm'`, minified, no sourcemap).
- `verify-artifact.mjs` — the shipped provenance verifier, a second bundle
  from `src/platform/update-channel/verifyArtifactStandalone.ts`. It is the
  one compiled verification implementation: release archives ship it beside
  the bundle, the packaged launchers run it on interactive boots (warn-only),
  `scripts/release/package.mjs` imports the staged copy as its signing
  library, and `/health` runs the same source in-bundle.
- `shell-parent-guard.mjs` — the tool-shell parent guard, a small bundle
  from `src/boot/entrypoints/shellParentGuard.ts`. Every tool shell is spawned
  through a guard process that reaps the shell's tree when the product dies;
  the product boots the guard from this bundle when it sits beside
  `mercury.mjs`, and from `mercury.mjs` itself otherwise (the same code, a
  far slower start: the whole product bundle loads for each shell).
- `session-job.mjs` — a session's process job on Windows, a small bundle from
  `src/boot/entrypoints/sessionJobHold.ts`. A session loads it before it starts
  anything, so it joins its own job without waiting for the product bundle;
  run from source, the entry module itself is loaded.
- `crew-board.mjs` — the crew board bundle from
  `src/crew/board/implementation.ts`.
- `local-engine.mjs` — the bundle of Mercury's local engine from
  `src/boot/entrypoints/localEngine.ts`.
- `splash.mjs` and `splash-core.mjs` — the enter-screen pair copied from
  `assets/splash/`.
- `manifest.json` — the artifact manifest (below). Written only when the
  whole build succeeds; a stale manifest and a stale `verify-artifact.mjs`
  are removed at build start, so absence always means "do not ship".
- `.build-tree` — the git tree hash of the tracked content the bundle was
  built from. Computed at bundle start (a mid-build edit can only cause a
  cache miss, never a false hit), written only on success. Consumers: the
  health check's build-fresh row and the gate's dist cache. Best-effort: a
  non-git checkout gets no stamp.
- `bundled-packages.json` — the packages the bundles carry: every package
  with a module in the module list (Bun's metafile) of the builds above, of
  the splash pair and of the launcher packed with a vendor payload, each with
  its version, licence identifier, folder and the bundles that carry it. The
  build fails, naming the package, when one has neither a licence file of
  its own nor a hand entry in `PACKAGE_LICENCES`
  (`scripts/distribution/sourceAttributions.ts`). Removed at build start; it
  does not ship, and `THIRD_PARTY_NOTICES.md` is generated from it.
- `vendor/…` — the vendored payloads (below).

## Runtime contract — three truths, never one number

| Truth | Value | Owner |
|---|---|---|
| Build runtime | Bun 1.4.5 (the CI workflows pin the exact version) | `build.ts`; `.github/workflows/*.yml` |
| Shipped-bundle runtime | Node, supported range `>=26.14.0 <27` | `src/platform/node-runtime/nodePolicy.ts` is the single policy owner; `package.json` `engines.node` is its machine-readable projection, held equal mechanically |
| Calibration runtime | the exact patch in `.node-version` (development and CI reproduction; may advance within the major independently) | `.node-version` |

Enforcement: the entrypoint evaluates the runtime policy as its first
step, so every route — interactive, headless, `acp`, `daemon`, raw
`node dist/mercury.mjs` — receives the same non-zero refusal on an
unsupported Node. Bun-hosted
execution is exempt by name: bun is the build runtime, and its node-compat
version string is not the product's runtime claim. The manifest `node`
field and the packaged launchers project the range from the one owner.

## Module resolution (the build plugin)

- **`color-diff-napi`** — the one native-bare alias: `STUB_MAP` (and the matching `tsconfig.json` `paths` entry) resolves it to the pure-TS port at `src/platform/native/color-diff` (a drop-in surface for highlighted diffs).

- **`src/…` absolute specifiers** — the source mixes relative imports with
  bare `from 'src/foo/bar.js'` specifiers. An `onResolve` maps the `src/`
  root into the work tree, probing `.ts/.tsx/.js/.jsx/.mjs/.cjs/.json` and
  `/index.*` (bun does not auto-probe extensions for plugin-returned paths).
- **`jsonc-parser`** — redirected to the package's ESM build
  (`lib/esm/main.js`). Its UMD main passes `require` into a factory, which
  survives bundling as a real runtime `require('./impl/…')` and kills a
  single-file artifact. The vscode-family language services are deep-imported
  `/lib/esm` at source for the same reason.
- **Text loaders** — `.md`, `.txt`, `.sh`, `.py`, `.html`, `.xml`, `.dot`
  import as strings (bundled skills import their documentation and helper
  assets as text; code-module extensions stay real code).

## Build-time constants

`MACRO` is a `define` global; the zero-import `--version` fast path reads
`MACRO.VERSION`. One version root: `package.json` is the authority, the
build injects it, and the banner, manifest, release archives, and CLI all
render the same value.
Same pattern for the repository URL: `MACRO.PACKAGE_URL` derives from
`package.json` `repository.url`, and the update channel resolves its
release slug from it — never a second hand-held literal. A missing
`engines.node` or an unrecognized `repository.url` fails the build.

Also defined: `process.env.NODE_ENV = 'production'`. Beta-only API request
shapes (deferred tool loading — a shape the production API and proxy
providers reject) are baked off at source.

## Self-containment

`dist/mercury.mjs` runs where no `node_modules` exists — release archives
and the deployed runtime both copy it out of the tree. Three
in-build tripwires fail the build rather than ship a bundle that only works
in the repository:

### zod

Every resolvable package is inlined; nothing is `external`. The tripwire
scans the emitted bundle's import graph (`Bun.Transpiler.scanImports` — an
AST scan, because bundled skill documentation contains import statements as
prose) and fails on any bare static package import. Bare dynamic imports are
the sanctioned lazy-degradation seam for optional dependencies that fail at
call time with their own remedy, pinned to an explicit allowlist
(`cli-highlight`, `image-processor-napi`, `kerberos`, `plist`,
`proxy-agent`, `yauzl`); a new one forces a conscious decision in `build.ts`.
`sharp`'s module-scope loader throws when no prebuilt binding resolves, so
it is imported lazily everywhere — a missing binding degrades image work at
call time instead of killing boot.

Behavioral coverage: `bun run artifact:smoke` copies the bundle to a fresh
temp dir with a fresh HOME and minimal PATH and drives `--version`,
`--help`, and `health --json` on plain node.

### undici

A `require` through a `createRequire(import.meta.url)` handle is opaque to
the bundler: it survives as a real runtime lookup beside the artifact, where
it can only throw `MODULE_NOT_FOUND`. The rule: a handle anchored on
`import.meta.url` may require node builtins and relative paths only —
packages are imported statically or through the module-scope `require` the
bundler inlines. Handles anchored on a workspace or vendor path (the
TypeScript facility, the grammar engine, the sidecars) are deliberate
out-of-bundle resolution and are not scanned. The tripwire scans `src/` and
fails the build on a bare package required through an `import.meta.url`
handle.

The failure mode this closes is a silent boot stall; its loud-failure
counterpart lives in the runtime: a module-load failure on the boot path
restores the terminal, prints a card, and exits 1.

### No build-host trace

Bundled CommonJS modules receive a literal `__filename` holding the absolute
build-time path — the build host's user name and checkout directory would
otherwise ship in every artifact. The build rewrites those literals to a
neutral virtual location (`/mercury/vendor/…`) and then fails if the build
root appears anywhere else in the bundle. Two hosts building the same tree
produce the same bytes at this seam.

### ASCII source

Node keeps a module's whole text at two bytes a character once one character
in the file is not ASCII, and it keeps that text for the life of every process
that loads the file. The build therefore writes each character past ASCII in
every `.mjs` file Mercury builds (`mercury.mjs`, its chunks, the standalone
bundles, `splash.mjs`, and `splash-core.mjs`) as an escape (`settledCliSource`
in `scripts/build/cliChunks.ts`): in a string, a template, a regular expression
and a name, where the escape means the same, and in a comment. It fails when
one is left, which is a character in a template a tag reads raw
(`String.raw`); write that one as the escape the text's reader takes. The
NOTICE stamp is ASCII for the same reason. Vendored upstream modules under
`dist/vendor/` stay byte-for-byte as published.

## Vendored payloads

`Bun.build` produces only JavaScript; the post-build steps place the binary
and asset payloads the runtime expects beside it. `dist/manifest.json`
records each one either as `vendored: true` with its version and digest, or
as `vendored: false` with a remedy — plus a `degraded` list naming every
absent capability. A build never downloads anything: vendor caches are
prepared by explicit `scripts/vendor/fetch-*.ts` commands and re-verified
against their checked-in lock files before a byte is consumed.

- **ripgrep** (load-bearing — the build fails without it). The runtime
  resolver (`src/platform/shell/ripgrep.ts`) expects
  `dist/vendor/ripgrep/<arch>-<platform>/rg` (`rg.exe` on win32) and spawns
  it for every Glob/Grep. Source priority: `@vscode/ripgrep` (devDependency;
  its postinstall downloads a platform binary), then a system `rg`
  (`/opt/homebrew/bin/rg`, then `which rg`), else the build fails.
  `MERCURY_BUILD_ALLOW_NO_RG=1` is the explicit degraded-developer-build
  opt-in: loud warning, `search.vendored: false` in the manifest, and the
  runtime suppresses Glob/Grep from the tool catalog until an rg appears
  (a live probe). `MERCURY_BUILD_NO_VENDOR_RG=1` forces the no-binary
  condition.
- **Node runtime** (optional at build, carried by every release archive). The
  host platform's official nodejs.org build — the runtime binary and its
  LICENSE — at the fixed path `dist/vendor/node/` (`bin/node`; `node.exe` on
  Windows), so a release install needs no Node on the machine. A Linux pack
  also carries `lib/libatomic.so.1` with its licence texts, and its `bin/node`
  is nodejs.org's program with one dynamic entry added (`DT_RUNPATH
  $ORIGIN/../lib`, written by `scripts/vendor/elfRunpath.ts`), so that it
  finds that library wherever the pack lies; the lock records the program's
  sha256 as the archive holds it and as the pack carries it.
  Truth is `vendor/node.lock.json` (one archive + sha256 per platform, every
  digest from that version's `SHASUMS256.txt`; the version equals
  `.node-version`); the cache is reproduced by
  `bun run scripts/vendor/fetch-node.ts` (`--check` = no-network validity;
  `--platform <p>` / `--all` prepare other platforms' caches). The manifest's
  `runtime` record carries version · platform · the archive digest · the
  shipped binary's digest; the launchers resolve `MERCURY_NODE`, then this
  directory, then a PATH node. Absent ⇒ degraded `runtime` (the launchers fall
  back); a PRESENT cache that mismatches the lock fails the build and names
  the fetch command. `MERCURY_BUILD_NO_VENDOR_NODE=1` forces the degraded arm.
- **Native library** (optional at build; BUILT, never fetched). Node-API
  files compiled from the `native/` cargo workspace (the `native/crates/napi`
  facade over `native/voice`, `native/whisper`, `native/desktop` and
  `native/embed`) by `bun run scripts/vendor/build-native.ts` (a step of
  `bun run setup`) into `vendor/native/<platform>/`:
  `mercury_native.<platform>.node` (the terminal hand-back and the semantic
  embedder), `mercury_native_voice.<platform>.node` (voice capture, cpal),
  `mercury_native_whisper.<platform>.node` (the on-device transcriber,
  whisper.cpp through cmake) and `mercury_native_desktop.<platform>.node`
  (the desktop driver for computer use), with every linked crate's licence
  text under `licenses/`, a `NOTICES.json` crate inventory that also names
  the Rust standard library the toolchain links into every file (at
  `rustc`'s release, its MIT and Apache-2.0 texts from
  `vendor/rust-std-licences/` under `licenses/std-<release>/`), and a manifest
  carrying each file's sha256 and the digest of the sources it was built
  from. One run builds every file it can; `--pack voice`, `whisper`,
  `desktop` or `embed` names a file whose failure fails the run, and with
  none named any file's failure does. A file whose tools are missing is
  skipped loudly and fails nothing: no cargo, or for the transcriber no
  cmake. `--check` = no-cargo
  validity. The build copies the files for the platform it builds to
  `dist/vendor/native/<platform>/`, stamps each with the release version,
  and records them as the manifest's `voiceInput`, `onDeviceTranscriber`,
  `desktopDriver` and `semanticEmbedder`. Absent ⇒ degraded `voice-input`
  (the runtime falls back to sox/arecord/ffmpeg on PATH, else the composer
  says no backend), `on-device-transcriber` (voice is unavailable),
  `desktop-driver` (the Computer tool refuses by name) or
  `semantic-embedder` (memory runs word match only); a PRESENT pack whose
  manifest disagrees with its bytes or with the current `native/` sources
  fails the build and names the build command.
  `MERCURY_BUILD_NO_VENDOR_VOICE=1`, `MERCURY_BUILD_NO_VENDOR_WHISPER=1`,
  `MERCURY_BUILD_NO_VENDOR_DESKTOP=1` and `MERCURY_BUILD_NO_VENDOR_EMBED=1`
  force those arms. The release packager treats `voice-input` and
  `desktop-driver` as publishable degradations: an archive whose packaging
  host could not build those files still ships, honest.
- **Bash pack** (optional at build on macOS and Linux; BUILT, never fetched
  as a binary). GNU bash at the version `vendor/bash.lock.json` pins, the
  shell the Bash tool runs there. `bun run scripts/vendor/build-bash.ts` (a
  link of `bun run setup`) downloads the GNU release tarball and its official
  patches, verifies each sha256 against the lock, and builds into
  `vendor/bash/<platform>/`: the binary, the licence text (`COPYING`,
  GPL-3.0-or-later), a `SOURCE` note naming the tarball, the patches and the
  flags, on Linux the libc's licence text, and a manifest carrying the
  binary's sha256 and the lock's digests. A Mac builds with the Xcode command
  line tools (the Intel pack with `-arch x86_64` under Rosetta); a Linux pack
  is a static build inside the builder image the lock pins, under docker;
  `--target <release target>` and `--all` build for other platforms. The
  build copies the SHIP platform's pack to `dist/vendor/bash/<platform>/` and
  records it as the manifest's `bash`. Absent ⇒ degraded `shell-bash` (the
  Bash tool runs the system's bash, then the bundled engine); a PRESENT pack
  that disagrees with its bytes or with the lock fails the build and names
  the build command. No compiler or no docker ⇒ the script skips loudly
  (exit 0). `--check` = validity against the lock.
  `MERCURY_BUILD_NO_VENDOR_BASH=1` forces the degraded arm. The release
  packager requires the pack on the four macOS and Linux targets.
- **Bash pack for Windows** (optional at build; FETCHED, the one bash pack
  that is not built). GNU bash as the MSYS2 project packages it, with the
  MSYS2 runtime and the programs a command names: the nineteen packages
  `vendor/bash.lock.json` pins in its `msys2` block, each with its size,
  sha256 and source package. `bun run scripts/vendor/fetch-bash-win.ts` (a
  link of `bun run setup`; on a Mac or Linux host it fetches nothing unless
  `--platform win-x64`, `--target windows-x64` or `--all` names a Windows
  pack) downloads them into `vendor/bash/archive/msys2/`, checks every size
  and sha256 before a file is opened, and lays out `vendor/bash/win-x64/`
  and `win-arm64/` (the same x86_64 programs): `usr/bin`, `etc/fstab` and
  `etc/nsswitch.conf` from the lock, the licence texts under `licenses/`,
  `NOTICES.json`, a `SOURCE` note and a manifest carrying the count of files
  and the digest of the tree. `--check` = validity against the lock,
  `--offline` = the cache alone, `--sources` = every source package into the
  cache as well. The build copies the SHIP platform's pack to
  `dist/vendor/bash/<platform>/` after checking the tree digest; absent ⇒
  degraded `shell-bash` (the Bash tool runs an installed bash 5, then the
  bundled engine). The release packager requires the pack on the two Windows
  targets and holds every bash pack by its tree digest.
- **debugpy** (optional). The Python debug adapter, an extracted wheel under
  `dist/vendor/debugpy/`. Truth is `vendor/debugpy.lock.json`
  (version · wheel · sha256 · adapter entry); the local cache is reproduced
  by `bun run scripts/vendor/fetch-debugpy.ts` (`--check` = no-network
  validity). No cache ⇒ the build succeeds degraded
  (`python-debugger`) and the runtime falls back to an installed debugpy
  module. `MERCURY_BUILD_NO_VENDOR_DEBUGPY=1` forces the degraded arm.
- **Pyright** (optional). The Python language server, an extracted npm
  tarball under `dist/vendor/pyright/` (pure JS under Mercury's node
  prerequisite — it analyses the operator's selected Python environment; no
  Python runtime is bundled). Truth is `vendor/pyright.lock.json` (sha512);
  cache via `bun run scripts/vendor/fetch-pyright.ts` (`--check`
  supported). Absent ⇒ degraded `python-intelligence` with a PATH
  `pyright-langserver` fallback. `MERCURY_BUILD_NO_VENDOR_PYRIGHT=1` forces
  it.
- **js-debug** (optional). The Node/TypeScript debug adapter
  (vscode-js-debug's DAP server), an extracted release tarball under
  `dist/vendor/js-debug/` (pure JS under Mercury's node prerequisite; a
  multi-session adapter — the debugger's child-session road drives it).
  Truth is `vendor/js-debug.lock.json` (version · tarball · sha512); cache
  via `bun run scripts/vendor/fetch-js-debug.ts` (`--check` supported). The
  build writes a one-line `{"type":"commonjs"}` `package.json` into the
  vendored tree so node classes the CJS server correctly under any ancestor
  scope. Absent ⇒ degraded `js-debugger`, and the runtime falls back to
  `MERCURY_JS_DEBUG_DAP` or a `~/.js-debug` unpack; a PRESENT cache that
  mismatches the lock fails the build and names the fetch command.
  `MERCURY_BUILD_NO_VENDOR_JSDEBUG=1` forces the degraded arm.
- **TypeScript compiler** (optional). `dist/vendor/typescript/` — the
  single-file compiler from the repo's own pinned devDependency, with
  LICENSE, a `vendor.json` stamp, and a `{"type":"commonjs"}` `package.json`
  scoping the directory (a `"type":"module"` above `dist/` would otherwise
  make `require()` read the CJS compiler as an empty ESM namespace). Serves
  projects that carry no `typescript` of their own; the runtime prefers the
  workspace compiler. Absent ⇒ degraded `structural-intelligence`.
  `MERCURY_BUILD_NO_VENDOR_TYPESCRIPT=1` forces it.
- **tree-sitter grammar engine** (optional). `dist/vendor/treesitter/` —
  the WASM loader, runtime, and exactly the grammar files the declarative
  registry names (`src/platform/grammars/grammarRegistry.ts` — the same
  module the runtime routes with). Two sources: the
  `@vscode/tree-sitter-wasm` devDependency, and a cherry-picked grammar pack
  whose cache is verified per-file by sha256 against
  `vendor/grammars.lock.json` (`bun run scripts/vendor/fetch-grammars.ts`).
  Per-grammar licence notices travel with the artifact
  (`GRAMMAR-NOTICES.json`). A missing pack cache degrades honestly
  (`structure-polyglot-extended`) while the devDependency grammars still
  ship; a failed copy removes the whole directory rather than leaving a torn
  engine. WASM is platform-independent — one asset set serves every
  platform. `MERCURY_BUILD_NO_VENDOR_TREESITTER=1` and
  `MERCURY_BUILD_NO_VENDOR_GRAMMARPACK=1` force the degraded arms.
- **Image-processor pack** (optional at build; from the repo dependency,
  never fetched). sharp's prebuilt binding and the libvips library it links
  arrive with `bun install` as the platform's `node_modules/@img/*`
  packages; the build copies them to
  `dist/vendor/image-processor/<platform>/` with a `vendor.json` stamp and
  records them as the manifest's `imageProcessing` (sharp and libvips
  versions). The runtime arms the pack beside the bundle before the first
  image decode. Absent ⇒ degraded `image-processing`, and the runtime takes
  the pure-JavaScript image road (PNG and BMP shrink; other formats pass
  through unshrunk); the release packager refuses to publish that
  degradation, so an archive packaged from this tree carries the pack.

## The NOTICE stamp

Both `mercury.mjs` and `verify-artifact.mjs` receive a composed NOTICE head (`src/platform/product/legalNotice.ts`):
product identity, the named text slots (absent until written — never
placeholdered), and the third-party attribution pointer. Stamped
before the manifest is written so `bundleBytes`/`bundleSha256` describe the
shipped bytes; self-checked in-build (`BUILD OK` is impossible with a stale
or missing stamp). Version-only — no dates — so
reproducible-build comparisons are unaffected.

## The artifact manifest

`dist/manifest.json`, schema 2: `{schema, jsonQuery, name, version,
buildTime, buildTree, bundle, bundleBytes, bundleSha256, localEngine,
target, node, selfContained, search, pythonDebugger, pyright, jsDebug,
runtime, pythonRuntime, splash, voiceInput, desktopDriver, shellEngine,
bash, onDeviceTranscriber, semanticEmbedder, typescript, treeSitter,
imageProcessing, documentLibraries, degraded}`. `bun run artifact:smoke` asserts every claim against the real
files. The runtime tool catalog does not read it — it probes the real
binary state live, which agrees by construction since both derive from the
same vendored files. `bundleSha256` names the exact bundle bytes;
`scripts/ops/deploy-runtime.sh` recomputes it and refuses a mismatch, so a
tampered or torn bundle cannot deploy silently.

## Reproducible-build seams

The build stamp resolves `MERCURY_BUILD_TIME` (ISO string), then
`SOURCE_DATE_EPOCH` (seconds), then the wall clock.
`MERCURY_BUILD_MINIFY=oracle` keeps whitespace and syntax minification
(dead-branch elimination unchanged) but preserves identifiers, because the
full minifier's identifier renamer is nondeterministic across identical
inputs. `scripts/build/dist-compare.sh` builds the current tree with a
pinned stamp into scratch and prints the bundle hash — equal hashes are
proof of no change; differing hashes are inconclusive (the bundler is not a
pure function of its input).

## Packaging and launchers

`node scripts/release/package.mjs --target <linux-x64|linux-arm64|macos-arm64|macos-x64|windows-x64|windows-arm64>`
assembles one platform archive and then proves the friend path on the spot
(unpack into a directory with spaces, no repo or bun nearby, `--version` —
once with no node on PATH, on the vendored runtime alone — `--help`, a
missing `MERCURY_NODE` refusing by name, no dev residue). Contents: the
bundle, `manifest.json`, the platform ripgrep, the platform Node runtime
(`vendor/node` — a fresh machine needs only git), the platform launcher
(`mercury`, or `mercury.exe`, `mercury.cmd` and `mercury-launch.ps1`), the enter-screen pair
(`splash.mjs` + `splash-core.mjs`, canonical in `assets/splash/`),
`verify-artifact.mjs`, optional install scripts, `README-FIRST.md`,
`NOTICES.md` (the generated `THIRD_PARTY_NOTICES.md` verbatim), and Mercury's
own licence documents verbatim — `LICENSE.md`, `NOTICE`, `TRADEMARKS.md`.
A degraded manifest refuses to package unless `--allow-degraded` says so explicitly.

The packager checks the Apache License 2.0 text and copyright notice in
`LICENSE.md`, the attribution in `NOTICE`, and the presence of `TRADEMARKS.md`,
then reads all three files back from the archive byte for byte.
`node scripts/release/releaseDocuments.mjs check` runs the same check without
changing any licence document.

The build ships for its host unless `bun run build.ts --target <target>` names
another release target (`src/platform/update-channel/releaseTarget.ts` owns the
vocabulary); the manifest's `target` record declares the platform, and the
packager refuses a dist built for another target than its own. The Intel Mac
archive is cross-packaged this way on the Apple silicon runner: the target's
Node runtime comes from `fetch-node.ts --platform darwin-x64`, its search binary
and image processor from `scripts/vendor/fetch-platform-packages.ts --target
macos-x64` (the npm platform packages, each verified against the integrity
`bun.lock` pins, into `vendor/platform-packages/`), and the four native packs
from `build-native.ts --target macos-x64` (cargo `--target
x86_64-apple-darwin`, a loud skip without that rustup target). A cross build
never takes the host's system `rg`. The packager's own smoke boots the Intel
archive on that Mac under Rosetta 2 before it publishes.

Launcher templates live in `scripts/release/launcherTemplates.mjs`; every
launcher resolves its Node in one order — `MERCURY_NODE`, the vendored
`vendor/node` beside the bundle, then a PATH node — and projects the Node
policy from `engines.node` through a parser that refuses unrecognized
shapes. Signing is a decision at packaging, never an accident: the release
key enters only through `MERCURY_SIGNING_KEY_FILE` (Ed25519 over the
release-manifest tuple, self-verified at full depth after signing); without
it the packager refuses unless `--unsigned` was passed deliberately, and then
the archive name ends in `-unsigned`. `scripts/release/verifyArchive.mjs`
reads a packaged archive back and requires the expected verdict. The hosted
release workflow first runs the typecheck, the lint, the build and the fast
test tier, in the four shards and the environment of `ci.yml` (the slow tier
runs on macOS and on Linux before the tag); it holds the key as the
repository secret `MERCURY_SIGNING_KEY`
for the packaging step alone, fails without it (the dispatch input `unsigned`
is the one road round), verifies every archive, and has the previous release,
installed, update into each new archive (`scripts/release/bridge.ts`) before
publishing. `scripts/release/release-local.sh` runs the same package and bridge
steps for one target on a machine of our own.
Release publication (tag ≡ version, `SHA256SUMS.txt`, the release
notes extracted from the bundled changelog's `## <version>` section —
`src/commands/update-notes/changelog.ts`, by `scripts/release/notesFromChangelog.mjs`) is
the release workflow under `.github/workflows/`.

The repository also carries the runtime publisher
(`scripts/ops/deploy-runtime.sh`), which deploys a build with the native
launcher beside it; `docs/TERMINAL-RUNTIME.md` describes that runtime surface.

## TypeScript configuration

One `tsconfig.json`, no overlay: editors, the typecheck gate
(`bun run typecheck`), and bun's runtime resolver read the same file; tsc
never emits. `strict: true` with a zero-diagnostic floor. `paths`
(`"src/*": ["./src/*"]`) is load-bearing at runtime as well as for TypeScript 7
(`@typescript/native` 7.1.0-beta): bun resolves the bare `src/…` import family
through it under `bun run scripts/…`. If `@typescript/native` is absent from
`node_modules`, `bun run typecheck` exits non-zero and tells you to run
`bun install`. TypeScript 6.0.3 stays installed beside TypeScript 7 for the JS
compiler API and the vendored language-server sidecar. `bun run lint` runs the
`oxlint` structural guardrails across `src/`.

## Dependencies

`bun install` resolves cleanly; `bun.lock` is the resolution authority and
every specifier is a version or bounded range. `THIRD_PARTY_NOTICES.md` is
the generated per-package inventory — regenerate it after a build whenever a
dependency, a vendor payload or what the bundles import changes (`bun run
build.ts && bun scripts/distribution/generate-third-party-notices.ts`, or
`bun run version:sync` after a build); a drift check
(`scripts/distribution/prove-distribution-notices.ts`) holds its package
list exactly equal to `dist/bundled-packages.json` and its preserved NOTICE
files to those of the same packages, and requires it to name the Rust
standard library over its two texts wherever a file built from Rust ships
(each archive's launcher, every payload in `dist/` with such a file, and the
`NOTICES.json` beside it) and to name what Mercury downloads on use at the
pins the built bundles and `vendor/dap-adapters.lock.json` carry (llama.cpp
with NVIDIA's CUDA runtime, CodeLLDB, PHP Debug); the packager refuses an
archive whose `NOTICES.md` misses a package the bundles carry.

Pins with a reason visible in the source:

- `zod ~4.6.7` — the source imports the `zod/v4` API surface throughout.
- `commander ~15.0.0` (+ `@commander-js/extra-typings`) — the pinned major.
  The `--log-stderr` debug flag is a raw argv read
  (`src/platform/logs/debugLog.ts`), so nothing in the source leans on the parser
  beyond the bounded range; an upgrade is a deliberate decision.
