#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

let failures = 0
let sectionHint = ''
function check(label: string, cond: boolean, detail = '', hint = sectionHint): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}${!cond && hint ? ` | to fix: ${hint}` : ''}`)
}
function section(t: string, hint = ''): void {
  sectionHint = hint
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

const RULE = 'no-hand-edit-generated-file'
const PROJECT = '/work/project'

async function main(): Promise<void> {
  delete process.env.MERCURY_WARDS
  const { chmodSync, mkdtempSync, openSync, readSync, closeSync, readFileSync, readdirSync, rmSync, mkdirSync, symlinkSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join, dirname, relative, isAbsolute, sep } = await import('node:path')
  const { execFileSync } = await import('node:child_process')
  const proofHome = mkdtempSync(join(tmpdir(), 'wards-generated-home-'))
  process.env.MERCURY_CONFIG_DIR = proofHome
  delete process.env.MERCURY_HOME
  process.on('exit', () => rmSync(proofHome, { recursive: true, force: true }))
  const { BUILTIN_WARDS, GENERATED_MARKER, GENERATED_HEAD_LINES, evaluateWards, buildWardDenial } = await import('../../src/permissions/wards/wards.js')
  const hook = await import('../../src/permissions/guards/wardsGuard.js')
  const { registerWardsGuard, resetWardsEngagedSessionsForTest } = hook
  const { judgeToolCall } = await import('../../src/permissions/guards/guards.js')
  const { parseGeneratedAssetsMap, GENERATED_ASSETS_MAP } = await import('../../src/permissions/guards/generatedAssets.js')
  const { runWithCwdOverride } = await import('../../src/platform/files/cwd.js')
  const { judgeGrowth } = await import('../lib/linearGrowth.js')
  type WardWork = import('../../src/permissions/wards/wards.js').WardWork
  const workUnits = (work: WardWork): number => Object.values(work).reduce((sum, n) => sum + n, 0)
  const judgeWork = (points: Array<{ size: number; ms: number }>) => {
    const growth = judgeGrowth(points, { slackMs: 0 })
    return { ...growth, summary: growth.summary.replaceAll('ms', ' work units') }
  }

  const ROOT = join(import.meta.dir, '..', '..')
  type Resolved = { path: string; root: string | undefined }
  type Call = { toolName: string; input: Record<string, unknown>; readHead?: (path: string) => string | undefined; resolvePath?: (path: string) => Resolved }
  const heads = new Map<string, string>()
  const fakeReader = (path: string): string | undefined => heads.get(path)
  const realReader = (path: string): string | undefined => {
    let fd: number
    try {
      fd = openSync(path, 'r')
    } catch {
      return undefined
    }
    const buffer = Buffer.alloc(2048)
    let read = 0
    try {
      read = readSync(fd, buffer, 0, buffer.length, 0)
    } catch {
      return undefined
    } finally {
      closeSync(fd)
    }
    const slice = buffer.subarray(0, read)
    return slice.includes(0) ? undefined : slice.toString('utf8')
  }
  const within = (root: string, path: string): boolean => {
    const below = relative(root, path)
    return below === '' || (below !== '..' && !below.startsWith(`..${sep}`) && !isAbsolute(below))
  }
  const rootedAt = (root: string) => (path: string): Resolved => ({ path, root: within(root, path) ? root : undefined })
  const projectResolver = rootedAt(PROJECT)
  const edit = (file_path: string, new_string = 'const changed = 2', readHead: Call['readHead'] = fakeReader, resolvePath: Call['resolvePath'] = projectResolver): Call => ({
    toolName: 'Edit',
    input: { file_path, old_string: 'const before = 1', new_string },
    readHead,
    resolvePath,
  })
  const write = (file_path: string, content: string, readHead: Call['readHead'] = fakeReader, resolvePath: Call['resolvePath'] = projectResolver): Call => ({ toolName: 'Write', input: { file_path, content }, readHead, resolvePath })
  let metricParity = true
  const verdictOf = (call: Call) => {
    const plain = evaluateWards(BUILTIN_WARDS, call)
    const measured = evaluateWards(BUILTIN_WARDS, call, {})
    metricParity &&= JSON.stringify(plain) === JSON.stringify(measured)
    return plain
  }
  const deniedBy = (call: Call): string | null => {
    const v = verdictOf(call)
    return v.allow ? null : v.rule.name
  }
  const denialText = (call: Call): string => {
    const v = verdictOf(call)
    return v.allow ? 'ALLOWED' : buildWardDenial(v, call.toolName)
  }
  const scriptOf = (command: string): string | null => command.split(/\s+/).find(w => /[\\/]/.test(w) && !w.startsWith('-')) ?? null
  const GATE = 'The commit gate refuses the drift'

  console.log('============================================================')
  console.log(' the generated-file guard — proof')
  console.log('============================================================')

  section('A. the builtin rule exists with a name table and a leading-marker matcher', 'fix the no-hand-edit-generated-file rule in BUILTIN_WARDS (name, scope, generatedPaths rows, leadingMarker, teach) in src/permissions/wards/wards.ts')
  {
    const rule = BUILTIN_WARDS.find(r => r.name === RULE)
    check(`BUILTIN_WARDS carries '${RULE}'`, rule !== undefined, BUILTIN_WARDS.map(r => r.name).join(','))
    check('scope is edit', rule?.scope === 'edit', String(rule?.scope))
    check('the rule carries a generated-path table with generators', Array.isArray(rule?.generatedPaths) && rule.generatedPaths.length > 0 && rule.generatedPaths.every(r => typeof r.pattern === 'string'))
    check('the rule carries a leading-marker regex', typeof rule?.leadingMarker === 'string' && rule.leadingMarker.length > 0)
    check('the teaching says change the source and regenerate, and does not claim a commit gate for every project', typeof rule?.teach === 'string' && rule.teach.includes('Change the source') && rule.teach.includes('generator') && !rule.teach.includes('commit gate'), rule?.teach)
    check('no row names an upgrading command as the way to regenerate', rule !== undefined && rule.generatedPaths!.every(r => !/\b(?:update|upgrade)\b/.test(r.generator ?? '')), rule?.generatedPaths?.filter(r => /\b(?:update|upgrade)\b/.test(r.generator ?? '')).map(r => r.generator).join(' | '))
  }

  section('B. by name — a registered generated asset is refused and the generator is named', 'fix the generatedPaths rows (pattern, generator, sources, check) of the no-hand-edit-generated-file rule in src/permissions/wards/wards.ts, or the wording built by buildWardDenial in the same file')
  {
    const rel = edit('scripts/critters/fixtures/zzz-frames.json')
    check('Edit to the sleep frames (repository-relative) ⇒ denied', deniedBy(rel) === RULE, denialText(rel))
    const abs = edit(`${PROJECT}/scripts/settings/settings-schema.json`)
    const text = denialText(abs)
    check('Edit to the settings schema (absolute path under the project root) ⇒ denied', deniedBy(abs) === RULE, text)
    check('the denial names the rule and quotes the matched name', text.includes(`Ward '${RULE}'`) && text.includes('scripts/settings/settings-schema.json'), text)
    check('the denial names the generator', text.includes('Regenerated by: bun scripts/settings/gen-settings-schema.ts'), text)
    check('the denial names the source to change', text.includes('Source: src/platform/settings/**'), text)
    check('the denial teaches change-the-source', text.includes('Change the source'), text)
    check("the denial names this repository's commit gate and the row's check", text.includes(`${GATE}; its check: bun scripts/settings/prove-settings-schema.ts.`), text)
    const rows: Array<[string, string]> = [
      [`${PROJECT}/scripts/settings/settings-schema.json`, 'bun scripts/settings/gen-settings-schema.ts'],
      [`${PROJECT}/scripts/critters/fixtures/zzz-frames.json`, 'bun scripts/critters/gen-zzz-frames.ts'],
      [`${PROJECT}/assets/completions/_mercury`, 'bun run build.ts && bun scripts/project-services/gen-completions.ts'],
      [`${PROJECT}/src/integrations/skills/bundled/mcp-smithy/SKILL.md`, 'bun scripts/skills/gen-bundled.ts'],
      [`${PROJECT}/src/integrations/skills/bundled/extension-maker/references/CONTRACT.md`, 'bun scripts/extensions/gen-contract.ts'],
      [`${PROJECT}/design-system/live/grids/frame--120x40--dark--truecolor--full.grid.json`, 'bun scripts/ui/generate-visual-baseline.ts'],
      [`${PROJECT}/design-system/live/manifest.json`, 'bun scripts/ui/generate-visual-baseline.ts'],
      [`${PROJECT}/scripts/ui/fixtures/motion-menu/menu-120x40.txt`, 'bun scripts/ui/motion-menu-stills.ts --write'],
      [`${PROJECT}/src/integrations/vulcan-optable/optable.generated.ts`, 'node scripts/vulcan/regen-optable.mjs'],
      [`${PROJECT}/assets/vulcan/addon/core/op_classes.gd`, 'node scripts/vulcan/regen-optable.mjs'],
    ]
    for (const [path, generator] of rows) {
      const t = denialText(edit(path))
      check(`${path.slice(PROJECT.length + 1)} ⇒ denied, regenerated by ${generator}`, t.includes(`Ward '${RULE}'`) && t.includes(`Regenerated by: ${generator}`), t)
    }
    const bundled = denialText(edit(`${PROJECT}/src/integrations/skills/bundled/mcp-smithy/SKILL.md`))
    check('a map row with no separate check names the gate without a check', bundled.includes(`${GATE}.`) && !bundled.includes('its check'), bundled)
    for (const name of ['mcp-smithy.ts', 'mcp-smithyContent.ts', 'provider-apis.ts', 'provider-apisContent.ts', 'skill-forge.ts']) {
      const call = edit(`${PROJECT}/src/integrations/skills/bundled/${name}`)
      const t = denialText(call)
      check(`src/integrations/skills/bundled/${name} with no head to read ⇒ denied by name, regenerated by bun scripts/skills/gen-bundled.ts`, deniedBy(call) === RULE && t.includes(`matched "src/integrations/skills/bundled/${name}"`) && t.includes('Regenerated by: bun scripts/skills/gen-bundled.ts') && t.includes('Source: mercury-skills/**') && t.includes(`${GATE}.`), t)
    }
    for (const name of ['debug.ts', 'index.ts', 'keybindings.ts', 'loop.ts', 'scheduleRemoteAgents.ts', 'skillify.ts', 'updateConfig.ts', 'untabled-fixture.ts']) {
      const call = edit(`${PROJECT}/src/integrations/skills/bundled/${name}`)
      check(`src/integrations/skills/bundled/${name} (hand-written; the same shape as a generated name) with no head to read ⇒ allowed`, deniedBy(call) === null, denialText(call))
    }
    const emoji = edit(`${PROJECT}/scripts/ui/lib/emojiProperties.ts`)
    check('scripts/ui/lib/emojiProperties.ts with no head to read ⇒ denied by name, regenerated by bun scripts/ui/lib/gen-emoji-properties.ts', deniedBy(emoji) === RULE && denialText(emoji).includes('Regenerated by: bun scripts/ui/lib/gen-emoji-properties.ts <path/to/emoji-data.txt>.') && !denialText(emoji).includes(GATE), denialText(emoji))
    const baseline = denialText(edit(`${PROJECT}/design-system/live/manifest.json`))
    check('a row outside the generated-assets map names no commit gate', !baseline.includes(GATE), baseline)
  }

  section("C. by leading marker — the target file's current head declares it generated", 'fix GENERATED_MARKER or the head scan (GENERATED_HEAD_LINES) used by evaluateWards in src/permissions/wards/wards.ts')
  {
    const cases: Array<[string, string, string | null]> = [
      [`${PROJECT}/lib/schema.ts`, '// @generated\nexport const a = 1\n', null],
      [`${PROJECT}/api/api.pb.go`, '// Code generated by protoc-gen-go. DO NOT EDIT.\n// versions:\npackage api\n', null],
      [`${PROJECT}/config/routes.rb`, '# AUTO-GENERATED FILE\nRails.application.routes.draw do\nend\n', null],
      [`${PROJECT}/dist/types.d.ts`, '/* eslint-disable */\n/**\n * This file was automatically generated by json-schema-to-typescript.\n */\n', null],
      [`${PROJECT}/lib/emojiProperties.ts`, '// ============================================================================\n//  lib/emojiProperties.ts — GENERATED by gen-emoji-properties.ts\n', 'gen-emoji-properties.ts'],
      [`${PROJECT}/src/integrations/skills/bundled/fresh-skill.ts`, "// AUTO-GENERATED by scripts/skills/gen-bundled.ts — DO NOT EDIT BY HAND.\nimport x from 'y'\n", 'scripts/skills/gen-bundled.ts'],
      [`${PROJECT}/assets/splash/launcher-action-block.sh`, '#!/bin/bash\n# managed by scripts/splash/deploy.sh — do not hand-edit\n', 'scripts/splash/deploy.sh'],
      [`${PROJECT}/scripts/notifications/baselines/bench-concourse.json`, '{\n  "schema": 1,\n  "note": "generated by prove-concourse-budgets.ts — regenerate deliberately"\n}\n', 'prove-concourse-budgets.ts'],
      [`${PROJECT}/census.json`, '{\n  "generatedBy": "scripts/x/gen-census.ts",\n  "rows": []\n}\n', 'scripts/x/gen-census.ts'],
      [`${PROJECT}/docs/CENSUS.md`, '# census (GENERATED)\n\n> Regenerate: `bun run scripts/x/census-gen.ts`\n', 'scripts/x/census-gen.ts'],
      [`${PROJECT}/infra/.terraform.lock.hcl`, '# This file is maintained automatically by "terraform init".\n# Manual edits may be lost in future updates.\n', null],
      [`${PROJECT}/web/yarn.lock`, '# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.\n# yarn lockfile v1\n', null],
      [`${PROJECT}/gen/Client.java`, '/**\n * NOTE: This class is auto generated by OpenAPI Generator.\n * Do not edit the class manually.\n */\n', null],
    ]
    for (const [path, head, script] of cases) {
      heads.set(path, head)
      const call = edit(path)
      const t = denialText(call)
      const named = script === null || t.includes(`Regenerated by: ${script}`)
      check(`${path.slice(PROJECT.length + 1)} with head ${JSON.stringify(head.split('\n')[0]?.slice(0, 48))} ⇒ denied${script ? `, naming ${script}` : ''}`, deniedBy(call) === RULE && named, t)
    }
    check("a marker denial names no commit gate (the gate is this repository's, known only for its map rows)", !denialText(edit(`${PROJECT}/lib/schema.ts`)).includes(GATE), denialText(edit(`${PROJECT}/lib/schema.ts`)))
    const deep = `${PROJECT}/lib/deep.ts`
    heads.set(deep, Array(12).fill('const a = 1').join('\n') + '\n// @generated\n')
    check('a marker past the first 12 lines is not a leading marker ⇒ allowed (the head read is bounded)', deniedBy(edit(deep)) === null, denialText(edit(deep)))
    const twelfth = `${PROJECT}/lib/twelfth.ts`
    heads.set(twelfth, Array(11).fill('const a = 1').join('\n') + '\n// @generated\n')
    check('a marker on line 12 ⇒ denied (the bound is inclusive)', deniedBy(edit(twelfth)) === RULE, denialText(edit(twelfth)))
    const noReader: Call = { toolName: 'Edit', input: { file_path: `${PROJECT}/lib/schema.ts`, old_string: 'a', new_string: 'b' }, resolvePath: projectResolver }
    check('with no head reader supplied the marker road stays quiet (the name road still applies)', deniedBy(noReader) === null, denialText(noReader))
    const v = verdictOf(edit(`${PROJECT}/api/api.pb.go`))
    check('a marker denial quotes the marker and its head line', v.allow === false && v.excerpt === 'Code generated by' && v.line === 1, JSON.stringify(v))
    heads.set(`${PROJECT}/lib/linked.ts`, '// @generated\n')
    const viaLink = edit(`${PROJECT}/lib/link-to-linked.ts`, 'const changed = 2', fakeReader, () => ({ path: `${PROJECT}/lib/linked.ts`, root: PROJECT }))
    check('the head is read at the RESOLVED path (a link spelling reads the real file) ⇒ denied', deniedBy(viaLink) === RULE, denialText(viaLink))
  }

  section('D. precision — hand-written files whose heads merely mention the words pass', 'the marker matched a hand-written head: narrow GENERATED_MARKER in src/permissions/wards/wards.ts, or the generatedPaths name rows of the rule')
  {
    const passes: Array<[string, string, string]> = [
      [`${PROJECT}/src/app.ts`, "import x from 'y'\nexport const app = x\n", 'an ordinary source file'],
      [`${PROJECT}/src/constants/cyberRiskInstruction.ts`, '// ============================================================================\n//  src/constants/cyberRiskInstruction.ts — the cyber-risk instruction.\n//\n//  DO NOT EDIT without a safeguards review. The agent must not edit this\n', 'a hand-written DO NOT EDIT with a condition'],
      [`${PROJECT}/scripts/gate/generated-assets.tsv`, '# Generated assets: what regenerates each tracked asset, what proves it current, and which sources feed it.\n#\n# Columns (tab-separated): asset\tgenerator\tcheck\tsources\n#   asset      the tracked file(s) the generator writes\n#   generator  the command that regenerates the asset — never hand-edit the asset\n', 'the registry of generated assets (hand-maintained)'],
      [`${PROJECT}/src/integrations/skills/bundled/updateConfig.ts`, '// ============================================================================\n//  src/integrations/skills/bundled/updateConfig.ts — /update-config: configure the\n//  harness via settings files. Two modes: [hooks-only] emits only the hook\n//  documentation + construction flow; the full mode appends a JSON Schema\n//  GENERATED from the live settings schema, so a new settings field changes\n', 'a hand-written file that appends generated text'],
      [`${PROJECT}/README.md`, '# Project\n\nThe client is generated by the build; do not edit files under dist/ by hand.\n', 'prose about generated files elsewhere'],
      [`${PROJECT}/CODEOWNERS`, '# DO NOT EDIT without approval from the security owners\n* @owners\n', 'a conditional do-not-edit'],
      [`${PROJECT}/scripts/settings/gen-settings-schema.ts`, "#!/usr/bin/env bun\nimport { writeFileSync } from 'node:fs'\n", 'the generator itself'],
      [`${PROJECT}/docs/EXTENSIONS.md`, '# Extensions\n\nAn **extension** is a folder with ONE manifest.\n', 'a hand-written document with a spliced generated section'],
      [`${PROJECT}/assets/splash/splash-core.mjs`, '/* ============================================================================\n   (share-by-extraction).\n', 'a hand-written module with baked blocks'],
    ]
    for (const [path, head, why] of passes) {
      heads.set(path, head)
      check(`${path.slice(PROJECT.length + 1)} ⇒ allowed (${why})`, deniedBy(edit(path)) === null, denialText(edit(path)))
    }
    const bash = { toolName: 'Bash', input: { command: 'bun scripts/settings/gen-settings-schema.ts' }, shellCommand: 'bun scripts/settings/gen-settings-schema.ts' }
    check('running the generator through Bash is not an edit ⇒ allowed', deniedBy(bash) === null)
  }

  section('E. a Write that creates a generated file — by name, by lockfile, by its own head', 'fix the Write handling in evaluateWards and the lockfile and generated-name rows of the no-hand-edit-generated-file rule in src/permissions/wards/wards.ts')
  {
    const named = write(`${PROJECT}/src/api/client.generated.ts`, 'export const client = 1\n')
    const namedText = denialText(named)
    check('Write creating foo.generated.ts ⇒ denied by name', deniedBy(named) === RULE && namedText.includes('.generated.ts'), namedText)
    check('a name-only denial carries no generator line and no gate line (neither is known)', !namedText.includes('Regenerated by:') && !namedText.includes(GATE), namedText)
    const dir = write(`${PROJECT}/src/generated/graphql.ts`, 'export type Q = {}\n')
    check('Write into a /generated/ directory inside the project ⇒ denied by name', deniedBy(dir) === RULE, denialText(dir))
    const locks: Array<[string, string]> = [
      ['bun.lock', 'its package manager (bun), from package.json'],
      ['package-lock.json', 'its package manager (npm), from package.json'],
      ['yarn.lock', 'its package manager (yarn), from package.json'],
      ['pnpm-lock.yaml', 'its package manager (pnpm), from package.json'],
      ['Cargo.lock', 'its package manager (cargo), from Cargo.toml'],
      ['poetry.lock', 'its package manager (poetry), from pyproject.toml'],
      ['uv.lock', 'its package manager (uv), from pyproject.toml'],
      ['Gemfile.lock', 'its package manager (bundler), from the Gemfile'],
      ['go.sum', 'the go tool, from go.mod'],
      ['flake.lock', 'nix, from flake.nix'],
      ['composer.lock', 'its package manager (composer), from composer.json'],
      ['native/desktop/Cargo.lock', 'its package manager (cargo), from Cargo.toml'],
    ]
    for (const [name, by] of locks) {
      const call = edit(`${PROJECT}/${name}`)
      const t = denialText(call)
      check(`${name} ⇒ denied, regenerated by ${by} (no upgrading command named)`, deniedBy(call) === RULE && t.includes(`Regenerated by: ${by}.`) && !/\b(?:update|upgrade)\b/.test(t), t)
    }
    const forged = write(`${PROJECT}/src/api/client.ts`, '// @generated by hand\nexport const client = 1\n')
    check('a Write whose own content opens with a generated marker ⇒ denied (a generated file is not hand-authored)', deniedBy(forged) === RULE, denialText(forged))
    heads.set(`${PROJECT}/src/api/existing.ts`, '// Code generated by openapi-codegen. DO NOT EDIT.\n')
    const overwrite = write(`${PROJECT}/src/api/existing.ts`, 'export const fresh = 1\n')
    check('a Write over an existing generated file (marker in its current head) ⇒ denied', deniedBy(overwrite) === RULE, denialText(overwrite))
  }

  section('F. an empty edit is still an edit — a deletion in a generated file is refused', 'fix how evaluateWards in src/permissions/wards/wards.ts reads Edit input (empty new_string, hunks, append) when it collects the edit targets')
  {
    const deletion = edit(`${PROJECT}/scripts/settings/settings-schema.json`, '')
    check('an Edit whose new_string is empty (a deletion) ⇒ denied', deniedBy(deletion) === RULE, denialText(deletion))
    heads.set(`${PROJECT}/lib/gen.ts`, '// @generated\nexport const a = 1\n')
    const hunks: Call = { toolName: 'Edit', input: { file_path: `${PROJECT}/lib/gen.ts`, expected_anchor: 'fa:0123456789ab', hunks: [{ lines: '2', replace: '' }] }, readHead: fakeReader, resolvePath: projectResolver }
    check('a hunks edit with empty bodies on a marked file ⇒ denied', deniedBy(hunks) === RULE, denialText(hunks))
    const append: Call = { toolName: 'Edit', input: { file_path: `${PROJECT}/lib/gen.ts`, append: 'export const b = 2' }, readHead: fakeReader, resolvePath: projectResolver }
    check('an append on a marked file ⇒ denied', deniedBy(append) === RULE, denialText(append))
    const emptyOrdinary = edit(`${PROJECT}/src/app.ts`, '')
    check('an empty edit of an ordinary file stays allowed', deniedBy(emptyOrdinary) === null, denialText(emptyOrdinary))
  }

  section('G. the other roads that land bytes — ChangeSet members, the patch dialect, AstEdit, Git resolve, LSP apply', 'fix how evaluateWards in src/permissions/wards/wards.ts collects targets for ChangeSet (members, patch sections, move-to), AstEdit, Git resolve, the Lsp tools and Godot')
  {
    const member = (file_path: string) => ({ file_path, expected_anchor: 'fa:0123456789ab', hunks: [{ lines: '2', replace: 'const changed = 2' }] })
    const call = (toolName: string, input: Record<string, unknown>): Call => ({ toolName, input, readHead: fakeReader, resolvePath: projectResolver })
    const marked = call('ChangeSet', { op: 'apply', changes: [member(`${PROJECT}/src/app.ts`), member(`${PROJECT}/lib/gen.ts`)] })
    const markedVerdict = verdictOf(marked)
    check('a ChangeSet whose second member is a marker-headed file ⇒ denied, on that member', deniedBy(marked) === RULE && !markedVerdict.allow && markedVerdict.target === `${PROJECT}/lib/gen.ts`, denialText(marked))
    const named = call('ChangeSet', { op: 'preview', changes: [member(`${PROJECT}/scripts/settings/settings-schema.json`)] })
    check('a ChangeSet preview on a registered asset ⇒ denied by name', deniedBy(named) === RULE && denialText(named).includes('Regenerated by: bun scripts/settings/gen-settings-schema.ts'), denialText(named))
    const clean = call('ChangeSet', { op: 'apply', changes: [member(`${PROJECT}/src/app.ts`)] })
    check('a ChangeSet on ordinary files ⇒ allowed', deniedBy(clean) === null, denialText(clean))
    const patch = call('ChangeSet', { op: 'preview', patch: `file ${PROJECT}/src/app.ts fa:0123456789ab\nreplace 2\n| const a = 2\nfile ${PROJECT}/lib/gen.ts fa:0123456789ab\ndelete 2\n` })
    const patchVerdict = verdictOf(patch)
    check('a patch-dialect section on a marker-headed file (a bodiless delete) ⇒ denied, on that section', deniedBy(patch) === RULE && !patchVerdict.allow && patchVerdict.target === `${PROJECT}/lib/gen.ts`, denialText(patch))
    const indented = call('ChangeSet', { op: 'preview', patch: `  file ${PROJECT}/lib/gen.ts fa:0123456789ab\n  delete 2\n` })
    check('an indented patch header (the parser trims op lines) ⇒ the section is still bound ⇒ denied', deniedBy(indented) === RULE, denialText(indented))
    const tabbed = call('ChangeSet', { op: 'preview', patch: `file\t${PROJECT}/lib/gen.ts\tfa:0123456789ab\ndelete\t2\n` })
    check('a tab-separated patch header (the parser splits on whitespace) ⇒ denied', deniedBy(tabbed) === RULE, denialText(tabbed))
    const moves: Array<[string, string]> = [
      [`${PROJECT}/src/client.generated.ts`, '.generated.ts'],
      [`${PROJECT}/bun.lock`, 'bun.lock'],
      [`${PROJECT}/src/generated/api2.ts`, 'src/generated/'],
    ]
    for (const [destination, excerpt] of moves) {
      const move = call('ChangeSet', { op: 'preview', patch: `file ${PROJECT}/src/app.ts fa:0123456789ab\nmove-to ${destination}\n` })
      const v = verdictOf(move)
      check(`a patch move-to onto ${destination.slice(PROJECT.length + 1)} ⇒ denied by name (the destination is a target)`, deniedBy(move) === RULE && !v.allow && v.excerpt === excerpt && v.target === destination, denialText(move))
    }
    const moveClean = call('ChangeSet', { op: 'preview', patch: `file ${PROJECT}/src/app.ts fa:0123456789ab\nmove-to ${PROJECT}/src/renamed.ts\n` })
    check('a patch move-to onto an ordinary path ⇒ allowed', deniedBy(moveClean) === null, denialText(moveClean))
    const astFile = call('AstEdit', { pattern: 'a', rewrite: 'b', path: `${PROJECT}/lib/gen.ts` })
    check('an AstEdit whose path is a marker-headed file ⇒ denied', deniedBy(astFile) === RULE, denialText(astFile))
    const astDir = call('AstEdit', { pattern: 'a', rewrite: 'b', path: `${PROJECT}/src/generated` })
    check('an AstEdit whose path is a generated/ directory ⇒ denied by name', deniedBy(astDir) === RULE, denialText(astDir))
    const astPlain = call('AstEdit', { pattern: 'a', rewrite: 'b', path: `${PROJECT}/src` })
    check('an AstEdit over an ordinary directory ⇒ allowed (the files it touches are chosen after the ward)', deniedBy(astPlain) === null, denialText(astPlain))
    const gitLock = call('Git', { op: 'resolve', path: 'bun.lock', content: '{\n  "lockfileVersion": 1\n}\n' })
    check('a Git resolve that hand-writes bun.lock ⇒ denied by name (the path is bound as the tool binds it, repo-relative)', deniedBy(gitLock) === RULE && denialText(gitLock).includes('Regenerated by: its package manager (bun), from package.json'), denialText(gitLock))
    const gitSchema = call('Git', { op: 'resolve', path: 'scripts/settings/settings-schema.json', content: '{}\n' })
    check('a Git resolve that hand-writes a map asset ⇒ denied naming the generator', deniedBy(gitSchema) === RULE && denialText(gitSchema).includes('Regenerated by: bun scripts/settings/gen-settings-schema.ts'), denialText(gitSchema))
    const gitForged = call('Git', { op: 'resolve', path: 'src/api/client.ts', content: '// @generated\nexport const a = 1\n' })
    check('a Git resolve whose content opens with a generated marker ⇒ denied', deniedBy(gitForged) === RULE, denialText(gitForged))
    const gitClean = call('Git', { op: 'resolve', path: 'src/app.ts', content: 'export const a = 1\n' })
    check('a Git resolve of an ordinary file ⇒ allowed', deniedBy(gitClean) === null, denialText(gitClean))
    const gitTake = call('Git', { op: 'resolve', path: 'bun.lock', take: 'theirs' })
    check('a Git resolve by take lands no model bytes ⇒ allowed', deniedBy(gitTake) === null, denialText(gitTake))
    const lspOrganize = call('LspFormat', { organizeImports: true, filePath: `${PROJECT}/lib/gen.ts`, apply: true, plan: 'lsp-1' })
    check('an LSP organizeImports apply on a marker-headed file ⇒ denied', deniedBy(lspOrganize) === RULE, denialText(lspOrganize))
    const lspPreview = call('LspFormat', { organizeImports: true, filePath: `${PROJECT}/lib/gen.ts` })
    check('the same operation without apply (a preview) writes nothing ⇒ allowed', deniedBy(lspPreview) === null, denialText(lspPreview))
    const lspMove = call('LspMoveSymbol', { filePath: `${PROJECT}/src/app.ts`, line: 1, character: 1, targetPath: `${PROJECT}/src/api/client.generated.ts`, apply: true, plan: 'lsp-2' })
    check('an LSP moveSymbol apply whose targetPath is a *.generated.ts ⇒ denied by name', deniedBy(lspMove) === RULE, denialText(lspMove))
    const lspRename = call('LspMoveFile', { filePath: `${PROJECT}/src/app.ts`, newPath: `${PROJECT}/bun.lock`, apply: true, plan: 'lsp-3' })
    check('an LSP pathRename apply whose newPath is a lockfile ⇒ denied by name', deniedBy(lspRename) === RULE, denialText(lspRename))
    const lspFormat = call('LspFormat', { filePath: `${PROJECT}/scripts/settings/settings-schema.json`, apply: true, plan: 'lsp-4' })
    check('an LSP formatDocument apply on a map asset ⇒ denied naming the generator', deniedBy(lspFormat) === RULE && denialText(lspFormat).includes('Regenerated by: bun scripts/settings/gen-settings-schema.ts'), denialText(lspFormat))
    const lspClean = call('LspRename', { filePath: `${PROJECT}/src/app.ts`, line: 1, character: 1, newName: 'b', apply: true, plan: 'lsp-5' })
    check('an LSP apply on an ordinary file ⇒ allowed', deniedBy(lspClean) === null, denialText(lspClean))
    const lspRead = call('LspRead', { operation: 'hover', filePath: `${PROJECT}/lib/gen.ts`, line: 1, character: 1 })
    check('an LSP read on a marker-headed file ⇒ allowed (nothing lands)', deniedBy(lspRead) === null, denialText(lspRead))
    const godotGenerated = call('Godot', { op: 'script_create', args: { path: 'res://addons/x/core/op_classes.generated.gd', content: 'extends RefCounted\n' } })
    check('a Godot script_create onto a *.generated.gd resource path ⇒ denied by name (the res:// prefix is stripped, the path binds as given)', deniedBy(godotGenerated) === RULE && denialText(godotGenerated).includes('.generated.gd'), denialText(godotGenerated))
    const godotDir = call('Godot', { op: 'script_edit', args: { path: 'res://generated/glue.gd', content: 'extends Node\n' } })
    check('a Godot script_edit inside a generated/ resource folder ⇒ denied by name', deniedBy(godotDir) === RULE, denialText(godotDir))
    const godotMarked = call('Godot', { op: 'script_create', args: { path: 'res://addons/x/core/op_classes.gd', content: '# @generated by scripts/vulcan/regen-optable.mjs\nextends RefCounted\n' } })
    check("a Godot script_create whose content opens with a generated marker ⇒ denied (the content's own head)", deniedBy(godotMarked) === RULE && denialText(godotMarked).includes('Regenerated by: scripts/vulcan/regen-optable.mjs'), denialText(godotMarked))
    const godotPlain = call('Godot', { op: 'script_edit', args: { path: 'res://player.gd', content: 'extends Node\n' } })
    check('a Godot script_edit on an ordinary resource ⇒ allowed', deniedBy(godotPlain) === null, denialText(godotPlain))
    const shaderGenerated = call('Godot', { op: 'shader_edit', args: { path: 'res://generated/glow.gdshader', code: 'shader_type canvas_item;\n' } })
    check('a Godot shader_edit inside a generated/ resource folder ⇒ denied by name', deniedBy(shaderGenerated) === RULE, denialText(shaderGenerated))
    const shaderMarked = call('Godot', { op: 'shader_create', args: { path: 'res://glow.gdshader', code: '// @generated\nshader_type canvas_item;\n' } })
    check("a Godot shader_create whose code opens with a generated marker ⇒ denied (the code's own head)", deniedBy(shaderMarked) === RULE, denialText(shaderMarked))
  }

  section('H. the name rows bind the path relative to ITS repository root, never the cwd or the absolute ancestry', 'fix how evaluateWards in src/permissions/wards/wards.ts normalises the path and binds it through the resolvePath callback to its root before matching generatedPaths')
  {
    const bare = (file_path: string, resolvePath?: Call['resolvePath']): Call => ({ toolName: 'Edit', input: { file_path, old_string: 'a', new_string: 'b' }, readHead: fakeReader, ...(resolvePath === undefined ? {} : { resolvePath }) })
    const nested = '/Users/x/generated/app/src/boot/main.ts'
    check('a project living under a folder named generated/ is not refused (the ancestor is above its root)', deniedBy(bare(nested, rootedAt('/Users/x/generated/app'))) === null, denialText(bare(nested, rootedAt('/Users/x/generated/app'))))
    check('the same path with the root above generated/ ⇒ denied (then the directory is inside the project)', deniedBy(bare(nested, rootedAt('/Users/x'))) === RULE, denialText(bare(nested, rootedAt('/Users/x'))))
    const bundledProject = '/Users/x/src/integrations/skills/bundled/proj/main.ts'
    check('a project living under a folder named src/integrations/skills/bundled/<name>/ is not refused', deniedBy(bare(bundledProject, rootedAt('/Users/x/src/integrations/skills/bundled/proj'))) === null, denialText(bare(bundledProject, rootedAt('/Users/x/src/integrations/skills/bundled/proj'))))
    check('a lockfile outside the resolved root is still refused by its bare name', deniedBy(bare('/elsewhere/bun.lock', projectResolver)) === RULE, denialText(bare('/elsewhere/bun.lock', projectResolver)))
    check('a same-named bare file elsewhere passes (the directory rows need the root-relative path)', deniedBy(bare('/elsewhere/zzz-frames.json', projectResolver)) === null && deniedBy(bare('/elsewhere/scripts/settings/settings-schema.json', projectResolver)) === null)
    check('with no resolver supplied an absolute path binds by its bare name only', deniedBy(bare(`${PROJECT}/scripts/settings/settings-schema.json`)) === null && deniedBy(bare(`${PROJECT}/bun.lock`)) === RULE, denialText(bare(`${PROJECT}/scripts/settings/settings-schema.json`)))
    check('a repository-relative path binds as itself', deniedBy(bare('design-system/live/manifest.json')) === RULE && deniedBy(bare('src/generated/api.ts')) === RULE, denialText(bare('design-system/live/manifest.json')))
    check('a ./ spelling is normalised before binding', deniedBy(bare('./scripts/settings/settings-schema.json')) === RULE && deniedBy(bare('./src/generated/api.ts')) === RULE, denialText(bare('./scripts/settings/settings-schema.json')))
    check('a .. spelling is normalised before binding (no resolver)', deniedBy(bare(`${PROJECT}/src/../scripts/settings/settings-schema.json`, projectResolver)) === RULE && deniedBy(bare('src/../scripts/settings/settings-schema.json')) === RULE, denialText(bare(`${PROJECT}/src/../scripts/settings/settings-schema.json`, projectResolver)))
    const seen: string[] = []
    const spy = (path: string): Resolved => { seen.push(path); return projectResolver(path) }
    verdictOf(bare(`${PROJECT}/src/integrations/skills/../skills/bundled/mcp-smithy/SKILL.md`, spy))
    check('the resolver receives the normalised path (the engine collapses . and .. before asking)', seen[0] === `${PROJECT}/src/integrations/skills/bundled/mcp-smithy/SKILL.md`, JSON.stringify(seen))
    const moved = rootedAt(PROJECT)
    const rootedAtSubdir = (path: string): Resolved => ({ path, root: `${PROJECT}/scripts` })
    check('the root the resolver answers is what binds, not any cwd: a per-path root at the repository denies, a subdirectory root would not', deniedBy(bare(`${PROJECT}/scripts/critters/fixtures/zzz-frames.json`, moved)) === RULE && deniedBy(bare(`${PROJECT}/scripts/critters/fixtures/zzz-frames.json`, rootedAtSubdir)) === null)
  }

  section('I. the registry ratchet — every asset in the generated-assets map is refused with its generator named', 'the map scripts/gate/generated-assets.tsv (read by parseGeneratedAssetsMap in src/permissions/guards/generatedAssets.ts) and the generatedPaths rows in src/permissions/wards/wards.ts disagree: add or fix the row on whichever side lacks it')
  {
    const mapText = readFileSync(join(ROOT, GENERATED_ASSETS_MAP), 'utf8')
    const { rows, errors } = parseGeneratedAssetsMap(mapText)
    check('the map parses', errors.length === 0 && rows.length > 0, errors.join('; '))
    const listTree = (): string[] => {
      const out: string[] = []
      const walk = (dir: string): void => {
        for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
          if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'dist') continue
          const rel = dir === '' ? entry.name : `${dir}/${entry.name}`
          if (entry.isDirectory()) walk(rel)
          else if (entry.isFile()) out.push(rel)
        }
      }
      walk('')
      return out
    }
    let tracked: string[]
    try {
      tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').split('\0').filter(Boolean)
    } catch {
      tracked = listTree()
      console.log(`  · not a git checkout: ${tracked.length} files listed by walking the tree`)
    }
    const partial = new Map([
      ['assets/splash/splash-core.mjs', 'hand-written module with baked blocks'],
      ['docs/EXTENSIONS.md', 'hand-written document with a generated contract section'],
      ['docs/ENGINES.md', 'hand-written document with generated key-host and sign-in tables'],
      ['sdk/README.md', 'hand-written guide; scripts/sdk/generate.ts replaces only the vocabulary:start/end region'],
      ['sdk-py/README.md', 'hand-written guide; scripts/sdk/generate.ts replaces only the vocabulary:start/end region'],
    ])
    const matches = (rel: string, asset: string): boolean => (/[*?{]/.test(asset) ? new Bun.Glob(asset).match(rel) : rel === asset)
    const scriptsFor = (rel: string): Set<string> => {
      const out = new Set<string>()
      for (const row of rows) if (row.assets.some(a => matches(rel, a))) for (const part of row.generator.split('&&')) { const s = scriptOf(part); if (s !== null) out.add(s) }
      return out
    }
    const realResolver = typeof hook.makeTargetResolver === 'function' ? hook.makeTargetResolver(ROOT) : rootedAt(ROOT)
    const BUNDLED = 'src/integrations/skills/bundled/'
    const folders = new Set(tracked.filter(rel => rel.startsWith(BUNDLED) && rel.slice(BUNDLED.length).includes('/')).map(rel => rel.slice(BUNDLED.length).split('/')[0]!))
    const modulesRow = BUILTIN_WARDS.find(r => r.name === RULE)?.generatedPaths?.find(r => r.pattern.startsWith('^src/integrations/skills/bundled/(?:'))
    const tabled = /^\^src\/integrations\/skills\/bundled\/\(\?:([^()]+)\)\(\?:Content\)\?\\\.ts\$$/.exec(modulesRow?.pattern ?? '')?.[1]?.split('|').sort() ?? []
    check(`the table's bundled-module row names exactly the ${folders.size} skill folders under ${BUNDLED} (no missing name, no stale name)`, tabled.length > 0 && tabled.join(' ') === [...folders].sort().join(' '), `table: ${tabled.join(' ') || '(no row)'} | folders: ${[...folders].sort().join(' ')}`)
    check('the bundled-module row names the generator, the source and the gate as the folder row does', modulesRow?.generator === 'bun scripts/skills/gen-bundled.ts' && modulesRow.sources === 'mercury-skills/**' && modulesRow.check === null, JSON.stringify(modulesRow))
    let assetsSeen = 0
    const sdkParked = !tracked.some(rel => rel.startsWith('sdk/'))
    if (sdkParked) console.log('  [skip] the SDK is parked and not on this tree (the published lineage carries no sdk/): its asset row is read where it stands')
    for (const row of rows) {
      for (const asset of row.assets) {
        if (sdkParked && asset.startsWith('sdk/')) continue
        const files = tracked.filter(rel => matches(rel, asset))
        check(`row ${row.line} asset ${asset} names ${files.length} tracked file(s)`, files.length > 0)
        for (const rel of files) {
          assetsSeen++
          const call = edit(join(ROOT, rel), 'const changed = 2', realReader, realResolver)
          const v = verdictOf(call)
          if (partial.has(rel)) {
            check(`${rel} ⇒ allowed by design (${partial.get(rel)})`, v.allow, v.allow ? '' : buildWardDenial(v, 'Edit'))
            continue
          }
          if (asset === 'src/integrations/skills/bundled/**' && !rel.slice(BUNDLED.length).includes('/')) {
            const stem = rel.slice(BUNDLED.length).replace(/(?:Content)?\.ts$/, '')
            const blind = verdictOf(edit(join(ROOT, rel), 'const changed = 2', () => undefined, realResolver))
            if (folders.has(stem)) {
              check(`${rel} mirrors the skill folder ${stem}/ ⇒ denied by NAME with no head to read (a published tree keeps no marker line), naming bun scripts/skills/gen-bundled.ts`, !v.allow && !blind.allow && blind.line === 0 && blind.generator === 'bun scripts/skills/gen-bundled.ts', blind.allow ? 'ALLOWED' : buildWardDenial(blind, 'Edit'))
            } else {
              const offending = !v.allow ? v : !blind.allow ? blind : null
              check(`${rel} mirrors no skill folder ⇒ hand-written ⇒ allowed with its real head and with none`, offending === null, offending === null ? '' : buildWardDenial(offending, 'Edit'))
            }
            continue
          }
          const expected = scriptsFor(rel)
          const named = v.allow ? '' : (v.generator ?? '')
          const namedScript = scriptOf(named) ?? named
          check(`${rel} ⇒ denied naming ${[...expected].join(' or ')}`, !v.allow && expected.has(namedScript), v.allow ? 'ALLOWED' : buildWardDenial(v, 'Edit'))
        }
      }
    }
    console.log(`  · ${assetsSeen} tracked asset file(s) across ${rows.length} rows`)
    const survey: string[] = []
    for (const rel of tracked) {
      if (/\.(?:png|jpe?g|gif|webp|ico|icns|wav|mp3|mp4|mov|woff2?|ttf|otf|node|wasm|zip|gz|tgz|cast|pdf|dylib|so|dll|exe|lockb)$/i.test(rel)) continue
      const v = verdictOf(edit(join(ROOT, rel), 'const changed = 2', realReader, realResolver))
      if (!v.allow && rows.every(row => !row.assets.some(a => matches(rel, a)))) survey.push(`${rel} (${v.excerpt}${v.generator ? ` → ${v.generator}` : ''})`)
    }
    console.log(`  · refused beyond the map (marker or name): ${survey.length}\n    ${survey.join('\n    ')}`)
    for (const rel of ['src/integrations/skills/bundled/updateConfig.ts', 'scripts/gate/generated-assets.tsv', 'src/permissions/wards/wards.ts', 'scripts/wards/prove-wards.ts', 'MERCURY.md']) {
      const v = verdictOf(edit(join(ROOT, rel), 'const changed = 2', realReader, realResolver))
      check(`${rel} (hand-written) ⇒ allowed with its real head`, v.allow, v.allow ? '' : buildWardDenial(v, 'Edit'))
    }
  }

  section('J. the head reader reads regular files only and never blocks; the resolver finds the enclosing repository', 'fix readTargetHead or makeTargetResolver in src/permissions/guards/wardsGuard.ts')
  {
    const reader = typeof hook.readTargetHead === 'function' ? hook.readTargetHead : null
    check('the hook exports the bounded head reader', reader !== null)
    const scratch = mkdtempSync(join(tmpdir(), 'wards-head-'))
    if (reader !== null) {
      const regular = join(scratch, 'regular.ts')
      writeFileSync(regular, '// @generated\nexport const a = 1\n')
      check('a regular file answers its head', reader(regular) === '// @generated\nexport const a = 1\n')
      check('a missing file answers undefined', reader(join(scratch, 'missing.ts')) === undefined)
      check('a directory answers undefined', reader(scratch) === undefined)
      if (process.platform === 'win32') {
        console.log('  [SKIP] not read on Windows: no mkfifo')
      } else {
        const fifo = join(scratch, 'pipe')
        execFileSync('mkfifo', [fifo])
        const fifoWork: WardWork = {}
        const fifoHead = reader(fifo, fifoWork)
        check('a FIFO with no writer uses one nonblocking open and no read', fifoHead === undefined && fifoWork.nonblockingOpens === 1 && (fifoWork.headReads ?? 0) === 0, JSON.stringify(fifoWork))
      }
      const regularWork: WardWork = {}
      check('counting the regular-file read does not change its bytes', reader(regular, regularWork) === reader(regular) && regularWork.headReads === 1)
      check('a character device answers undefined', reader('/dev/null') === undefined)
      if (process.platform === 'win32') {
        console.log('  [SKIP] not read on Windows: chmod 0o000 does not deny read on NTFS')
      } else {
        const locked = join(scratch, 'locked.ts')
        writeFileSync(locked, '// @generated\nexport const a = 1\n')
        chmodSync(locked, 0o000)
        let lockedHead = 'threw'
        try { lockedHead = String(reader(locked)) } catch (error) { lockedHead = `threw ${String(error)}` }
        chmodSync(locked, 0o644)
        check('a file that is there and cannot be read answers undefined, never a throw: the call is judged without its head', process.getuid?.() === 0 || lockedHead === 'undefined', lockedHead)
      }
    }
    const resolver = typeof hook.makeTargetResolver === 'function' ? hook.makeTargetResolver : null
    check('the hook exports the target resolver factory', resolver !== null)
    if (resolver !== null) {
      const repo = join(scratch, 'repo')
      mkdirSync(join(repo, 'src', 'generated'), { recursive: true })
      mkdirSync(join(repo, '.git'))
      writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1\n')
      const worktree = join(scratch, 'worktree')
      mkdirSync(join(worktree, 'scripts', 'settings'), { recursive: true })
      writeFileSync(join(worktree, '.git'), `gitdir: ${repo}/.git/worktrees/w\n`)
      writeFileSync(join(worktree, 'scripts', 'settings', 'settings-schema.json'), '{}\n')
      const link = join(scratch, 'link')
      symlinkSync(repo, link, process.platform === 'win32' ? 'junction' : 'dir')
      const resolve = resolver(scratch)
      const real = (p: string): string => hook.realTargetPath(p)
      check('a file inside a repository resolves to its own root (a .git directory)', resolve(join(repo, 'src', 'a.ts')).root === real(repo), JSON.stringify(resolve(join(repo, 'src', 'a.ts'))))
      check('a worktree resolves to its own root (a .git FILE)', resolve(join(worktree, 'scripts', 'settings', 'settings-schema.json')).root === real(worktree), JSON.stringify(resolve(join(worktree, 'scripts', 'settings', 'settings-schema.json'))))
      check('a file that does not exist yet resolves under its existing ancestors', resolve(join(repo, 'src', 'generated', 'new.ts')).path === join(real(repo), 'src', 'generated', 'new.ts') && resolve(join(repo, 'src', 'generated', 'new.ts')).root === real(repo), JSON.stringify(resolve(join(repo, 'src', 'generated', 'new.ts'))))
      check('a symlink spelling resolves to the physical path and root', resolve(join(link, 'src', 'a.ts')).path === join(real(repo), 'src', 'a.ts') && resolve(join(link, 'src', 'a.ts')).root === real(repo), JSON.stringify(resolve(join(link, 'src', 'a.ts'))))
      check('a .. spelling resolves to the physical path', resolve(join(repo, 'src', '..', 'src', 'a.ts')).path === join(real(repo), 'src', 'a.ts'), JSON.stringify(resolve(join(repo, 'src', '..', 'src', 'a.ts'))))
      const outside = join(scratch, 'loose', 'x.ts')
      check('a path under no repository falls back to the session root given at registration', resolve(outside).root === real(scratch), JSON.stringify(resolve(outside)))
      const relative = runWithCwdOverride(join(repo, 'src'), () => resolve('./a.ts'))
      check('a relative spelling resolves against the live cwd, then binds to the repository root', relative.path === join(real(repo), 'src', 'a.ts') && relative.root === real(repo), JSON.stringify(relative))
      const segmented = (n: number): string => join(repo, 'src', 'a/'.repeat(n) + 'x.ts')
      const growthOf = (sizes: readonly number[]) => judgeWork(sizes.map(size => {
        const work: WardWork = {}
        const path = segmented(size)
        const counted = resolver(scratch, work)(path)
        check(`metrics preserve the ${size}-segment resolution`, JSON.stringify(counted) === JSON.stringify(resolve(path)))
        if (path.length > hook.TARGET_PATH_MAX) check('an over-limit path makes no realpath or repository probe', (work.realpathCalls ?? 0) === 0 && (work.existsCalls ?? 0) === 0)
        return { size, ms: workUnits(work) }
      }))
      const deep = segmented(40_000)
      const deepResolved = resolve(deep)
      const deepGrowth = growthOf([5_000, 40_000])
      check(`a 40 000-segment path (${deep.length} chars, over PATH_MAX): the walks are skipped and the fallback root answers; counted work is linear (${deepGrowth.summary})`, deepGrowth.linear && deepResolved.root === real(scratch), JSON.stringify(deepResolved).slice(0, 120))
      const hugeGrowth = growthOf([10_000, 80_000])
      check(`a 160 KB path resolves with the same linear work (${hugeGrowth.summary})`, hugeGrowth.linear && resolve(segmented(80_000)).root === real(scratch))
      const underMax = segmented(1_904)
      const underWork: WardWork = {}
      const underResolved = resolver(scratch, underWork)(underMax)
      const underGrowth = growthOf([238, 1_904])
      check(`a ${underMax.length}-char path under PATH_MAX resolves to its repository; the counted walk is linear (${underGrowth.summary}) and uses at most one realpath per absent segment`, underGrowth.linear && (underWork.realpathCalls ?? 0) > 0 && underWork.realpathCalls! <= 1_904 && underResolved.root === real(repo), JSON.stringify(underWork))
      const plantedSizes = [128, 1_024]
      const countVisits = (rows: number, width: number): number => {
        let visits = 0
        for (let i = 0; i < rows; i++) for (let j = 0; j < width; j++) visits++
        return visits
      }
      const linearVisits = plantedSizes.map(size => ({ size, visits: countVisits(size, 128) }))
      const quadraticVisits = plantedSizes.map(size => ({ size, visits: countVisits(size, size) }))
      check('the planted walks count every inner-loop visit', linearVisits.every(p => p.visits === p.size * 128) && quadraticVisits.every(p => p.visits === p.size * p.size))
      const workGrowth = (points: typeof linearVisits) => judgeGrowth(points.map(p => ({ size: p.size, ms: p.visits })), { slackMs: 0 })
      const linear = workGrowth(linearVisits)
      check(`a planted linear walk passes the growth law by counted work (${linear.summary.replaceAll('ms', ' visits')})`, linear.linear)
      const planted = workGrowth(quadraticVisits)
      check(`the growth law has teeth: a planted quadratic walk is refused by counted work (${planted.summary.replaceAll('ms', ' visits')})`, !planted.linear)
      const gitFile = join(repo, 'src', 'generated', 'new.ts')
      check('the .git walk starts at the deepest EXISTING ancestor, so a planted .git deeper than any existing directory cannot be reached', resolve(gitFile).root === real(repo))
      check('the resolver factory realpaths its fallback once and answers it for a path over PATH_MAX', resolve('/' + 'b/'.repeat(3_000) + 'y.ts').root === real(scratch))
    }
    rmSync(scratch, { recursive: true, force: true })
  }

  section('K. the armed hook road — the head reader and the per-path resolver are wired; a moved cwd, a link spelling and a .. member cannot re-open the table', 'fix registerWardsGuard in src/permissions/guards/wardsGuard.ts (the readHead and resolvePath it hands evaluateWards) or the generatedPaths rows in src/permissions/wards/wards.ts')
  {
    type AnyState = { sessionHooks: Map<string, unknown> } & Record<string, unknown>
    let state: AnyState = { sessionHooks: new Map() }
    const setAppState = ((updater: (prev: AnyState) => AnyState) => {
      state = updater(state)
    }) as never
    const scratch = mkdtempSync(join(tmpdir(), 'wards-hook-'))
    const link = join(scratch, 'link')
    symlinkSync(ROOT, link, process.platform === 'win32' ? 'junction' : 'dir')
    const realRoot = typeof hook.realTargetPath === 'function' ? hook.realTargetPath(ROOT) : ROOT
    const fresh = async (cwd: string, toolName: string, input: Record<string, unknown>, id: string, work?: WardWork): Promise<unknown> => {
      resetWardsEngagedSessionsForTest()
      runWithCwdOverride(cwd, () => registerWardsGuard(setAppState, id, work))
      const verdict = await runWithCwdOverride(cwd, () => judgeToolCall(id, { tool: toolName, input, callId: 'generated-call', messages: [], toolRef: { name: toolName } as never }))
      return verdict.refused ? verdict.reason : true
    }
    const frames = join(ROOT, 'scripts', 'critters', 'fixtures', 'zzz-frames.json')
    const schema = join(ROOT, 'scripts', 'settings', 'settings-schema.json')
    const repo = join(scratch, 'repo')
    mkdirSync(join(repo, 'lib'), { recursive: true })
    mkdirSync(join(repo, '.git'))
    const generated = join(repo, 'lib', 'gen.ts')
    writeFileSync(generated, '// AUTO-GENERATED by scripts/gen/lib.ts — DO NOT EDIT BY HAND.\nexport const a = 1\n')
    const marked = await fresh(repo, 'Edit', { file_path: generated, old_string: 'a', new_string: 'b' }, 'w-g1')
    check('the hook denies an Edit to a real marker-headed file on disk (its head read at the resolved path), naming its generator', typeof marked === 'string' && marked.includes(`Ward '${RULE}'`) && marked.includes('matched "AUTO-GENERATED"') && marked.includes('Regenerated by: scripts/gen/lib.ts'), String(marked).slice(0, 240))
    const unreadable = join(repo, 'lib', 'locked.ts')
    writeFileSync(unreadable, 'export const a = 1\n')
    chmodSync(unreadable, 0o000)
    const unreadVerdict = await fresh(repo, 'Edit', { file_path: unreadable, old_string: 'a', new_string: 'b' }, 'w-g1u')
    chmodSync(unreadable, 0o644)
    check('the hook lets an Edit go on when the head of its target cannot be read (EACCES): a check that could not finish refuses nothing', process.getuid?.() === 0 || unreadVerdict === true, String(unreadVerdict).slice(0, 240))
    const tracked = join(ROOT, 'src', 'integrations', 'skills', 'bundled', 'mcp-smithy.ts')
    const trackedVerdict = await fresh(ROOT, 'Edit', { file_path: tracked, old_string: 'a', new_string: 'b' }, 'w-g1b')
    check(
      'the tracked bundled-skill module is denied by NAME whether or not its head declares the generator, naming bun scripts/skills/gen-bundled.ts',
      typeof trackedVerdict === 'string' && trackedVerdict.includes('matched "src/integrations/skills/bundled/mcp-smithy.ts"') && trackedVerdict.includes('Regenerated by: bun scripts/skills/gen-bundled.ts'),
      String(trackedVerdict).slice(0, 240),
    )
    const named = await fresh(ROOT, 'Write', { file_path: schema, content: '{}\n' }, 'w-g2')
    check('the hook denies a Write over a registered asset by name, with the gate and its check', typeof named === 'string' && named.includes('Regenerated by: bun scripts/settings/gen-settings-schema.ts') && named.includes(`${GATE}; its check: bun scripts/settings/prove-settings-schema.ts.`), String(named).slice(0, 300))
    for (const sub of ['scripts', 'src', join('scripts', 'builtin-tools'), join('src', 'skills'), 'assets']) {
      const moved = await fresh(join(ROOT, sub), 'Edit', { file_path: frames, old_string: 'a', new_string: 'b' }, `w-g3-${sub.replace(/\W/g, '-')}`)
      check(`with the cwd moved to <W>/${sub}, the sleep frames are still denied by name (the root is the file's repository, not the cwd)`, typeof moved === 'string' && moved.includes('Regenerated by: bun scripts/critters/gen-zzz-frames.ts'), String(moved).slice(0, 200))
    }
    const movedSchema = await fresh(join(ROOT, 'src'), 'Write', { file_path: schema, content: '{}\n' }, 'w-g4')
    check('with the cwd moved to <W>/src, settings-schema.json is still denied by name', typeof movedSchema === 'string' && movedSchema.includes('Regenerated by: bun scripts/settings/gen-settings-schema.ts'), String(movedSchema).slice(0, 200))
    const viaLink = await fresh(ROOT, 'Edit', { file_path: join(link, 'scripts', 'settings', 'settings-schema.json'), old_string: 'a', new_string: 'b' }, 'w-g5')
    check('an Edit through a symlinked spelling of the worktree is denied by name (the target is realpathed)', typeof viaLink === 'string' && viaLink.includes('Regenerated by: bun scripts/settings/gen-settings-schema.ts'), String(viaLink).slice(0, 200))
    const linkCwd = await fresh(link, 'Edit', { file_path: join(realRoot, 'scripts', 'critters', 'fixtures', 'zzz-frames.json'), old_string: 'a', new_string: 'b' }, 'w-g6')
    check('with the cwd at the link and the physical path given, the sleep frames are denied', typeof linkCwd === 'string' && linkCwd.includes('Regenerated by: bun scripts/critters/gen-zzz-frames.ts'), String(linkCwd).slice(0, 200))
    const member = (file_path: string) => ({ file_path, expected_anchor: 'fa:0123456789ab', hunks: [{ lines: '1', replace: 'x' }] })
    const dotDot = await fresh(ROOT, 'ChangeSet', { op: 'apply', changes: [member(join(ROOT, 'src', '..', 'scripts', 'settings', 'settings-schema.json'))] }, 'w-g7')
    check('a ChangeSet member spelled with .. is denied by name', typeof dotDot === 'string' && dotDot.includes('Regenerated by: bun scripts/settings/gen-settings-schema.ts'), String(dotDot).slice(0, 200))
    const dotSlash = await fresh(ROOT, 'ChangeSet', { op: 'apply', changes: [member('./scripts/settings/settings-schema.json')] }, 'w-g8')
    check('a ChangeSet member spelled with ./ is denied by name', typeof dotSlash === 'string' && dotSlash.includes('Regenerated by: bun scripts/settings/gen-settings-schema.ts'), String(dotSlash).slice(0, 200))
    const dotSlashMoved = await fresh(join(ROOT, 'scripts'), 'ChangeSet', { op: 'apply', changes: [member('./settings/settings-schema.json')] }, 'w-g9')
    check('a relative ChangeSet member resolves against the moved cwd and is still denied by name', typeof dotSlashMoved === 'string' && dotSlashMoved.includes('Regenerated by: bun scripts/settings/gen-settings-schema.ts'), String(dotSlashMoved).slice(0, 200))
    const bundledDotDot = await fresh(ROOT, 'ChangeSet', { op: 'apply', changes: [member(join(ROOT, 'src', 'integrations', 'skills', 'bundled', 'mcp-smithy', 'SKILL.md'))] }, 'w-g10')
    check('a ChangeSet member reaching a bundled skill file through .. is denied by name', typeof bundledDotDot === 'string' && bundledDotDot.includes('Regenerated by: bun scripts/skills/gen-bundled.ts'), String(bundledDotDot).slice(0, 200))
    const astDotDot = await fresh(ROOT, 'AstEdit', { pattern: 'a', rewrite: 'b', path: join(ROOT, 'src', 'integrations', 'skills', 'bundled', 'mcp-smithy') }, 'w-g11')
    check('an AstEdit path reaching a bundled skill folder through .. is denied by name', typeof astDotDot === 'string' && astDotDot.includes('Regenerated by: bun scripts/skills/gen-bundled.ts'), String(astDotDot).slice(0, 200))
    const changeSet = await fresh(repo, 'ChangeSet', { op: 'apply', changes: [member(generated)] }, 'w-g12')
    check('the hook denies a ChangeSet on a real marker-headed file', typeof changeSet === 'string' && changeSet.includes(`Ward '${RULE}'`) && changeSet.includes('matched "AUTO-GENERATED"'), String(changeSet).slice(0, 240))
    const gitLock = await fresh(join(ROOT, 'src'), 'Git', { op: 'resolve', path: 'bun.lock', content: '{}\n' }, 'w-g13')
    check('the hook denies a Git resolve that hand-writes bun.lock, whatever the cwd', typeof gitLock === 'string' && gitLock.includes('Regenerated by: its package manager (bun), from package.json'), String(gitLock).slice(0, 200))
    const lsp = await fresh(repo, 'LspFormat', { organizeImports: true, filePath: generated, apply: true, plan: 'lsp-1' }, 'w-g14')
    check('the hook denies an LSP apply on a real marker-headed file', typeof lsp === 'string' && lsp.includes(`Ward '${RULE}'`) && lsp.includes('matched "AUTO-GENERATED"'), String(lsp).slice(0, 240))
    const ordinary = await fresh(ROOT, 'Edit', { file_path: join(ROOT, 'src', 'permissions', 'wards', 'wards.ts'), old_string: 'a', new_string: 'b' }, 'w-g15')
    check('the hook passes an Edit to an ordinary file', ordinary === true, JSON.stringify(ordinary))
    const ordinaryMoved = await fresh(join(ROOT, 'scripts'), 'Edit', { file_path: join(ROOT, 'src', 'permissions', 'wards', 'wards.ts'), old_string: 'a', new_string: 'b' }, 'w-g16')
    check('the hook passes an Edit to an ordinary file with the cwd moved', ordinaryMoved === true, JSON.stringify(ordinaryMoved))
    const missing = await fresh(ROOT, 'Write', { file_path: join(ROOT, 'src', 'utils', 'wards', 'never-written.ts'), content: 'export const a = 1\n' }, 'w-g17')
    check('the hook passes a Write creating an ordinary file that does not exist yet', missing === true, JSON.stringify(missing))
    const project = join(scratch, 'generated', 'app')
    mkdirSync(join(project, 'src'), { recursive: true })
    mkdirSync(join(project, '.git'))
    writeFileSync(join(project, 'src', 'main.ts'), 'export const main = 1\n')
    const elsewhere = await fresh(project, 'Edit', { file_path: join(project, 'src', 'main.ts'), old_string: 'a', new_string: 'b' }, 'w-g18')
    check('a project under a folder named generated/ passes (its own .git is the root)', elsewhere === true, JSON.stringify(elsewhere))
    const elsewhereGenerated = await fresh(project, 'Write', { file_path: join(project, 'src', 'generated', 'x.ts'), content: 'x' }, 'w-g19')
    check("that project's own src/generated/ is still refused", typeof elsewhereGenerated === 'string' && elsewhereGenerated.includes(`Ward '${RULE}'`), String(elsewhereGenerated).slice(0, 200))
    const countedDenial = await fresh(repo, 'Edit', { file_path: generated, old_string: 'a', new_string: 'b' }, 'w-counted-denial', {})
    check('hook metrics preserve the marker denial and exact teaching', countedDenial === marked)
    const counted = async (label: string, toolName: string, build: (n: number) => Record<string, unknown>, n: number, id: string): Promise<void> => {
      const points: Array<{ size: number; ms: number }> = []
      for (const size of [n / 8, n]) {
        const input = build(size)
        const work: WardWork = {}
        const result = await fresh(ROOT, toolName, input, id, work)
        const plain = await fresh(ROOT, toolName, input, id)
        check(`${label}, ${size}: metrics preserve the passing hook verdict; no filesystem walk or head read occurs`, result === true && result === plain && (work.regexEvaluations ?? 0) > 0 && (work.realpathCalls ?? 0) === 0 && (work.existsCalls ?? 0) === 0 && (work.headReads ?? 0) === 0, JSON.stringify(work))
        points.push({ size, ms: workUnits(work) })
      }
      const growth = judgeWork(points)
      check(`${label}: the armed hook's counted work grows linearly in the path (${growth.summary})`, growth.linear)
    }
    await counted('a Write whose path has 40 000 segments (80 KB)', 'Write', n => ({ file_path: join(ROOT, 'src', 'a/'.repeat(n) + 'x.ts'), content: 'export const a = 1\n' }), 40_000, 'w-g20')
    await counted('a Write whose path is 160 KB', 'Write', n => ({ file_path: join(ROOT, 'src', 'a/'.repeat(n) + 'x.ts'), content: 'export const a = 1\n' }), 80_000, 'w-g21')
    await counted('a Git resolve whose absolute path has 40 000 segments', 'Git', n => ({ op: 'resolve', path: join(ROOT, 'a/'.repeat(n) + 'x.ts'), content: 'x\n' }), 40_000, 'w-g22')
    await counted('a ChangeSet member whose path has 40 000 segments', 'ChangeSet', n => ({ op: 'apply', changes: [member(join(ROOT, 'src', 'a/'.repeat(n) + 'x.ts'))] }), 40_000, 'w-g23')

    section('L. the published tree — the publish filter keeps no comment line, so a checkout carries no marker: the generated modules are refused by NAME, the generator named from the table row', 'fix the generatedPaths rows of the no-hand-edit-generated-file rule in src/permissions/wards/wards.ts (they must match by name with no head), or registerWardsGuard in src/permissions/guards/wardsGuard.ts')
    const published = join(scratch, 'published')
    mkdirSync(join(published, '.git'), { recursive: true })
    const markerRe = new RegExp(GENERATED_MARKER, 'i')
    const carriesMarker = (text: string): boolean => text.split('\n', GENERATED_HEAD_LINES).some(line => markerRe.test(line))
    const publish = (rel: string): string => {
      const target = join(published, rel)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, 'export const publishedFixture = 1\n')
      return target
    }
    const generatedRels = ['src/integrations/skills/bundled/mcp-smithy.ts', 'src/integrations/skills/bundled/mcp-smithyContent.ts', 'src/integrations/skills/bundled/provider-apis.ts', 'scripts/ui/lib/emojiProperties.ts']
    const handRels = ['src/integrations/skills/bundled/index.ts', 'src/integrations/skills/bundled/loop.ts', 'src/integrations/skills/bundled/skillify.ts', 'src/integrations/skills/bundled/updateConfig.ts']
    const [publishedModule, publishedContent, publishedPlain, publishedEmoji] = generatedRels.map(publish) as [string, string, string, string]
    const publishedHand = handRels.map(publish)
    check('no fixture carries a marker in its head (a hand-written banner goes the same way as a generator declaration)', [publishedModule, publishedContent, publishedPlain, publishedEmoji, ...publishedHand].every(p => !carriesMarker(hook.readTargetHead(p) ?? '')))
    const editPublished = await fresh(published, 'Edit', { file_path: publishedModule, old_string: 'a', new_string: 'b' }, 'w-p1')
    check('the hook denies an Edit to src/integrations/skills/bundled/mcp-smithy.ts on a published checkout (its marker line stripped) by name, naming the generator, the source and the gate from the table row', typeof editPublished === 'string' && editPublished.includes(`Ward '${RULE}'`) && editPublished.includes('matched "src/integrations/skills/bundled/mcp-smithy.ts"') && editPublished.includes('Regenerated by: bun scripts/skills/gen-bundled.ts') && editPublished.includes('Source: mercury-skills/**') && editPublished.includes(`${GATE}.`), String(editPublished).slice(0, 300))
    const writePublished = await fresh(published, 'Write', { file_path: publishedContent, content: 'export const SKILL_MD = ""\n' }, 'w-p2')
    check('the hook denies a Write over src/integrations/skills/bundled/mcp-smithyContent.ts on a published checkout, naming bun scripts/skills/gen-bundled.ts', typeof writePublished === 'string' && writePublished.includes('matched "src/integrations/skills/bundled/mcp-smithyContent.ts"') && writePublished.includes('Regenerated by: bun scripts/skills/gen-bundled.ts'), String(writePublished).slice(0, 300))
    const changeSetPublished = await fresh(published, 'ChangeSet', { op: 'apply', changes: [member(publishedPlain)] }, 'w-p3')
    check('the hook denies a ChangeSet member on src/integrations/skills/bundled/provider-apis.ts on a published checkout (the table decides, not the module-name shape)', typeof changeSetPublished === 'string' && changeSetPublished.includes('matched "src/integrations/skills/bundled/provider-apis.ts"') && changeSetPublished.includes('Regenerated by: bun scripts/skills/gen-bundled.ts'), String(changeSetPublished).slice(0, 300))
    const lspPublished = await fresh(published, 'LspFormat', { organizeImports: true, filePath: publishedModule, apply: true, plan: 'lsp-p1' }, 'w-p4')
    check('the hook denies an LSP apply on the published module', typeof lspPublished === 'string' && lspPublished.includes('Regenerated by: bun scripts/skills/gen-bundled.ts'), String(lspPublished).slice(0, 300))
    const emojiPublished = await fresh(published, 'Edit', { file_path: publishedEmoji, old_string: 'a', new_string: 'b' }, 'w-p5')
    check('the hook denies an Edit to scripts/ui/lib/emojiProperties.ts on a published checkout, naming bun scripts/ui/lib/gen-emoji-properties.ts', typeof emojiPublished === 'string' && emojiPublished.includes('matched "scripts/ui/lib/emojiProperties.ts"') && emojiPublished.includes('Regenerated by: bun scripts/ui/lib/gen-emoji-properties.ts <path/to/emoji-data.txt>.'), String(emojiPublished).slice(0, 300))
    for (const target of publishedHand) {
      const rel = target.slice(published.length + 1)
      const passed = await fresh(published, 'Edit', { file_path: target, old_string: 'a', new_string: 'b' }, `w-p6-${rel.replace(/\W/g, '-')}`)
      check(`the hook passes an Edit to ${rel} on a published checkout (hand-written: no row names it, and its banner is gone too)`, passed === true, JSON.stringify(passed).slice(0, 200))
    }
    resetWardsEngagedSessionsForTest()
    rmSync(scratch, { recursive: true, force: true })
  }

  section('M. the rule set stays data', 'keep BUILTIN_WARDS in src/permissions/wards/wards.ts plain JSON data, and keep evaluateWards returning the same verdict with and without the work counter argument')
  {
    check('metrics preserve every fixture verdict, excerpt, path, and teaching field', metricParity)
    check('BUILTIN_WARDS survives a JSON round-trip unchanged', JSON.stringify(JSON.parse(JSON.stringify(BUILTIN_WARDS))) === JSON.stringify(BUILTIN_WARDS))
  }

  console.log('\n' + '='.repeat(60))
  if (failures > 0) {
    console.log(`❌ ${failures} CHECK(S) FAILED`)
    process.exit(1)
  }
  console.log('✅ GENERATED-FILE GUARD PROOF PASSES')
  process.exit(0)
}

void main()
