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
  },
}
