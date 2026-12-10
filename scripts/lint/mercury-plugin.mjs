import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const TERM_ENV_NAMES = new Set([
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'WT_SESSION',
  'KITTY_WINDOW_ID',
  'WEZTERM_EXECUTABLE',
  'ITERM_SESSION_ID',
  'GHOSTTY_RESOURCES_DIR',
  'ALACRITTY_SOCKET',
  'KONSOLE_VERSION',
])

const TERM_FAST_RE = /TERM_PROGRAM|WT_SESSION|KITTY_WINDOW_ID|WEZTERM_EXECUTABLE|ITERM_SESSION_ID|GHOSTTY_RESOURCES_DIR|ALACRITTY_SOCKET|KONSOLE_VERSION/
const COMMENT_FAST_RE = /\/\/|\/\*/

const KEEP_COMMENT = /^\s*(?:\/?\s*<reference\b|\/?\s*<amd-|#?\s*source(?:MappingURL|URL)=|@ts-(?:expect-error|ignore|nocheck|check)\b|@jsx|!|@license\b|@preserve\b|[#@]__(?:PURE|NO_SIDE_EFFECTS)__|gate-(?:class|watch|env|inputs):|webpackChunkName\b|@flow\b)/
const CUT_OUTPUT_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'platform', 'text', 'cutOutput.ts')
const BANNED_CUT_FN_NAMES = new Set(['generatePreview', 'boundNotificationResult', 'truncateMcpContent', 'cutAroundSpillNotice', 'getLargeOutputInstructions'])
const ADHOC_CUT_MARKER_RE = /\[\s*\.\.\.\s*[\s\S]*?(?:omitted|truncated)|\[[^\]]*\b(?:characters|chars|bytes|lines?)\s+(?:omitted|removed|truncated|skipped)\b|\[Output truncated:|\[Report shortened to fit|\[First-page preview cut at|\[\+\d*\s*more line|…\s*\[(?:truncated|line clamped|line truncated|\d+[^\]]*skipped)|\[…\s+[^\]]*omitted/i
const ADHOC_CUT_FAST_RE = /omitted|truncated|removed|skipped|shortened|line clamped|more line|generatePreview|boundNotificationResult|truncateMcpContent|cutAroundSpillNotice|getLargeOutputInstructions/i
const ADHOC_CUT_MSG = 'Ad-hoc model-facing cut or marker is forbidden here: route every model-facing cut through cutForModel() / formatCutMarker() in src/platform/text/cutOutput.ts.'
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SOURCE_ROOT = join(ROOT, 'src')
const SOURCE_DIR = SOURCE_ROOT + sep
const TEST_DIR = join(ROOT, 'scripts') + sep
const DRIVER_DIR = join(ROOT, 'scripts', 'lib') + sep
const WRITTEN_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"\n]+)['"]/gm
const SCRIPT_LITERAL = /['"`]([\w@.\/-]+\.(?:ts|tsx|mts|mjs|js|cjs))['"`]/g
const SOURCE_WORD = /(?<![\w@.-])src(?![\w@.-])/g
const PATH_CHAR = /[\w@.\/-]/
const UP_ONLY = /^(?:\.\/)?(?:\.\.\/)+$/
const OPENS_PATH = new Set(["'", '"', '`', '}'])
const ROOT_ALIAS = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*([^\n]+)/g
const DOTS_LITERAL = /['"`]((?:\.\.?\/?)+)['"`]/g
const LOAD_CALL = /\b(?:import|require)\s*\(/g
const SEARCHED_WORD = /\.(?:includes|startsWith|endsWith|indexOf)\(\s*$/
const JOINED_SEGMENT = /^\s*,\s*['"`]([\w@.-]+)['"`]/
const sourceReach = new Map()
let sourceEntries

function localModule(from, specifier) {
  if (typeof specifier !== 'string' || (!specifier.startsWith('.') && !specifier.startsWith('/'))) return null
  const base = resolve(dirname(from), specifier)
  if (base.startsWith(SOURCE_DIR)) return base
  for (const path of [base, base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`]) {
    if (existsSync(path) && statSync(path).isFile()) return path
  }
  return null
}

function localScript(from, literal) {
  for (const path of [resolve(dirname(from), literal), resolve(ROOT, literal)]) {
    if (path !== from && path.startsWith(TEST_DIR) && !path.startsWith(DRIVER_DIR) && existsSync(path) && statSync(path).isFile()) return path
  }
  return null
}

function baseOf(file, expression, aliases) {
  const head = expression.trim()
  if (aliases.has(head) || head === 'process.cwd()') return ROOT
  if (!/import\.meta|__dirname/.test(head)) return null
  return resolve(dirname(file), ...[...head.matchAll(DOTS_LITERAL)].map(m => m[1]))
}

function rootAliases(file, text) {
  const aliases = new Set()
  for (const match of text.matchAll(ROOT_ALIAS)) {
    if (baseOf(file, match[2], aliases) === ROOT) aliases.add(match[1])
  }
  return aliases
}

function topLevelArguments(text) {
  const parts = []
  let depth = 0
  let from = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(from, i))
      from = i + 1
    }
  }
  parts.push(text.slice(from))
  return parts
}

function joinsSourceRoot(file, text, quote, aliases) {
  let depth = 0
  let open = quote - 1
  for (; open >= 0 && open > quote - 400; open--) {
    const c = text[open]
    if (c === ')' || c === ']') depth++
    else if (c === '(' || c === '[') {
      if (depth === 0) break
      depth--
    }
  }
  if (open < 0 || text[open] !== '(' || !/\b(?:join|resolve)\s*$/.test(text.slice(Math.max(0, open - 12), open))) return false
  const [head, ...segments] = topLevelArguments(text.slice(open + 1, quote)).slice(0, -1)
  const base = baseOf(file, head, aliases)
  if (base === null) return false
  const literals = segments.map(part => /^\s*['"`]([^'"`]*)['"`]\s*$/.exec(part)?.[1])
  if (literals.some(part => part === undefined)) return false
  return resolve(base, ...literals.filter(part => part !== ''), 'src') === SOURCE_ROOT
}

function interpolatesSourceRoot(text, brace, aliases) {
  const open = text.lastIndexOf('${', brace)
  return open !== -1 && (aliases.has(text.slice(open + 2, brace).trim()) || text.slice(open + 2, brace).trim() === 'process.cwd()')
}

function isSourceEntry(name) {
  sourceEntries ??= new Set(readdirSync(SOURCE_ROOT))
  return sourceEntries.has(name)
}

function namesSource(file, text, at, aliases) {
  let start = at
  while (start > 0 && PATH_CHAR.test(text[start - 1])) start--
  let end = at + 3
  while (end < text.length && PATH_CHAR.test(text[end])) end++
  const prefix = text.slice(start, at)
  const rest = text.slice(at + 3, end)
  if (UP_ONLY.test(prefix)) {
    const path = resolve(dirname(file), prefix + 'src' + rest)
    return path === SOURCE_ROOT || path.startsWith(SOURCE_DIR)
  }
  const before = text[start - 1]
  const after = text[end]
  if ((prefix !== '' && prefix !== './' && prefix !== '/') || !OPENS_PATH.has(before)) return false
  if (before !== '}' && after !== before && !(before === '`' && after === '$')) return false
  if (before !== '}' && SEARCHED_WORD.test(text.slice(Math.max(0, start - 20), start - 1))) return false
  if (rest !== '' && rest !== '/') return isSourceEntry(rest.split('/')[1])
  if (before === '}') return prefix === '/' && interpolatesSourceRoot(text, start - 1, aliases)
  if (prefix !== '') return false
  const next = JOINED_SEGMENT.exec(text.slice(end + 1, end + 200))
  return (next !== null && isSourceEntry(next[1])) || joinsSourceRoot(file, text, start - 1, aliases)
}

function callSpans(text) {
  const spans = []
  for (const match of text.matchAll(LOAD_CALL)) {
    const from = match.index + match[0].length
    let depth = 0
    let to = from
    for (; to < text.length && to < from + 400; to++) {
      if (text[to] === '(') depth++
      else if (text[to] === ')' && depth-- === 0) break
    }
    spans.push([from, to])
  }
  return spans
}

function sourceReachedIn(file, text, test) {
  const name = relative(ROOT, file)
  for (const match of text.matchAll(WRITTEN_SPECIFIER)) {
    const target = localModule(file, match[1])
    if (target === null || target.startsWith(DRIVER_DIR)) continue
    const note = target.startsWith(SOURCE_DIR) ? `${name} imports ${relative(ROOT, target)}` : sourceReachedFrom(target)
    if (note !== null) return { index: match.index, note }
  }
  if (text.includes('src')) {
    const aliases = rootAliases(file, text)
    const spans = test ? null : callSpans(text)
    for (const match of text.matchAll(SOURCE_WORD)) {
      const at = match.index
      if (spans !== null && !spans.some(([from, to]) => at >= from && at < to)) continue
      if (namesSource(file, text, at, aliases)) return { index: at, note: test ? `${name} names a path under src/` : `${name} imports a path under src/` }
    }
  }
  for (const match of text.matchAll(SCRIPT_LITERAL)) {
    const target = localScript(file, match[1])
    const note = target === null ? null : sourceReachedFrom(target)
    if (note !== null) return { index: match.index, note }
  }
  return null
}

function sourceReachedFrom(file) {
  if (sourceReach.has(file)) return sourceReach.get(file)
  sourceReach.set(file, null)
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const note = sourceReachedIn(file, text, false)?.note ?? null
  sourceReach.set(file, note)
  return note
}

function isBarePackage(spec) {
  if (typeof spec !== 'string' || spec.length === 0) return false
  if (spec.startsWith('node:') || spec.startsWith('bun:')) return false
  if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('\\') || spec.startsWith('file:')) return false
  if (/^[A-Za-z]:[\\/]/.test(spec)) return false
  return true
}

function literalString(node) {
  if (!node) return null
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node.type === 'TemplateLiteral' && node.quasis.length > 0) {
    return node.quasis[0].value.cooked ?? node.quasis[0].value.raw ?? ''
  }
  return null
}

function isCreateRequireImportMeta(node) {
  if (!node || node.type !== 'CallExpression') return false
  const callee = node.callee
  const isCR =
    (callee.type === 'Identifier' && callee.name === 'createRequire') ||
    (callee.type === 'MemberExpression' &&
      !callee.computed &&
      callee.property.type === 'Identifier' &&
      callee.property.name === 'createRequire')
  if (!isCR || node.arguments.length < 1) return false
  const arg = node.arguments[0]
  return (
    arg.type === 'MemberExpression' &&
    !arg.computed &&
    arg.object.type === 'MetaProperty' &&
    arg.object.meta.name === 'import' &&
    arg.object.property.name === 'meta' &&
    arg.property.type === 'Identifier' &&
    arg.property.name === 'url'
  )
}

export default {
  meta: { name: 'mercury' },
  rules: {
    'no-terminal-name-check': {
      createOnce(context) {
        return {
          before() {
            return TERM_FAST_RE.test(context.sourceCode.text)
          },
          MemberExpression(node) {
            if (!node.computed && node.property.type === 'Identifier' && TERM_ENV_NAMES.has(node.property.name)) {
              context.report({
                node,
                message: `Terminal-name check (${node.property.name}) belongs in src/screen/renderer/terminal-session/capabilities.ts.`,
              })
            } else if (
              node.computed &&
              node.property.type === 'Literal' &&
              typeof node.property.value === 'string' &&
              TERM_ENV_NAMES.has(node.property.value)
            ) {
              context.report({
                node,
                message: `Terminal-name check (${node.property.value}) belongs in src/screen/renderer/terminal-session/capabilities.ts.`,
              })
            }
          },
          Property(node) {
            if (
              node.parent &&
              node.parent.type === 'ObjectPattern' &&
              !node.computed &&
              node.key.type === 'Identifier' &&
              TERM_ENV_NAMES.has(node.key.name)
            ) {
              context.report({
                node,
                message: `Terminal-name check (${node.key.name}) belongs in src/screen/renderer/terminal-session/capabilities.ts.`,
              })
            }
          },
        }
      },
    },
    'no-bare-create-require': {
      createOnce(context) {
        let localNames
        return {
          before() {
            if (!context.sourceCode.text.includes('createRequire')) return false
            localNames = new Set()
            return true
          },
          VariableDeclarator(node) {
            if (node.id.type === 'Identifier' && isCreateRequireImportMeta(node.init)) {
              localNames.add(node.id.name)
            }
          },
          CallExpression(node) {
            let arg = null
            if (isCreateRequireImportMeta(node.callee)) {
              arg = node.arguments[0]
            } else if (
              node.callee.type === 'MemberExpression' &&
              !node.callee.computed &&
              node.callee.property.type === 'Identifier' &&
              node.callee.property.name === 'resolve' &&
              isCreateRequireImportMeta(node.callee.object)
            ) {
              arg = node.arguments[0]
            } else if (node.callee.type === 'Identifier' && localNames.has(node.callee.name)) {
              arg = node.arguments[0]
            } else if (
              node.callee.type === 'MemberExpression' &&
              !node.callee.computed &&
              node.callee.property.type === 'Identifier' &&
              node.callee.property.name === 'resolve' &&
              node.callee.object.type === 'Identifier' &&
              localNames.has(node.callee.object.name)
            ) {
              arg = node.arguments[0]
            }
            if (arg) {
              const spec = literalString(arg)
              if (spec !== null && isBarePackage(spec)) {
                context.report({
                  node,
                  message: `createRequire(import.meta.url) on bare package "${spec}" is banned; import statically or resolve from a vendored path.`,
                })
              }
            }
          },
        }
      },
    },
    'no-unused-imports': {
      createOnce(context) {
        let imported
        let used
        return {
          before() {
            imported = []
            used = new Set()
            return /\.(?:ts|tsx|mts|cts)$/.test(context.filename) && context.sourceCode.text.includes('import')
          },
          ImportDeclaration(node) {
            for (const specifier of node.specifiers) imported.push(specifier.local)
          },
          Identifier(node) {
            const owner = node.parent?.type
            if (owner !== 'ImportSpecifier' && owner !== 'ImportDefaultSpecifier' && owner !== 'ImportNamespaceSpecifier') used.add(node.name)
          },
          JSXIdentifier(node) {
            used.add(node.name)
          },
          'Program:exit'() {
            for (const local of imported) {
              if (!used.has(local.name)) context.report({ node: local, message: `${local.name} is imported and never used: delete it from the import.` })
            }
          },
        }
      },
    },
    'no-source-in-tests': {
      createOnce(context) {
        let file
        return {
          before() {
            file = resolve(context.filename)
            return file.startsWith(TEST_DIR) && basename(file).startsWith('prove-')
          },
          Program(node) {
            const text = context.sourceCode.text
            const reached = sourceReachedIn(file, text, true)
            if (reached === null) return
            const line = text.slice(0, reached.index).split('\n').length
            context.report({
              node,
              message: `Line ${line}: this test reaches the product's source (${reached.note}). A test never imports, runs, builds, reads or copies a file under src/: it drives the built product, dist/mercury.mjs (a headless run, one of its commands, a stand-in model on loopback), or goes through a driver in scripts/lib.`,
            })
          },
        }
      },
    },
    'no-code-comments': {
      createOnce(context) {
        return {
          before() {
            return COMMENT_FAST_RE.test(context.sourceCode.text)
          },
          Program() {
            const comments = context.sourceCode.getAllComments()
            for (const c of comments) {
              if (c.type === 'Shebang') continue
              if (KEEP_COMMENT.test(c.value)) continue
              context.report({
                loc: c.loc,
                message: 'Code comments are forbidden in tracked Mercury code.',
              })
            }
          },
        }
      },
    },
    'no-tool-view-coupling': {
      createOnce(context) {
        const REACT_OR_YOGA_RE = /^(?:react|react-reconciler|yoga)(?:\/|$|-)/
        const ALLOWED_TOOL_LEAVES_RE =
          /^src\/tools\/kit\/(?:names\/[^/]+|meta\/[^/]+|toolMeta|toolLimits|tool|toolUseIds|toolErrors|toolTable|commandDisplay|truncatedOutput|shellTools|toolProgress)(?:\.[cm]?[jt]sx?)?$/
        const UI_SIDE_RE =
          /(?:^|\/)src\/(?:screen|permissions\/cards)\/|(?:^|\/)src\/boot\/main\/interactiveLaunch\.tsx?$|(?:^|\/)src\/.*\.tsx$/
        const resolveSpec = (fromFile, spec) => {
          if (typeof spec !== 'string' || spec.length === 0) return null
          const normalized = spec.replace(/\\/g, '/')
          if (normalized.startsWith('src/')) return normalized
          if (!normalized.startsWith('.')) return normalized
          const abs = resolve(dirname(fromFile), normalized).replace(/\\/g, '/')
          const idx = abs.lastIndexOf('/src/')
          return idx >= 0 ? abs.slice(idx + 1) : normalized
        }
        const isTypeOnlyImport = node =>
          node.importKind === 'type' ||
          (Array.isArray(node.specifiers) && node.specifiers.length > 0 && node.specifiers.every(s => s.importKind === 'type'))
        const isTypeOnlyExport = node =>
          node.exportKind === 'type' ||
          (Array.isArray(node.specifiers) && node.specifiers.length > 0 && node.specifiers.every(s => s.exportKind === 'type'))
        let file = ''
        let relFile = ''
        let isToolFile = false
        let isAllowedToolLeaf = false
        let isScreenSide = false
        let reported = false
        let createRequireFns
        let moduleNamespaces
        let requireAliases
        const isCreateRequireCall = node => {
          if (!node || node.type !== 'CallExpression') return false
          const callee = node.callee
          if (callee?.type === 'Identifier' && createRequireFns.has(callee.name)) return true
          if (
            callee?.type === 'MemberExpression' &&
            !callee.computed &&
            callee.object?.type === 'Identifier' &&
            moduleNamespaces.has(callee.object.name) &&
            callee.property?.type === 'Identifier' &&
            callee.property.name === 'createRequire'
          ) {
            return true
          }
          return false
        }
        const checkSpec = (node, spec) => {
          const target = resolveSpec(file, spec)
          if (target === null) return
          if (isToolFile) {
            if (
              REACT_OR_YOGA_RE.test(target) ||
              target.startsWith('src/screen/') ||
              target.startsWith('src/permissions/cards/')
            ) {
              reported = true
              context.report({
                node,
                message: `Tool execution code under src/tools/ cannot value-import React, src/screen/, or src/permissions/cards/ ("${spec}"). Type-only imports (\`import type\`) are allowed; put rendering in src/screen/tool-views/<family>.tsx and register it in src/screen/tool-views/registry.ts.`,
              })
              return
            }
            if (isAllowedToolLeaf && target.startsWith('src/tools/') && !ALLOWED_TOOL_LEAVES_RE.test(target)) {
              reported = true
              context.report({
                node,
                message: `Shared tool leaf "${relFile}" cannot value-import non-leaf tool module ("${spec}"). Shared leaves under src/tools/kit/ may only value-import platform/engine leaves or other allowed tool leaves so screen views never pull tool execution code.`,
              })
            }
            return
          }
          if (isScreenSide && target.startsWith('src/tools/') && !ALLOWED_TOOL_LEAVES_RE.test(target)) {
            reported = true
            context.report({
              node,
              message: `UI code cannot value-import tool execution or legacy tool-UI modules ("${spec}"). Type-only imports (\`import type\`) are allowed; look up views via findToolView() in src/screen/tool-views/registry.ts and read shared constants from src/tools/kit/toolMeta.ts, src/tools/kit/meta/, or src/tools/kit/names/.`,
            })
          }
        }
        return {
          before() {
            file = resolve(context.filename).replace(/\\/g, '/')
            const srcIdx = file.lastIndexOf('/src/')
            relFile = srcIdx >= 0 ? file.slice(srcIdx + 1) : file
            isToolFile = /(?:^|\/)src\/tools\//.test(file)
            isAllowedToolLeaf = isToolFile && ALLOWED_TOOL_LEAVES_RE.test(relFile)
            isScreenSide = UI_SIDE_RE.test(file)
            reported = false
            createRequireFns = new Set(['createRequire'])
            moduleNamespaces = new Set()
            requireAliases = new Set()
            return isToolFile || isScreenSide
          },
          ImportDeclaration(node) {
            const src = node.source?.value
            if (src === 'module' || src === 'node:module') {
              for (const s of node.specifiers ?? []) {
                if (s.type === 'ImportSpecifier' && s.imported?.name === 'createRequire' && s.local?.name) {
                  createRequireFns.add(s.local.name)
                } else if ((s.type === 'ImportDefaultSpecifier' || s.type === 'ImportNamespaceSpecifier') && s.local?.name) {
                  moduleNamespaces.add(s.local.name)
                }
              }
            }
            if (isTypeOnlyImport(node)) return
            checkSpec(node, src)
          },
          VariableDeclarator(node) {
            if (node.id?.type === 'Identifier' && isCreateRequireCall(node.init)) {
              requireAliases.add(node.id.name)
            }
          },
          ExportNamedDeclaration(node) {
            if (!node.source || isTypeOnlyExport(node)) return
            checkSpec(node, node.source.value)
          },
          ExportAllDeclaration(node) {
            if (!node.source || node.exportKind === 'type') return
            checkSpec(node, node.source.value)
          },
          ImportExpression(node) {
            const spec = literalString(node.source)
            if (spec !== null) checkSpec(node, spec)
          },
          CallExpression(node) {
            if (node.arguments.length < 1) return
            const spec = literalString(node.arguments[0])
            if (spec === null) return
            if (
              (node.callee?.type === 'Identifier' && (node.callee.name === 'require' || requireAliases.has(node.callee.name))) ||
              isCreateRequireCall(node.callee)
            ) {
              checkSpec(node, spec)
            }
          },
          'Program:exit'(node) {
            if (isToolFile && file.endsWith('.tsx') && !reported) {
              context.report({
                node,
                message: `Tool files under src/tools/ cannot be .tsx. Move JSX rendering to src/screen/tool-views/<family>.tsx and register it in src/screen/tool-views/registry.ts.`,
              })
            }
          },
        }
      },
    },
    'shared-prefix-section-class': {
      createOnce(context) {
        const SESSION_IDENT_RE = /\b(getSessionId|scratchpadLineFor|composeEntryPage|memoryAtStartForSession)\b/
        return {
          before() {
            return /systemPromptSection|keyedSystemPromptSection/.test(context.sourceCode.text)
          },
          CallExpression(node) {
            const callee = node.callee
            if (!callee || callee.type !== 'Identifier') return
            const isKeyed = callee.name === 'keyedSystemPromptSection'
            const isPlain = callee.name === 'systemPromptSection'
            if (!isKeyed && !isPlain) return
            const args = node.arguments ?? []
            const classArg = isKeyed ? args[3] : args[2]
            const nameArg = args[0]
            if (!classArg || classArg.type !== 'Literal' || (classArg.value !== 'product' && classArg.value !== 'project')) return
            const sectionName = nameArg && nameArg.type === 'Literal' && typeof nameArg.value === 'string' ? nameArg.value : '<unnamed>'
            const text = context.sourceCode.getText(node)
            const match = SESSION_IDENT_RE.exec(text)
            if (!match) return
            if (sectionName === 'mission') return
            context.report({
              node,
              message: `Section "${sectionName}" declared as "${classArg.value}" reads session-scoped data (${match[1]}); declare it as "session" instead.`,
            })
          },
        }
      },
    },
    'no-local-fit-outside-module': {
      createOnce(context) {
        const LOCAL_FIT_NAMES = new Set([
          'ADMISSION_SHARE',
          'ENGINE_SHARED_GPU_MARGIN',
          'COPYEDIT_RUNTIME_BYTES',
          'HELPER_2B_PROJECTED_BYTES',
          'HELPER_4B_PROJECTED_BYTES',
          'parseLinuxMemAvailable',
          'parseDarwinVmStat',
          'parseMetalWorkingSet',
          'parseNvidiaSmiLine',
        ])
        const LOCAL_FIT_NAME_RE = /^(?:METAL_DEFAULT_WORKING_SET|.*WORKING_SET.*|.*USABLE_MEMORY_SHARE.*|parse(?:NvidiaSmi|RocmSmi|MetalWorking|DarwinVmStat|LinuxMemAvailable).*)$/
        const LOCAL_FIT_PATTERNS = /recommendedMaxWorkingSetSize|MemAvailable:\\s|page size of \\(\\d\+\\) bytes|--query-gpu=memory\.|--showmeminfo/
        const TOTAL_MEM_IDENT_RE = /^(?:totalMemoryBytes|totalBytes|ramBytes|machineBytes)$/
        const SHARE_IDENT_RE = /(?:WORKING_SET|MEMORY_SHARE|RAM_SHARE|USABLE_SHARE)$/
        const LOCAL_FIT_MSG = 'Local model sizing and machine-memory probing belong in src/models/local-fit/ (use readLocalMachine, evaluateLocalFit, or readAvailableRamBytes).'
        const isTotalMemExpr = expr =>
          (expr.type === 'Identifier' && TOTAL_MEM_IDENT_RE.test(expr.name)) ||
          (expr.type === 'CallExpression' && expr.callee?.type === 'Identifier' && expr.callee.name === 'totalmem')
        const isFractionExpr = expr =>
          (expr.type === 'Literal' && typeof expr.value === 'number' && expr.value > 0 && expr.value < 1) ||
          (expr.type === 'Identifier' && SHARE_IDENT_RE.test(expr.name))
        let skip = false
        return {
          before() {
            const normalized = context.filename.replaceAll('\\', '/')
            skip = normalized.includes('/src/models/local-fit/') || normalized.endsWith('/src/models/hosting/ssh.ts') || normalized.endsWith('/src/integrations/media/host.ts')
            return !skip
          },
          VariableDeclarator(node) {
            if (node.id.type === 'Identifier' && (LOCAL_FIT_NAMES.has(node.id.name) || LOCAL_FIT_NAME_RE.test(node.id.name))) {
              context.report({ node, message: `${node.id.name}: ${LOCAL_FIT_MSG}` })
            }
          },
          FunctionDeclaration(node) {
            if (node.id && (LOCAL_FIT_NAMES.has(node.id.name) || LOCAL_FIT_NAME_RE.test(node.id.name))) {
              context.report({ node, message: `${node.id.name}: ${LOCAL_FIT_MSG}` })
            }
          },
          BinaryExpression(node) {
            if (node.operator !== '*') return
            if ((isTotalMemExpr(node.left) && isFractionExpr(node.right)) || (isTotalMemExpr(node.right) && isFractionExpr(node.left))) {
              context.report({ node, message: `Do not multiply total memory by a share outside src/models/local-fit/: ${LOCAL_FIT_MSG}` })
            }
          },
          Literal(node) {
            if (typeof node.value === 'string' && LOCAL_FIT_PATTERNS.test(node.value)) {
              context.report({ node, message: LOCAL_FIT_MSG })
            } else if (node.regex && LOCAL_FIT_PATTERNS.test(node.regex.pattern)) {
              context.report({ node, message: LOCAL_FIT_MSG })
            }
          },
        }
      },
    },
    'no-adhoc-model-cut': {
      createOnce(context) {
        return {
          before() {
            if (resolve(context.filename) === CUT_OUTPUT_FILE) return false
            return ADHOC_CUT_FAST_RE.test(context.sourceCode.text)
          },
          Literal(node) {
            if (typeof node.value === 'string' && ADHOC_CUT_MARKER_RE.test(node.value)) {
              context.report({ node, message: ADHOC_CUT_MSG })
            }
          },
          TemplateLiteral(node) {
            const joined = node.quasis.map(q => q.value.cooked ?? q.value.raw ?? '').join(' 0 ')
            if (ADHOC_CUT_MARKER_RE.test(joined)) {
              context.report({ node, message: ADHOC_CUT_MSG })
            }
          },
          FunctionDeclaration(node) {
            if (node.id && BANNED_CUT_FN_NAMES.has(node.id.name)) {
              context.report({ node: node.id, message: ADHOC_CUT_MSG })
            }
          },
          VariableDeclarator(node) {
            if (node.id.type === 'Identifier' && BANNED_CUT_FN_NAMES.has(node.id.name)) {
              context.report({ node: node.id, message: ADHOC_CUT_MSG })
            }
          },
        }
      },
    },
    'turn-history-through-append': {
      createOnce(context) {
        const TURN_HISTORY_MSG =
          'Every user or attachment row joining a turn history must go through appendTurnHistoryRow / appendTurnHistoryRows / emitStopHookRow / appendSettledToolResults in src/engine/loop/turn/turnHistory.ts so live wire history and persisted transcript never diverge.'
        const TERMINAL_ATTACHMENT_TYPES = new Set(['max_turns_reached', 'loop_stopped'])
        const TERMINAL_ATTACHMENT_VARS = new Set(['loopStoppedRecord'])
        const HISTORY_ARRAY_NAMES = new Set([
          'turnRecords',
          'toolResults',
          'messagesForRequest',
          'nextMessages',
          'candidate',
          'messages',
          'history',
          'view',
        ])
        const MUTATING_METHODS = new Set(['push', 'unshift', 'splice', 'concat'])
        const DOOR_TARGET_ARG_INDEX = new Map([
          ['appendTurnHistoryRow', 0],
          ['appendTurnHistoryRows', 0],
          ['emitStopHookRow', 0],
          ['appendSettledToolResults', 0],
          ['runStopHookGate', 1],
        ])
        let inTurnLoop = false
        let normalizedPath = ''
        const isTerminalAttachmentArg = (expr) => {
          if (!expr) return false
          if (expr.type === 'Identifier' && TERMINAL_ATTACHMENT_VARS.has(expr.name)) return true
          if (expr.type === 'MemberExpression' && expr.property?.type === 'Identifier' && TERMINAL_ATTACHMENT_VARS.has(expr.property.name)) return true
          if (expr.type === 'CallExpression' && expr.callee?.type === 'Identifier' && expr.callee.name === 'createAttachmentMessage') {
            const first = expr.arguments?.[0]
            if (first?.type === 'ObjectExpression') {
              const typeProp = first.properties.find(p => p.type === 'Property' && p.key?.type === 'Identifier' && p.key.name === 'type')
              if (typeProp?.value?.type === 'Literal' && TERMINAL_ATTACHMENT_TYPES.has(String(typeProp.value.value))) return true
            }
          }
          return false
        }
        const checkTypeAssertion = (node) => {
          const ann = node.typeAnnotation
          const text = ann ? context.sourceCode.getText(ann) : ''
          if (text.includes('RecordedHistoryRow') || text.includes('RECORDED_ROW_BRAND')) {
            context.report({ node, message: `Casting to RecordedHistoryRow bypasses the turn-history door. ${TURN_HISTORY_MSG}` })
          }
        }
        return {
          before() {
            normalizedPath = context.filename.replaceAll('\\', '/')
            inTurnLoop = normalizedPath.includes('/src/engine/loop/turn/') && !normalizedPath.endsWith('/src/engine/loop/turn/turnHistory.ts')
            return inTurnLoop
          },
          TSAsExpression(node) {
            checkTypeAssertion(node)
          },
          TSTypeAssertion(node) {
            checkTypeAssertion(node)
          },
          CallExpression(node) {
            if (node.callee?.type === 'Identifier') {
              const name = node.callee.name
              if (name === 'recordedHistoryFromSeed' && !normalizedPath.endsWith('/src/engine/loop/turn/makeRequest.ts')) {
                context.report({ node, message: `recordedHistoryFromSeed is restricted to turn entry and compaction in makeRequest.ts. ${TURN_HISTORY_MSG}` })
                return
              }
              if (
                name === 'recordedAssistantReply' &&
                !normalizedPath.endsWith('/src/engine/loop/turn/readStream.ts') &&
                !normalizedPath.endsWith('/src/engine/loop/turn/turnState.ts') &&
                !normalizedPath.endsWith('/src/engine/loop/turn/noToolReply.ts')
              ) {
                context.report({ node, message: `recordedAssistantReply is restricted to settled assistant replies. ${TURN_HISTORY_MSG}` })
                return
              }
              if (DOOR_TARGET_ARG_INDEX.has(name)) {
                const argIdx = DOOR_TARGET_ARG_INDEX.get(name)
                const targetArg = node.arguments?.[argIdx]
                if (targetArg?.type === 'ArrayExpression') {
                  context.report({ node: targetArg, message: `Passing a throwaway array literal to ${name} drops rows from live history. ${TURN_HISTORY_MSG}` })
                }
                return
              }
            }
            if (
              node.callee?.type === 'MemberExpression' &&
              node.callee.property?.type === 'Identifier' &&
              MUTATING_METHODS.has(node.callee.property.name)
            ) {
              const obj = node.callee.object
              const targetName =
                obj?.type === 'Identifier'
                  ? obj.name
                  : obj?.type === 'MemberExpression' && obj.property?.type === 'Identifier'
                    ? obj.property.name
                    : null
              if (targetName !== null && HISTORY_ARRAY_NAMES.has(targetName)) {
                context.report({
                  node,
                  message: `Direct ${targetName}.${node.callee.property.name}(...) bypasses the turn-history door. ${TURN_HISTORY_MSG}`,
                })
                return
              }
            }
            const calleeName =
              node.callee?.type === 'Identifier'
                ? node.callee.name
                : node.callee?.type === 'MemberExpression' && node.callee.property?.type === 'Identifier'
                  ? node.callee.property.name
                  : null
            if (calleeName === 'emit' && node.arguments?.[0]?.type === 'ObjectExpression') {
              const props = node.arguments[0].properties
              const kindProp = props.find(p => p.type === 'Property' && p.key?.type === 'Identifier' && p.key.name === 'kind')
              const kindVal = kindProp?.value?.type === 'Literal' ? String(kindProp.value.value) : null
              if (kindVal === 'hook_message') {
                context.report({ node, message: `Direct emit({ kind: 'hook_message' }) bypasses live history sync. ${TURN_HISTORY_MSG}` })
              } else if (kindVal === 'attachment') {
                const msgProp = props.find(p => p.type === 'Property' && p.key?.type === 'Identifier' && p.key.name === 'message')
                if (!isTerminalAttachmentArg(msgProp?.value)) {
                  context.report({ node, message: `Direct emit({ kind: 'attachment' }) bypasses live history sync. ${TURN_HISTORY_MSG}` })
                }
              }
            }
          },
          Property(node) {
            if (node.key?.type !== 'Identifier' || node.key.name !== 'messages' || node.value?.type !== 'ArrayExpression') return
            for (const el of node.value.elements) {
              if (!el) continue
              if (el.type !== 'SpreadElement') {
                context.report({ node: el, message: `Bare element in messages: [...] bypasses appendTurnHistoryRow. ${TURN_HISTORY_MSG}` })
              } else if (el.argument?.type === 'ArrayExpression') {
                context.report({ node: el, message: `Spreading an inline array literal into messages: [...] bypasses appendTurnHistoryRow. ${TURN_HISTORY_MSG}` })
              }
            }
          },
        }
      },
    },
  },
}
