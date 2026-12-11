#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { registerGeneratedAsset, registerOnlyRequested } from '../lib/generated-assets-map.mjs'
import { CURRENT_NOTICE_SLOTS } from '../../src/platform/product/legalNotice.js'
import { LLAMACPP_RELEASE, LLAMACPP_RELEASE_ASSETS, type LlamaReleaseAsset } from '../../src/models/local-engine/server/identity.ts'
import { NATIVE_LAUNCHERS } from '../release/payloadContract.mjs'
import { RUST_STD, rustStdTexts } from '../vendor/rustStd.ts'
import { BUNDLED_PACKAGES_FILE, licenceTextOf, normalizeLicenceText, noticeFilesOf, readBundledPackages, type BundledPackage, type LicenceText } from './bundledPackages.ts'
import { inlinedCodeClause, sourceAttributionLines } from './sourceAttributions.ts'

const ROOT = join(import.meta.dir, '..', '..')
const OUT = resolve(ROOT, process.env.MERCURY_BUILD_OUTDIR ?? 'dist')
const ROW = {
  assets: 'THIRD_PARTY_NOTICES.md',
  generator: 'bun run build.ts && bun scripts/distribution/generate-third-party-notices.ts',
  check: 'bun scripts/distribution/prove-distribution-notices.ts',
  sources: 'package.json bun.lock vendor/*.lock.json vendor/rust-std-licences/*.txt scripts/vendor/patches/*.patch scripts/vendor/rustStd.ts scripts/distribution/sourceAttributions.ts scripts/release/payloadContract.mjs src/models/local-engine/server/identity.ts',
}
if (registerOnlyRequested(ROW)) process.exit(0)

type Row = { name: string; version: string; license: string; homepage?: string }

function pkgMeta(name: string): Row {
  const p = join(ROOT, 'node_modules', name, 'package.json')
  if (!existsSync(p)) return { name, version: 'not installed', license: 'UNKNOWN — package not installed' }
  const j = JSON.parse(readFileSync(p, 'utf8')) as {
    version?: string
    license?: string | { type?: string }
    homepage?: string
    repository?: { url?: string } | string
  }
  const license =
    typeof j.license === 'string' ? j.license : (j.license?.type ?? 'UNKNOWN')
  const repo =
    typeof j.repository === 'string' ? j.repository : j.repository?.url
  return {
    name,
    version: j.version ?? '?',
    license,
    homepage: j.homepage ?? repo,
  }
}

const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  version: string
  patchedDependencies?: Record<string, string>
}
const { builds, packages: rows } = readBundledPackages(OUT)

const PATCH_WORDS: Record<string, string> = {
  'puppeteer-core@25.9.0': "a frame listed in a session's own frame tree is held on that session, and a tree of another session is passed over for a frame that stands on its own target's attached session",
}
const patched = Object.entries(rootPkg.patchedDependencies ?? {})
for (const [target, file] of patched) {
  if (!rows.some(r => `${r.name}@${r.version}` === target)) throw new Error(`${file} patches ${target}, which no bundle carries at that version`)
  if (PATCH_WORDS[target] === undefined) throw new Error(`${file} patches ${target} and PATCH_WORDS holds no words for what it changes`)
}
function patchClause(r: BundledPackage): string {
  const target = `${r.name}@${r.version}`
  const file = rootPkg.patchedDependencies?.[target]
  if (file === undefined) return ''
  const changed = [...readFileSync(join(ROOT, file), 'utf8').matchAll(/^\+\+\+ b\/(.+)$/gm)].map(m => m[1])
  return `; modified from the published package by \`${file}\`, applied at install, in ${changed.map(name => `\`${name}\``).join(', ')}: ${PATCH_WORDS[target]}`
}

const byLicense = new Map<string, BundledPackage[]>()
for (const r of rows) {
  const list = byLicense.get(r.licence) ?? []
  list.push(r)
  byLicense.set(r.licence, list)
}

function vendorLock(file: string): { version?: string; license?: string; url?: string; repository?: string } {
  const p = join(ROOT, 'vendor', file)
  if (!existsSync(p)) return {}
  return JSON.parse(readFileSync(p, 'utf8')) as { version?: string; license?: string; url?: string; repository?: string }
}
const debugpy = vendorLock('debugpy.lock.json')
const pyright = vendorLock('pyright.lock.json')
const jsDebug = vendorLock('js-debug.lock.json')
const nodeRuntime = vendorLock('node.lock.json') as { version?: string; license?: string; platforms?: Record<string, { binary?: { runpath: string } }>; libraries?: Record<string, { name: string; version: string; license: string; source: string }> }
const nodeRunpaths = Object.entries(nodeRuntime.platforms ?? {}).flatMap(([platform, pinned]) => (pinned.binary === undefined ? [] : [{ platform, runpath: pinned.binary.runpath }]))
const pythonRuntime = vendorLock('python.lock.json') as { version?: string; release?: string; license?: string; repository?: string; licenseFiles?: string[] }
const brush = vendorLock('brush.lock.json')
const bash = vendorLock('bash.lock.json') as {
  release?: string
  patchLevel?: number
  license?: string
  homepage?: string
  licenseFiles?: string[]
  sourceNote?: string
  linuxBuilder?: { libc?: { name?: string; version?: string; license?: string; licenseFile?: string } }
  msys2?: { bashVersion?: string; runtimeVersion?: string; recipes?: string; packages?: Array<{ name: string; version: string; license: string }> }
}
const tsMeta = pkgMeta('typescript')
const treeSitterMeta = pkgMeta('@vscode/tree-sitter-wasm')
const ripgrepMeta = pkgMeta('@vscode/ripgrep')

const preservedNotices = rows.flatMap(pkg => noticeFilesOf(ROOT, pkg).map(notice => ({ pkg, ...notice })))

const SYSTEM_WORDS: Record<string, string> = { darwin: 'macOS', linux: 'Linux', win32: 'Windows', windows: 'Windows', macos: 'macOS' }
const llamaArchives = Object.entries(LLAMACPP_RELEASE_ASSETS) as Array<[string, LlamaReleaseAsset]>
const cudaRuntimes = new Map<string, string[]>()
for (const [build, asset] of llamaArchives) {
  if (asset.runtime === undefined) continue
  const [system = '', arch = ''] = build.split('-')
  const where = `${SYSTEM_WORDS[system] ?? system} ${arch}`
  cudaRuntimes.set(where, [...(cudaRuntimes.get(where) ?? []), /cuda-([\d.]+)/.exec(build)?.[1] ?? build])
}
const debugAdapters = Object.values(JSON.parse(readFileSync(join(ROOT, 'vendor/dap-adapters.lock.json'), 'utf8')) as Record<string, { title: string; version: string; license: string; repository: string; licenseFiles: string[] }>)
const fetchedOnUse = [
  `- **llama.cpp** ${LLAMACPP_RELEASE.build} (downloaded when Mercury's local engine is set up on a machine, never in the archive) — the ggml authors, MIT (https://github.com/ggml-org/llama.cpp). The engine downloads the one archive of release ${LLAMACPP_RELEASE.build} (commit ${LLAMACPP_RELEASE.commit}) that fits the machine, from https://github.com/ggml-org/llama.cpp/releases/tag/${LLAMACPP_RELEASE.build}. Receipt: src/models/local-engine/server/identity.ts (url · bytes · sha256 for each of its ${llamaArchives.length} archives); the download verifies the digest before the archive is unpacked.`,
  `- **NVIDIA CUDA runtime** (downloaded with a CUDA build of llama.cpp, never in the archive) — NVIDIA Corporation's, under the NVIDIA Software License Agreement and its CUDA Supplement (https://docs.nvidia.com/cuda/eula/index.html), whose Attachment A names the runtime files an application may carry. Mercury downloads it on the machine that runs it and does not redistribute it: where the machine's NVIDIA driver and card take a CUDA build (CUDA ${[...cudaRuntimes].map(([where, versions]) => `${versions.join(' and ')} on ${where}`).join(', ')}), the engine downloads that build's runtime archive from the same llama.cpp release, where ggml-org publishes it, and verifies its digest the same way.`,
  ...debugAdapters.map(pin => `- **${pin.title}** ${pin.version} (downloaded the first time a debug session needs it, once you allow the download, never in the archive) — ${pin.license} (${pin.repository}). Receipt: vendor/dap-adapters.lock.json (url · bytes · sha256 per platform); the download verifies the digest before the archive is unpacked, and the adapter's licence (\`${pin.licenseFiles.join('`, `')}\`) is kept beside it.`),
]

const RUST_BUILT_PAYLOADS: ReadonlyArray<readonly [string, string]> = [
  ['native', 'the native library, which Mercury builds'],
  ['brush', "the shell engine, built here from its crate for Windows and upstream's build elsewhere"],
  ['ripgrep', 'ripgrep'],
  ['node', 'the Node.js runtime, whose V8 carries Rust code for Temporal'],
  ['image-processor', 'libvips, through its SVG loader librsvg'],
  ['js-debug', "js-debug's helpers for Windows"],
]
const launchers = new Map<string, string[]>()
for (const [target, file] of Object.entries(NATIVE_LAUNCHERS) as Array<[string, string]>) {
  const system = SYSTEM_WORDS[target.split('-')[0]!] ?? target
  launchers.set(file, [...new Set([...(launchers.get(file) ?? []), system])])
}

const lines: string[] = []
lines.push('# Third-party notices — Mercury')
lines.push('')
if (CURRENT_NOTICE_SLOTS.copyrightLine) lines.push(CURRENT_NOTICE_SLOTS.copyrightLine, '')
if (CURRENT_NOTICE_SLOTS.licensePointer) lines.push(CURRENT_NOTICE_SLOTS.licensePointer, '')
lines.push(
  `Generated by \`scripts/distribution/generate-third-party-notices.ts\` for Mercury ${rootPkg.version} from the module list of the bundles the build makes (\`dist/${BUNDLED_PACKAGES_FILE}\`, which \`build.ts\` writes from the metafiles of its Bun.build calls) and the checked-in vendor lock receipts. Regenerate after a build whenever a dependency, a vendor payload or what the bundles import changes; \`scripts/distribution/prove-distribution-notices.ts\` fails the gate when this file does not list exactly the packages the bundles carry. This inventory records each third-party body, its licence identifier, and where the applicable licence text is retained.`,
)
lines.push('')
lines.push('## Bundled runtime packages')
lines.push('')
lines.push(
  `Mercury's bundles carry code from the ${rows.length} packages below: every package with a module in the module list of the builds that make ${builds.map(name => `\`${name}\``).join(', ')}. The versions are the installed ones. Their copyright notices and full licence texts follow under \`Bundled runtime package licences\` below.`,
)
lines.push('')
for (const [license, list] of [...byLicense.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  lines.push(`### ${license}`)
  lines.push('')
  for (const r of list.sort((a, b) => a.name.localeCompare(b.name))) {
    lines.push(`- **${r.name}** ${r.version}${r.homepage ? ` — ${r.homepage}` : ''}${patchClause(r)}${inlinedCodeClause(r.name)}`)
  }
  lines.push('')
}
lines.push('## Vendored tool payloads (`dist/vendor/`)')
lines.push('')
const jsonQuery = JSON.parse(readFileSync(join(ROOT, 'vendor/json-query.lock.json'), 'utf8')) as { version: string; memory: { upstreamMaximum: number; maximum: number }; components: Array<{ name: string; version?: string; license: string; notice: string }> }
lines.push(`- **JSON query engine** — jq-wasm ${jsonQuery.version}; ${jsonQuery.components.map(row => `${row.name}${row.version ? ` ${row.version}` : ''} (${row.license}; ${row.notice})`).join('; ')}. Receipt: vendor/json-query.lock.json, which pins the published bytes and the shipped ones; the engine is upstream's with its memory maximum raised from ${jsonQuery.memory.upstreamMaximum / 1048576} MiB to ${jsonQuery.memory.maximum / 1073741824} GiB by two edits at fetch time (the maximum in the WebAssembly module's memory section and the loader's getHeapMax), every other byte as published; the loader, the engine and all listed licence texts ship under dist/vendor/json-query/, identical on every platform and loaded only for a query.`)
const pdfjs = vendorLock('pdfjs.lock.json')
const documents = JSON.parse(readFileSync(join(ROOT, 'vendor/document-libs.lock.json'), 'utf8')) as { packages: Array<{ name: string; version: string; license: string }> }
lines.push(`- **pdfjs** ${pdfjs.version} — Mozilla PDF.js, ${pdfjs.license}. Receipt: vendor/pdfjs.lock.json; licence text ships at dist/vendor/pdfjs/LICENSE.`)
lines.push(`- **document-libs** — ${documents.packages.map(row => `${row.name} ${row.version} (${row.license})`).join('; ')}. Receipt: vendor/document-libs.lock.json; the package and transitive licence texts ship under dist/vendor/document-libs/, with their hashes in licences.json.`)
lines.push('- **bundled extensions** (`dist/vendor/bundled-assets/extensions/`) — the files of the extensions that ship with Mercury, one zstd-compressed JSON file per extension; the licence and notice files of the code they carry (mercury-media\'s server/LICENSE, server/NOTICE and server/THIRD_PARTY_NOTICES, the Craft servers\' notices.json) ship inside them.')
lines.push(
  `- **ripgrep** (via ${ripgrepMeta.name} ${ripgrepMeta.version}, ${ripgrepMeta.license}) — the platform search binary, © the ripgrep contributors, dual-licensed MIT / UNLICENSE (https://github.com/BurntSushi/ripgrep). Redistributed unmodified; the wrapper package's licence text lives at node_modules/@vscode/ripgrep/LICENSE.`,
)
lines.push(
  `- **debugpy** ${debugpy.version ?? '(not vendored on this checkout)'} — Microsoft, ${debugpy.license ?? 'MIT'} (${debugpy.url ?? 'https://github.com/microsoft/debugpy'}). Receipt: vendor/debugpy.lock.json; licence text ships at dist/vendor/debugpy/…/licenses/LICENSE + ThirdPartyNotices.txt.`,
)
lines.push(
  `- **pyright** ${pyright.version ?? '(not vendored on this checkout)'} — Microsoft, ${pyright.license ?? 'MIT'} (${pyright.url ?? 'https://github.com/microsoft/pyright'}). Receipt: vendor/pyright.lock.json; licence text ships at dist/vendor/pyright/LICENSE.txt (+ typeshed LICENSE).`,
)
lines.push(
  `- **js-debug** ${jsDebug.version ?? '(not vendored on this checkout)'} — Microsoft, ${jsDebug.license ?? 'MIT'} (${jsDebug.url ?? 'https://github.com/microsoft/vscode-js-debug'}). Receipt: vendor/js-debug.lock.json; licence text ships at dist/vendor/js-debug/LICENSE.`,
)
lines.push(
  `- **TypeScript compiler** ${tsMeta.version} — Microsoft, ${tsMeta.license} (https://github.com/microsoft/TypeScript). Vendored from the repo devDependency; licence text ships at dist/vendor/typescript/LICENSE.txt.`,
)
lines.push(
  `- **tree-sitter WASM engine + grammars** (${treeSitterMeta.name} ${treeSitterMeta.version}) — Microsoft, ${treeSitterMeta.license} (https://github.com/microsoft/vscode-tree-sitter-wasm). Licence text ships at dist/vendor/treesitter/LICENSE.`,
)
{
  const grammarsLockPath = join(ROOT, 'vendor', 'grammars.lock.json')
  if (existsSync(grammarsLockPath)) {
    const gl = JSON.parse(readFileSync(grammarsLockPath, 'utf8')) as {
      version?: string
      grammars?: Array<{ wasm: string; upstream?: { package?: string; license?: string; repository?: string } }>
    }
    const per = (gl.grammars ?? [])
      .map(g => `${g.upstream?.package ?? g.wasm} (${g.upstream?.license ?? 'unknown'}, ${g.upstream?.repository ?? ''})`)
      .join(' · ')
    lines.push(
      `- **grammar-pack extension** — prebuilt grammar wasms, each pinned by sha256 in vendor/grammars.lock.json with its source (the tree-sitter-wasms ${gl.version ?? '?'} pack, pack scripts Unlicense, https://github.com/Gregoor/tree-sitter-wasms; a grammar's own release; or a named third party's build); EACH grammar keeps its upstream licence: ${per}. Receipt: vendor/grammars.lock.json; the licence text of each grammar that pins one ships under dist/vendor/treesitter/grammar-licences/, the pack licence at dist/vendor/treesitter/LICENSE.grammar-pack and the per-grammar record (repository, commit, copyright) at dist/vendor/treesitter/GRAMMAR-NOTICES.json.`,
    )
  }
}
lines.push(
  `- **Node.js runtime** ${nodeRuntime.version ?? '(not vendored on this checkout)'} — OpenJS Foundation and Node.js contributors, ${nodeRuntime.license ?? 'MIT'} (https://nodejs.org/dist/v${nodeRuntime.version ?? '<version>'}/). Receipt: vendor/node.lock.json (one official nodejs.org archive + sha256 per platform, every digest from that release's SHASUMS256.txt); the release archive ships the platform's runtime binary and Node's own LICENSE at dist/vendor/node/ — that LICENSE carries the notices of the components Node bundles (V8, libuv, OpenSSL, ICU, zlib, c-ares, nghttp2, simdjson and the rest).${nodeRunpaths.length === 0 ? '' : ` The ${nodeRunpaths.map(row => row.platform).join(' and ')} binary is the archive's with one dynamic entry added (DT_RUNPATH ${[...new Set(nodeRunpaths.map(row => row.runpath))].join(', ')}), so that it finds the library it carries beside it; the lock records its sha256 as the archive holds it and as shipped.`}`,
)
for (const [path, library] of Object.entries(nodeRuntime.libraries ?? {})) {
  lines.push(
    `- **${library.name}** ${library.version} — GCC's runtime library as Ubuntu packages it, ${library.license} (${library.source}). Receipt: vendor/node.lock.json (the package's sha256 from Ubuntu's signed index and the library's own sha256 per Linux platform); the Linux release archives ship it at dist/vendor/node/${path} beside the Node runtime, with GCC's COPYING3 and COPYING.RUNTIME and a SOURCE note naming the corresponding source at dist/vendor/node/licenses/${library.name}/; every build carries the same licence texts at dist/vendor/runner-licences/${library.name}/, which the cloud runner sends with the library.`,
  )
}
lines.push(
  `- **Python runtime** ${pythonRuntime.version ?? '(not vendored on this checkout)'} — CPython, Python Software Foundation, ${pythonRuntime.license ?? 'Python-2.0'} (https://www.python.org/), as built by python-build-standalone release ${pythonRuntime.release ?? '<release>'} (${pythonRuntime.repository ?? 'https://github.com/astral-sh/python-build-standalone'}). Receipt: vendor/python.lock.json (one upstream install_only_stripped archive + sha256 per platform, every digest from that release's SHA256SUMS); the release archive ships the platform's interpreter and standard library at dist/vendor/python/ with CPython's own LICENSE.txt at the pack root and, under licenses/, the licence texts of the components the upstream build links into it (Berkeley DB, bzip2, Expat, libedit, libffi, liblzma, libuuid, mpdecimal, ncurses, OpenSSL 3, SQLite, zlib, zlib-ng and zstd; vendor/python-licences carries the same texts, each pinned by sha256 in the lock). The Python debugger runs its bundled adapter on this interpreter; pip, IDLE, tkinter, the test suite and the headers stay out of the pack.`,
)
{
  const native = 'dist/vendor/native/<platform>'
  const beside = `the crate inventory of the four native files ships beside them as \`${native}/NOTICES.json\`, with every linked crate's licence text under \`${native}/licenses/<crate>-<version>/\``
  lines.push(
    `- **native library** (\`${native}/\`) — Mercury's own Node-API library, built from the repository's native/ sources with cargo (never fetched). It ships as four files, each opened at its first use: \`mercury_native.<platform>.node\` (the terminal hand-back and the semantic embedder), \`mercury_native_desktop.<platform>.node\` (the desktop driver), \`mercury_native_voice.<platform>.node\` (voice capture) and \`mercury_native_whisper.<platform>.node\` (the on-device transcriber). Every file statically links the Rust crates it depends on, napi-rs among them (MIT, https://github.com/napi-rs/napi-rs); ${beside}.`,
  )
  lines.push(
    `- **voice capture** (\`${native}/mercury_native_voice.<platform>.node\`) — statically links cpal (Apache-2.0 / MIT, https://github.com/RustAudio/cpal).`,
  )
  lines.push(
    `- **on-device transcriber** (\`${native}/mercury_native_whisper.<platform>.node\`) — statically links whisper.cpp 1.9.6 and ggml (The ggml authors, MIT, https://github.com/ggml-org/whisper.cpp), including the Whisper and Parakeet decoders. The embedded Silero VAD 6.2.0 weights (Silero Team, MIT, https://github.com/snakers4/silero-vad) ship with their licence in the native pack. The engine licence and Mercury's source patch ship under \`${native}/licenses/whisper.cpp-<version>/\`.`,
  )
  lines.push(
    `- **Whisper speech models** (downloaded on first use into the config home, never in the archive) — OpenAI Whisper weights (Copyright (c) 2022 OpenAI, MIT, https://github.com/openai/whisper), converted to the ggml format by the whisper.cpp authors (https://huggingface.co/ggerganov/whisper.cpp, MIT). Receipt: vendor/whisper-models.lock.json (url · bytes · sha256 per model); the download verifies the digest before the file takes its name.`,
    `- **Parakeet speech models** — NVIDIA Parakeet TDT 0.6B v3 (https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) is licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/); ggml-org converted and quantized the weights (https://huggingface.co/ggml-org/parakeet-GGUF). SHA-256 and file size are pinned in vendor/whisper-models.lock.json.`,
    ...fetchedOnUse,
  )
  lines.push(
    `- **desktop driver** (\`${native}/mercury_native_desktop.<platform>.node\`) — drives the platform's own screen and input layers and statically links png (MIT OR Apache-2.0, https://github.com/image-rs/image-png), the objc2 family on macOS (MIT, https://github.com/madsmtm/objc2), the windows crate on Windows (MIT OR Apache-2.0, https://github.com/microsoft/windows-rs) and x11rb on Linux (MIT OR Apache-2.0, https://github.com/psychon/x11rb).`,
  )
  lines.push(
    `- **semantic embedder and terminal hand-back** (\`${native}/mercury_native.<platform>.node\`) — the embedder reads GGUF embedding weights and runs the model on the CPU (Accelerate on macOS); the hand-back reads and reclaims the terminal's foreground process group through libc (MIT OR Apache-2.0, https://github.com/rust-lang/libc). Their crates are MIT, Apache-2.0, ISC and Unlicense.`,
  )
  lines.push(
    `- **embedding model** (\`dist/vendor/embed-models/bge-base-en-v1.5-q8_0.gguf\`, 118 MB) — BAAI BGE base en v1.5 weights (Copyright BAAI, MIT, https://huggingface.co/BAAI/bge-base-en-v1.5), 8-bit GGUF conversion from https://huggingface.co/CompendiumLabs/bge-base-en-v1.5-gguf, verified against the sha256 in vendor/embed-models.lock.json before it ships. The other models the lock names (GTE base, MIT; all-MiniLM-L6-v2, Apache-2.0; Nomic Embed Text v1.5, Apache-2.0) are fetched on demand into the config home and never ship in the archive.`,
  )
}

{
  const sharpMeta = pkgMeta('sharp')
  lines.push(
    `- **image-processor pack** (\`dist/vendor/image-processor/<platform>/node_modules/@img/\`) — sharp's prebuilt binding (@img/sharp-<platform> ${sharpMeta.version}, ${sharpMeta.license}, https://github.com/lovell/sharp) and the libvips library it links (@img/sharp-libvips-<platform>, LGPL-3.0-or-later, https://github.com/lovell/sharp-libvips — its bundled dependencies and their licences are inventoried upstream at https://github.com/lovell/sharp-libvips/blob/main/THIRD-PARTY-NOTICES.md; on Windows the binding package carries the libraries itself). Redistributed unmodified from the pinned dependency; each package's LICENSE, README and versions.json ship inside the pack.`,
  )
}
lines.push(
  `- **shell engine pack** (\`dist/vendor/brush/<platform>/brush\`, \`brush.exe\` on Windows) — brush, a bash-compatible shell written in Rust, ${brush.license ?? 'MIT'} (${brush.repository ?? 'https://github.com/reubeno/brush'}). Receipt: vendor/brush.lock.json (one upstream release archive + sha256 per platform, every digest copied from that release's published \`<archive>.sha256\` asset; for win-x64, where upstream publishes no binary, the published crate \`brush-shell\` at the same version and its crate archive's sha256). A macOS or Linux archive ships the platform's engine binary and upstream's own \`LICENSE\` + \`THIRD_PARTY_LICENSES.html\` (the crate notices of everything linked into the binary) at dist/vendor/brush/<platform>/; the Windows archive ships the binary built from that crate with \`NOTICES.json\` (every linked crate: name, version, licence, repository) and \`licenses/<crate>-<version>/\` (each crate's own licence text) beside it, and carries the pack on every Windows install, since a box with no bash runs the Bash tool through it.`,
)
const bashLibc = bash.linuxBuilder?.libc ?? {}
lines.push(
  `- **bash pack** (\`dist/vendor/bash/<platform>/bash\`, macOS and Linux) — GNU bash ${bash.release ?? '5.3'} at patch level ${bash.patchLevel ?? 0}, Free Software Foundation, ${bash.license ?? 'GPL-3.0-or-later'} (${bash.homepage ?? 'https://www.gnu.org/software/bash/'}), the shell the Bash tool runs. Mercury starts it as a separate program and links nothing of it. Receipt: vendor/bash.lock.json (the GNU release tarball and each official patch with its url and sha256, every digest computed on bytes whose detached signature verified against the maintainer's key, and the build's flags). The pack is built from that tarball by scripts/vendor/build-bash.ts and never fetched as a binary; nothing of the tarball is in this repository. A macOS or Linux archive ships the platform's binary at dist/vendor/bash/<platform>/ with the licence text (\`${(bash.licenseFiles ?? ['COPYING']).join('`, `')}\`, from the tarball) and a \`${bash.sourceNote ?? 'SOURCE'}\` note that names the tarball, every patch, their digests and the flags: the corresponding source is exactly those files, at the urls the note gives, built by the script and lock of this repository. The macOS binaries link the operating system's own libraries and nothing else; the Linux binaries are static and carry ${bashLibc.name ?? 'musl'} ${bashLibc.version ?? ''} (${bashLibc.license ?? 'MIT'}, https://musl.libc.org/), whose licence text ships beside them as \`${bashLibc.licenseFile ?? 'LICENSE.musl'}\`.`,
)
const bashWin = bash.msys2
if (bashWin?.packages !== undefined && bashWin.packages.length > 0) {
  lines.push(
    `- **bash pack for Windows** (\`dist/vendor/bash/<platform>/usr/bin/bash.exe\`, win-x64 and win-arm64) — GNU bash ${bashWin.bashVersion ?? ''} as the MSYS2 project packages it, with the MSYS2 runtime ${bashWin.runtimeVersion ?? ''} (\`msys-2.0.dll\`, a fork of the Cygwin library) and the programs a command names beside it (ls, cat, grep, sed, find and the like): ${bashWin.packages.length} packages (${bashWin.recipes ?? 'https://github.com/msys2/MSYS2-packages'}). The Bash tool runs it on a Windows machine that has no bash 5 of its own. Mercury starts each of these programs as a separate program and links nothing of them. Receipt: vendor/bash.lock.json, block \`msys2\` (each binary package and its source package with file name, size and sha256, and the package database the pins were read from). The pack is laid out from those packages by scripts/vendor/fetch-bash-win.ts, which checks every size and sha256 before a file is opened; no file of them is in this repository, and the same x86_64 programs serve Windows on Arm under its emulation. The Windows archive ships the files at dist/vendor/bash/<platform>/ with the licence texts under \`licenses/\`, \`NOTICES.json\` (the package and the licence of every file) and a \`${bash.sourceNote ?? 'SOURCE'}\` note that names, for each package, the address and sha256 of the binary package and of its source package: the corresponding source is those source packages, at the addresses the note gives. Packages: ${bashWin.packages.map(pinned => `${pinned.name} ${pinned.version} (${pinned.license})`).join('; ')}.`,
  )
}
lines.push('')
lines.push(`## ${RUST_STD.name}`)
lines.push('')
lines.push(
  `- **${RUST_STD.name}** (${RUST_STD.crate}, with core and alloc) — ${RUST_STD.copyright}, ${RUST_STD.license} (${RUST_STD.repository}). Every program built from Rust carries it, compiled in by the toolchain that built the program: Mercury's launcher in each archive, built with cargo (${[...launchers].map(([file, systems]) => `\`${file}\` on ${systems.join(' and ')}`).join(', ')}), and the files built from Rust in ${RUST_BUILT_PAYLOADS.map(([dir, what]) => `\`dist/vendor/${dir}/\` (${what})`).join(', ')}. A pack Mercury builds names the standard library of the toolchain that built it, at that toolchain's version, beside its crates in its \`NOTICES.json\`, with these two texts under \`licenses/${RUST_STD.crate}-<version>/\`. The texts are the ones the Rust toolchain ships in \`share/doc/rust/licenses/\`.`,
)
for (const { file, text } of rustStdTexts(ROOT)) {
  lines.push('', `### ${file.replace(/\.txt$/, '')} (\`${file}\`)`, '', '```text', normalizeLicenceText(text), '```')
}
lines.push('')
lines.push('## Preserved NOTICE files (Apache-2.0 §4(d))')
lines.push('')
if (preservedNotices.length === 0) {
  lines.push(
    'The sweep read the root of every bundled package listed above for a `NOTICE`, `NOTICE.txt` or `NOTICE.md` file and found **none**: those packages publish a licence file and no NOTICE. A NOTICE file a bundled package brings is reproduced here verbatim on regeneration, and `scripts/distribution/prove-distribution-notices.ts` fails the gate when this section differs from the NOTICE files the bundled packages hold.',
  )
} else {
  lines.push(
    `The sweep read the root of every bundled package listed above and found ${preservedNotices.length} NOTICE file(s); each is reproduced verbatim below per Apache-2.0 §4(d).`,
  )
  for (const n of preservedNotices) {
    lines.push('')
    lines.push(`### ${n.pkg.name} ${n.pkg.version} — ${n.file}`)
    lines.push('')
    lines.push('```text')
    lines.push(normalizeLicenceText(n.text))
    lines.push('```')
  }
}
lines.push('')
lines.push('## Source attributions')
lines.push('')
lines.push(...sourceAttributionLines())
lines.push('')
lines.push('## Bundled skills')
lines.push('')
lines.push(
  '- The skills compiled into the bundle under `src/integrations/skills/bundled/` are Mercury\'s own work and ship under the product licence.',
)
lines.push('')

const README_FILE_RE = /^README(?:\..+)?$/i

function findPackageFile(dir: string, pattern: RegExp): string | null {
  if (!existsSync(dir)) return null
  const matches = readdirSync(dir)
    .filter(name => pattern.test(name) && statSync(join(dir, name)).isFile())
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return matches[0] ?? null
}

function extractCopyrightLine(text: string): string | null {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (/^#?\s*(?:Copyright\s+(?:\(c\)\s*)?(?:\d{4}|[A-Z])|©)/.test(line)) return line
  }
  return null
}

function fallbackCopyrightHolder(pkgDir: string): string | null {
  const readme = findPackageFile(pkgDir, README_FILE_RE)
  if (readme !== null) {
    const fromReadme = extractCopyrightLine(readFileSync(join(pkgDir, readme), 'utf8'))
    if (fromReadme !== null) return fromReadme
  }
  const metaPath = join(pkgDir, 'package.json')
  if (!existsSync(metaPath)) return null
  const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { author?: string | { name?: string } }
  const author = typeof meta.author === 'string' ? meta.author.trim() : (meta.author?.name?.trim() ?? '')
  return author === '' ? null : `Copyright ${author}`
}

lines.push('## Bundled runtime package licences')
lines.push('')
lines.push(
  'Each bundled package\'s copyright notice and full licence text follows: the licence file of its installed package, or, for a package that publishes none, its hand entry in `scripts/distribution/sourceAttributions.ts`. A text that several packages ship word for word is printed once, under the list of the packages that carry it.',
)
lines.push('')

const HAND_ENTRY = 'hand entry in `scripts/distribution/sourceAttributions.ts`'
const byText = new Map<string, Array<{ pkg: BundledPackage; licence: LicenceText; holder: string | null }>>()
for (const pkg of rows) {
  const licence = licenceTextOf(ROOT, pkg)
  if (licence === null) throw new Error(`${pkg.name}@${pkg.version} has no licence file in ${pkg.dir} and no hand entry in PACKAGE_LICENCES in scripts/distribution/sourceAttributions.ts`)
  const content = normalizeLicenceText(licence.text)
  const holder = licence.from === 'file' && extractCopyrightLine(content) === null ? fallbackCopyrightHolder(resolve(ROOT, pkg.dir)) : null
  byText.set(content, [...(byText.get(content) ?? []), { pkg, licence, holder }])
}
for (const [content, carriers] of byText) {
  if (carriers.length === 1) {
    const { pkg, licence, holder } = carriers[0]!
    if (licence.from === 'file') {
      lines.push(`### ${pkg.name} ${pkg.version} — ${pkg.licence} (\`${licence.file}\`)`, '')
      if (holder !== null) lines.push(holder, '')
    } else {
      lines.push(`### ${pkg.name} ${pkg.version} — ${licence.entry.licence} (${HAND_ENTRY})`, '')
      lines.push(`Where the text comes from: ${licence.entry.source}.`, '')
      lines.push(...licence.entry.copyright, '')
    }
  } else {
    lines.push(`### ${[...new Set(carriers.map(({ pkg, licence }) => (licence.from === 'file' ? pkg.licence : licence.entry.licence)))].join(', ')} — one text, the same word for word in ${carriers.length} packages`, '')
    for (const { pkg, licence, holder } of carriers) {
      lines.push(licence.from === 'file'
        ? `- **${pkg.name}** ${pkg.version} (\`${licence.file}\`)${holder !== null ? ` — ${holder}` : ''}`
        : `- **${pkg.name}** ${pkg.version} (${HAND_ENTRY}: ${licence.entry.source}) — ${licence.entry.copyright.join('; ')}`)
    }
    lines.push('')
  }
  lines.push('```text')
  lines.push(content)
  lines.push('```')
  lines.push('')
}

const outFlag = process.argv.indexOf('--out')
const outPath = outFlag !== -1 ? process.argv[outFlag + 1] : undefined
if (outFlag !== -1 && !outPath) throw new Error('--out requires a file path')
const destination = outPath ?? join(ROOT, 'THIRD_PARTY_NOTICES.md')
writeFileSync(destination, lines.join('\n'))
if (outPath === undefined) {
  registerGeneratedAsset(ROW)
  console.log(
    `THIRD_PARTY_NOTICES.md written — ${rows.length} bundled packages across ${byLicense.size} licence identifiers + vendor payloads + source attributions`,
  )
}
