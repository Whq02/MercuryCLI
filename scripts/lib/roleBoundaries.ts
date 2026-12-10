import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { BUNDLE_ENTRIES, BUNDLE_FILES, BUNDLE_SPLIT_POINTS } from '../build/bundleEntries.ts'
import { ENTRY_URL_BINDING, entryUrlBanner, inFileLazyImports, nameChunksByContent, type CliFile } from '../build/cliChunks.ts'

export type RoleName = 'daemon' | 'screen-menu' | 'headless'

const COMMON_COLD_FORBIDDEN: readonly string[] = [
  'assets/host/weights.json',
  'src/integrations/vulcan/addonInstaller.ts',
  'src/integrations/vulcan/addonFiles.generated.ts',
  'src/integrations/vulcan/engine/ops.ts',
  'src/integrations/vulcan/engine/service.ts',
  'src/commands/cloud/index.ts',
  'src/commands/host/index.ts',
  'src/commands/verbs/mcp.ts',
  'src/commands/verbs/providerAuth.ts',
  'src/commands/verbs/godotEngineCli.ts',
  'src/commands/verbs/editorBridge.ts',
  'src/commands/verbs/healthProcesses.ts',
  'src/commands/verbs/installVerb.ts',
  'src/integrations/acp/acpServer.ts',
  'src/integrations/acp/acpLoginScreen.tsx',
  'src/integrations/extensions/cli.ts',
  'src/platform/health/sections.ts',
  'src/platform/health/sections/',
  'src/platform/health/healthDeepProbes.ts',
  'src/models/hosting/worker.ts',
]

export const FORBIDDEN_SUBTREES: Readonly<Record<RoleName, readonly string[]>> = {
  daemon: [
    ...COMMON_COLD_FORBIDDEN,
    'src/commands/catalogue/commands.ts',
    'src/commands/audit/',
    'src/commands/config/',
    'src/commands/health/',
    'src/commands/model/',
    'src/tools/kit/toolList.ts',
    'src/tools/shell/BashTool.ts',
    'src/screen/tool-views/edit.tsx',
    'src/tools/computer/',
    'src/tools/browser/',
    'src/tools/godot/',
    'src/tools/crewmate/CrewmateTool.tsx',
    'src/screen/renderer/root.ts',
    'src/screen/renderer/screenInstance.tsx',
    'src/screen/chat/',
    'src/screen/boot-face/',
    'src/screen/concourse/',
    'src/screen/messages/Message.tsx',
    'src/screen/highlighted-code/',
    'src/screen/structured-diff/',
    'src/screen/settings/',
    'node_modules/react-reconciler/',
    'node_modules/highlight.js/',
    'src/integrations/vulcan/',
    'src/boot/main.tsx',
    'src/boot/main/interactiveLaunch.ts',
    'src/boot/main/runLaunch.ts',
  ],
  'screen-menu': [
    ...COMMON_COLD_FORBIDDEN,
    'src/daemon/control/main.ts',
    'src/boot/main/runLaunch.ts',
    'src/daemon/runner/runHeadless.ts',
  ],
  headless: [
    ...COMMON_COLD_FORBIDDEN,
    'src/daemon/control/main.ts',
    'src/boot/main/interactiveLaunch.ts',
    'src/boot/chatLauncher.tsx',
    'src/screen/boot-face/BootSplashScreen.tsx',
    'src/screen/boot-face/BootSettingsScreen.tsx',
    'src/screen/concourse/',
  ],
}

export function findRoleBoundaryViolations(role: RoleName, modules: readonly string[]): string[] {
  const rules = FORBIDDEN_SUBTREES[role]
  return modules
    .filter(modPath => rules.some(rule => (rule.endsWith('/') ? modPath.startsWith(rule) : modPath === rule)))
    .sort()
}

const TRACE_PRELUDE = [
  "import { existsSync as __mExists, mkdirSync as __mMkdir, watch as __mWatch, writeFileSync as __mWfs } from 'node:fs';",
  "import { dirname as __mDirname } from 'node:path';",
  'if (!globalThis.__mercuryRoleTrace) {',
  '  const __seen = new Set();',
  '  const __chunks = new Set();',
  '  globalThis.__mercuryRoleTrace = {',
  '    chunk(name) { __chunks.add(name); },',
  '    init(modPath) { __seen.add(modPath); },',
  '    dump() {',
  '      const out = process.env.MERCURY_ROLE_TRACE_OUT;',
  '      if (!out) return;',
  '      const file = out + "." + process.pid;',
  '      try { __mMkdir(__mDirname(file), { recursive: true }); } catch {}',
  '      __mWfs(file, JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), chunks: [...__chunks], modules: [...__seen] }));',
  '    },',
  '  };',
  "  process.on('exit', () => globalThis.__mercuryRoleTrace.dump());",
  "  try { process.on('SIGUSR2', () => globalThis.__mercuryRoleTrace.dump()); } catch {}",
  '  const __trig = process.env.MERCURY_ROLE_TRACE_TRIGGER;',
  '  if (__trig) {',
  '    try {',
  '      const __dir = __mDirname(__trig);',
  '      let __w;',
  '      const __check = () => { if (__mExists(__trig)) { globalThis.__mercuryRoleTrace.dump(); try { __w?.close(); } catch {} } };',
  '      __w = __mWatch(__dir, __check);',
  '      __w.unref?.();',
  '      __check();',
  '    } catch {}',
  '  }',
  '}',
  '',
].join('\n')

function createResolvePlugin(root: string, src: string): import('bun').BunPlugin {
  const stubPath = resolve(src, 'platform/native/color-diff/index.ts')
  const exts = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json']
  const probe = (base: string): string | null => {
    const stripped = base.replace(/\.(js|jsx|mjs|cjs)$/, '')
    for (const candidate of [base, ...exts.map(ext => stripped + ext), ...exts.map(ext => stripped + '/index' + ext)]) {
      try {
        if (statSync(candidate).isFile()) return candidate
      } catch {
      }
    }
    return null
  }
  return {
    name: 'mercury-role-trace-resolves',
    setup(build) {
      build.onResolve({ filter: /^src\// }, args => {
        const found = probe(resolve(src, args.path.slice('src/'.length)))
        return found ? { path: found } : undefined
      })
      build.onResolve({ filter: /^color-diff-napi$/ }, () => ({ path: stubPath }))
      build.onResolve({ filter: /\.node$/ }, args => ({ path: args.path, external: true }))
      build.onResolve({ filter: /^jsonc-parser$/ }, () => ({
        path: resolve(root, 'node_modules', 'jsonc-parser', 'lib', 'esm', 'main.js'),
      }))
    },
  }
}

function instrumentChunkText(name: string, text: string): string {
  const lines = text.split('\n')
  const sections: Array<{ path: string | null; lines: string[] }> = [{ path: null, lines: [] }]
  for (const line of lines) {
    const header = /^\/\/ ((?:src|node_modules|assets)[\\/]\S+)$/.exec(line)
    if (header && !line.includes('://')) {
      sections.push({ path: header[1]!.replaceAll('\\', '/'), lines: [line] })
    } else {
      sections[sections.length - 1]!.lines.push(line)
    }
  }
  const out: string[] = name === BUNDLE_FILES.cli ? [TRACE_PRELUDE] : [`globalThis.__mercuryRoleTrace?.chunk(${JSON.stringify(name)});`]
  for (const section of sections) {
    if (!section.path) {
      out.push(...section.lines)
      continue
    }
    for (const line of section.lines) {
      if (
        /^var init_[A-Za-z0-9_$]+ = __esm\(\(\) => \{$/.test(line) ||
        /^var require_[A-Za-z0-9_$]+ = __commonJS\((?:function\([^)]*\)|\([^)]*\) =>) \{$/.test(line)
      ) {
        out.push(line, `  globalThis.__mercuryRoleTrace?.init(${JSON.stringify(section.path)});`)
      } else {
        out.push(line)
      }
    }
  }
  return out.join('\n')
}

function readBuiltAssetNames(distDir: string): { docPages: string; changelog: string; hostWeights: string; vulcanAddon: string } {
  const dir = join(distDir, 'vendor', 'bundled-assets')
  const files = readdirSync(dir)
  const find = (prefix: string): string => {
    const found = files.find(name => name.startsWith(prefix) && name.endsWith('.zst'))
    if (!found) throw new Error(`missing bundled asset ${prefix}*.zst under ${dir}`)
    return found.slice(0, -'.zst'.length)
  }
  return {
    docPages: find('mercury-docs-'),
    changelog: find('changelog-'),
    hostWeights: find('host-weights-'),
    vulcanAddon: find('vulcan-addon-'),
  }
}

export async function buildRoleTraceDist(root: string, distDir: string, outDir: string): Promise<{ bundlePath: string; chunks: number }> {
  const src = resolve(root, 'src')
  const assets = readBuiltAssetNames(distDir)
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { version: string; repository?: { url?: string } }
  const repoUrl = (pkg.repository?.url ?? 'https://github.com/Whq02/MercuryCLI').replace(/^git\+/, '').replace(/\.git$/, '')
  const macro = {
    VERSION: pkg.version,
    PACKAGE_URL: repoUrl,
    NATIVE_PACKAGE_URL: `${repoUrl}/releases`,
    FEEDBACK_CHANNEL: '/feedback',
    BUILD_TIME: '2026-01-01T00:00:00.000Z',
    VERSION_CHANGELOG: '',
    ISSUES_EXPLAINER: 'report the issue with /feedback',
  }
  mkdirSync(outDir, { recursive: true })
  for (const name of readdirSync(distDir)) {
    if (name === BUNDLE_FILES.cli || name.startsWith('chunk-')) continue
    const srcPath = resolve(distDir, name)
    const dstPath = join(outDir, name)
    if (statSync(srcPath).isDirectory()) {
      symlinkSync(srcPath, dstPath, 'junction')
    } else {
      copyFileSync(srcPath, dstPath)
    }
  }
  const lazyImports = inFileLazyImports(root, src, BUNDLE_SPLIT_POINTS)
  const built = await Bun.build({
    entrypoints: [resolve(root, BUNDLE_ENTRIES.cli)],
    naming: { entry: BUNDLE_FILES.cli, chunk: 'chunk-[hash].mjs' },
    splitting: true,
    target: 'node',
    format: 'esm',
    sourcemap: 'none',
    minify: { whitespace: false, syntax: true, identifiers: false },
    plugins: [createResolvePlugin(root, src), lazyImports.rewriter],
    banner: entryUrlBanner(BUNDLE_FILES.cli),
    loader: { '.md': 'text', '.txt': 'text', '.sh': 'text', '.py': 'text', '.html': 'text', '.xml': 'text', '.dot': 'text' },
    define: {
      MACRO: JSON.stringify(macro),
      MERCURY_DOC_PAGES_ASSET: JSON.stringify(assets.docPages),
      MERCURY_CHANGELOG_ASSET: JSON.stringify(assets.changelog),
      MERCURY_HOST_WEIGHTS_ASSET: JSON.stringify(assets.hostWeights),
      MERCURY_VULCAN_ADDON_ASSET: JSON.stringify(assets.vulcanAddon),
      MERCURY_VULCAN_ADDON_DIGEST: JSON.stringify('0'.repeat(64)),
      'process.env.NODE_ENV': JSON.stringify('production'),
      'import.meta.url': ENTRY_URL_BINDING,
    },
  })
  if (!built.success) {
    throw new Error(`role trace build failed: ${built.logs.map(String).join('\n')}`)
  }
  const files: CliFile[] = []
  for (const output of built.outputs) {
    files.push({ name: basename(output.path), text: await output.text() })
  }
  const named = nameChunksByContent(files, BUNDLE_FILES.cli)
  for (const file of named) {
    writeFileSync(join(outDir, file.name), instrumentChunkText(file.name, file.text))
  }
  return { bundlePath: join(outDir, BUNDLE_FILES.cli), chunks: named.length - 1 }
}
