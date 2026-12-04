#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { flagRegistryFiles, isFlagRegistryFile } from '../lib/flagRegistrySource.ts'

const ROOT = join(import.meta.dir, '..', '..')
const REGISTRY = flagRegistryFiles()[0]!
const REPORT = process.argv.includes('--report')
const J = (...parts: string[]): string => parts.join('')

const WORD = new RegExp(J('(?<![\\w/:.<@-])', 'team', '(?:mate)?s?', '(?![\\w/<>@-])(?!\\.\\w)(?!:\\S)'), 'i')
const DOOR = new RegExp(J('(?<![\\w/:.<@-])/', 'team', 'mates\\b'))
const CAPITAL_LABEL = new RegExp(J('^', 'Team', '(?:mate)?s?$'))
const NOT_THE_CREW: Array<[RegExp, string]> = [
  [new RegExp(J('Claude ', 'Team')), 'the plan of that name'],
  [new RegExp(J('API ', 'team')), "the provider's own people"],
  [new RegExp(J('\\bred[ -]', 'team', '\\b'), 'i'), 'the adversarial verb'],
]

const OLD_TRANSCRIPT_RENDERERS = [
  'src/components/messages/UserCrewmateMessage.tsx',
  'src/screen/messages/AttachmentMessage.tsx',
  'src/screen/messages/nullRenderingAttachments.ts',
  'src/screen/prompts-panel/rows.ts',
  'src/components/messages/ShutdownMessage.tsx',
  'src/utils/collapseCrewmateShutdowns.ts',
]
const LOG_CALLEE = /^(?:logForDebugging|logError|logEvent|logWarn|logInfo|debugLog|console\.(?:log|error|warn|info|debug|trace))$/

type Row = { path: string; fragment: string | null; why: string }
const ALLOW: Row[] = [
  ...[
    ['src/screen/settings/Usage.tsx', 'the team’s prepaid credits'],
    ['src/models/roads/provider-usage/xai.ts', 'a management key unlocks the team balance'],
    ['src/models/roads/provider-usage/xai.ts', 'team usage ('],
    ['src/models/roads/xai/xaiLogin.ts', 'its metadata identifies the team whose usage is read'],
    ['src/models/roads/xai/xaiLogin.ts', 'team usage confirmed'],
    ['src/models/roads/xai/xaiLogin.ts', '/usage reads the team meter'],
    ['src/models/roads/xai/xaiUsageState.ts', "console.x.ai's settings page unlocks the team usage meter"],
    ['src/models/roads/xai/xaiUsageState.ts', 'API key team lookup'],
    ['src/models/roads/xai/xaiUsageState.ts', 'check the key and its team permissions; /logins xai'],
    [REGISTRY, 'xAI Management API base for team billing reads'],
  ].map(([path, fragment]) => ({ path: path!, fragment: fragment!, why: "xAI's billing account, not a Mercury crew" })),
  { path: 'src/commands/team/index.ts', fragment: 'Post to one team on the board', why: 'The owner channel command targets the board delivery label.' },
  { path: 'src/crew/board/party.ts', fragment: 'joined · team', why: "The joined row names the seat's board delivery label in the owner's words." },
  ...['/swarmchat shows board posts in the chat — all, one team, or only those that name main.', '/team <name> <text> posts to one team on the board.'].map(fragment => ({ path: 'src/screen/tips/tipRegistry.ts', fragment, why: 'The spinner tips name the owner channel command and the board delivery label.' })),
  { path: 'src/commands/swarmchat/index.ts', fragment: '[on|off|all|team <name>|main]', why: 'The channel filter uses a board delivery label.' },
  ...['usage: /swarmchat [on|off|all|team <name>|main]', 'No team ', 'teams:', 'Swarm chat · team'].map(fragment => ({ path: 'src/commands/swarmchat/swarmchat.ts', fragment, why: 'The channel controls name a board label and its available choices.' })),
  ...['@main wake me when seat <name-or-id> posts | about', 'team posts'].map(fragment => ({ path: 'src/crew/board/waits.ts', fragment, why: 'The declared-wait grammar names the seat\'s board delivery label.' })),
  { path: 'src/tools/', fragment: null, why: "a tool's prompt.ts is its instructions to the model, not a screen" },
  { path: 'src/tools/send-message/', fragment: null, why: 'SendMessage keeps working exactly as it does now: its schema, words and results are frozen' },
  { path: 'src/tools/crewmate/CrewmateTool.tsx', fragment: null, why: "the Crewmate tool's schema words, launch refusals and receipts are the model's; the one start road rewrites them" },
  { path: 'src/tools/crewmate/call/schema.ts', fragment: null, why: "the Crewmate tool's schema words, launch refusals and receipts are the model's; the one start road rewrites them" },
  ...['omit team for the general timeline', 'swarm_team needs seat and team.', 'swarm_captain needs seat and team.', 'lead-only swarm_team assigns a team', 'Assignment team, or read filter', 'Addressed seats or teams.', 'Additional addressed seats or teams.', 'lead-only team assignments', '@all and a team label are refused', '@all and team labels are refused'].map(fragment => ({ path: 'src/crew/board/implementation.ts', fragment, why: 'Board team labels address delivery and channels, not a renamed crew.' })),
  ...["SELECT DISTINCT json_extract(record, '$.team') AS team", 'Use a team label'].map(fragment => ({ path: 'src/crew/board/store.ts', fragment, why: 'The board stores and validates its delivery label, not a crew identity.' })),
  ...[', team ,', '@team a team'].map(fragment => ({ path: 'src/crew/board/seam.ts', fragment, why: "The enrolment brief names the seat's board team label and the @team address, not a renamed crew" })),
  ...[
    'CREATE TABLE IF NOT EXISTS captains',
    'SELECT team, agent FROM captains ORDER BY team',
    "SELECT team AS value FROM enrollments WHERE team != '' ORDER BY rowid",
    'SELECT team, agent FROM captains ORDER BY rowid',
    "SELECT agent, value FROM interests JOIN members USING (agent) WHERE kind = 'membership' AND enrolled = 1 UNION ALL SELECT agent, team AS value FROM enrollments",
    'DELETE FROM captains WHERE team = ? COLLATE BINARY',
    'Name a captain for team',
  ].map(fragment => ({ path: 'src/crew/board/store.ts', fragment, why: 'Captain membership and owner-channel routing use the board delivery label.' })),
  ...['A captain launch needs name and team.', 'INSERT INTO enrollments (agent, name, team, captain)', 'SELECT name, team, captain FROM enrollments WHERE agent = ?', 'Name one enrolled seat in that team.', 'Use a team label', 'Only the lead assigns teams.'].map(fragment => ({ path: 'src/crew/board/store/enrollment.ts', fragment, why: 'Captain membership and owner-channel routing use the board delivery label.' })),
  ...['Name one team on the board.', 'Use general, team or whisper.'].map(fragment => ({ path: 'src/crew/board/store/posting.ts', fragment, why: 'Captain membership and owner-channel routing use the board delivery label.' })),
  ...[
    'A captain launch needs name and team.',
    'Wait grammar: seat <name-or-id> posts;',
    'You are captain of',
    "is your team's captain.",
  ].map(fragment => ({ path: 'src/crew/board/seam.ts', fragment, why: 'The captain and member briefs describe the board label, its routing and wait grammar.' })),
  { path: 'src/crew/agents/agentMemory.ts', fragment: null, why: "the memory file's own header speaks of the people's team, not the crew" },
  { path: 'src/tools/inspect/InspectTool.ts', fragment: null, why: 'the ref kinds it lists (mercury://team/…) are the wire' },
  { path: 'src/tools/TeamCreateTool/', fragment: null, why: 'the create step leaves with the team system' },
  { path: 'src/tools/TeamDeleteTool/', fragment: null, why: 'the delete step leaves with the team system' },
  { path: 'src/tools/TeamBriefTool/', fragment: null, why: 'the brief becomes live communication under its own name' },
  { path: 'src/crew/crew-start/', fragment: null, why: "the team system's own road — roster, mailbox, charter, panes, governance — rebuilt by the crew and renamed last" },
  { path: 'src/engine/messages/attachmentText.ts', fragment: null, why: 'attachment text is the model\'s' },
  { path: 'src/screen/cockpit/runtimePosture.ts', fragment: null, why: "the runtime-posture block is the model's system prompt" },
  { path: 'src/screen/cockpit-gauges/harnessMap.ts', fragment: 'mercury://<kind>/<id>', why: 'the ref kinds it lists are the wire' },
  { path: 'src/engine/task-framework/tasks.ts', fragment: 'reassign them to', why: "a task tool's result is the model's" },
  { path: 'src/permissions/rules/filesystem.ts', fragment: null, why: 'permission rule patterns are paths' },
  { path: 'src/integrations/vulcan-optable/optable.generated.ts', fragment: null, why: 'generated from the coordination tools\' descriptions; follows its source' },
  { path: 'src/integrations/event-hooks/contract.ts', fragment: null, why: 'the hooks contract keeps its field names and the words that describe them' },
  { path: 'src/daemon/runner/runHeadless.ts', fragment: null, why: "system reminders to a headless session are the model's" },
  { path: 'src/integrations/skills/bundled/', fragment: null, why: 'skill prompts are the model\'s' },
  { path: 'src/boot/main.tsx', fragment: null, why: "the hidden spawn-identity options an older build's spawner passes; --help never shows them" },
  { path: 'src/commands/update-notes/changelogArchive.ts', fragment: null, why: 'past release notes stay as published' },
  { path: 'src/platform/substrate/recoveryOrchestrator.ts', fragment: null, why: 'recovery names the journal an older build wrote' },
  { path: 'src/commands/run/runInspectorModel.ts', fragment: 'journal:', why: 'the run inspector names that same journal' },
  { path: 'src/platform/health/healthReport.ts', fragment: 'daemon journals', why: 'the same journal in the health row' },
  { path: 'src/screen/settings/Config.tsx', fragment: 'Teammate mode', why: "the pane option's row leaves with it" },
  { path: 'src/screen/settings/Config.tsx', fragment: 'set teammate mode to', why: 'the same row\'s receipt' },
  { path: 'src/permissions/capability/declarations.ts', fragment: 'charter', why: 'the rows of the create, delete and brief tools leave with them' },
  { path: 'src/screen/trust-dialog/TrustDialog.tsx', fragment: 'your own code, your team', why: "the trust question speaks of the people's team, not the crew" },
  { path: 'src/integrations/extensions/bundled/', fragment: 'ArtCraft Team', why: 'the upstream apps\' own licence and NOTICE texts, carried verbatim; the generated bundle embeds them' },
  { path: 'src/integrations/extensions/bundled/', fragment: '@modelcontextprotocol/sdk', why: 'the vendored media engine\'s third-party notices, carried verbatim; the generated bundle embeds them' },
]

type Hit = { rel: string; line: number; text: string; allowed: Row | null }

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir).sort()) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(name)) out.push(full)
  }
}

function calleeText(node: ts.CallExpression): string {
  const e = node.expression
  if (ts.isIdentifier(e)) return e.text
  if (ts.isPropertyAccessExpression(e)) return `${ts.isIdentifier(e.expression) ? e.expression.text : '?'}.${e.name.text}`
  return '?'
}

function insideLog(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node.parent
  while (cur !== undefined) {
    if (ts.isCallExpression(cur) && LOG_CALLEE.test(calleeText(cur))) return true
    if (ts.isFunctionLike(cur) || ts.isSourceFile(cur)) return false
    cur = cur.parent
  }
  return false
}

function isModulePath(node: ts.Node): boolean {
  const p = node.parent
  if (p === undefined) return false
  if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isExternalModuleReference(p)) return true
  if (ts.isCallExpression(p) && (p.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(p.expression) && p.expression.text === 'require'))) return true
  return false
}

function isCopy(text: string, node?: ts.Node): boolean {
  if (node !== undefined && node.parent !== undefined && ts.isCallExpression(node.parent) && ts.isIdentifier(node.parent.expression) && /^plural/.test(node.parent.expression.text)) return true
  return /\s/.test(text) || CAPITAL_LABEL.test(text.trim())
}

function saysCrew(text: string): boolean {
  if (!(WORD.test(text) || DOOR.test(text))) return false
  let rest = text
  for (const [re] of NOT_THE_CREW) rest = rest.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`), ' ')
  return WORD.test(rest) || DOOR.test(rest)
}

function scanSource(rel: string, source: string): Array<{ line: number; text: string }> {
  const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out: Array<{ line: number; text: string }> = []
  const note = (node: ts.Node, text: string): void => {
    if (!isCopy(text, node) || !saysCrew(text)) return
    if (insideLog(node)) return
    out.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: text.replace(/\s+/g, ' ').trim() })
  }
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!isModulePath(node)) note(node, node.text)
    } else if (ts.isTemplateExpression(node)) {
      note(node, [node.head.text, ...node.templateSpans.map(span => span.literal.text)].join(' '))
    } else if (ts.isJsxText(node)) {
      note(node, node.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}

console.log('============================================================')
console.log(' crew words — no product string says team or teammate')
console.log('============================================================')

console.log('— §0 the scanner bites (poison control) —')
{
  const poison = [
    "const a = 'no teammates yet';",
    'const t = <Text>this team has no members</Text>;',
    'const b = `${n} teammate${s} running`;',
    "const c = { group: 'Teammate' };",
    "const d = 'open the crew view (/teammates) and stop one';",
    'const e = `${who} joined the team`;',
    "const f = kind === 'teammate';",
    "const g = '--team-name <name>';",
    "const h = 'mercury://team/<name>';",
    "logForDebugging(`teammate ${name}: poll failed`);",
    "const i = 'Claude Team';",
    "const j = 'the red-team verifier';",
    "import x from './agentLaunchPlan.js';",
    "const k = 'Payload: the teammate name and team name.';",
    "const l = 'the team-lead requested it';",
    "const m = plural(n, 'teammate');",
    "const o = 'reassign them to idle teammates.';",
    "const q = 'read src/utils/team.ts and agentLaunchPlan.ts';",
    "const r = 'brief a chartered team';",
  ].join('\n')
  const lines = scanSource('poison.tsx', poison).map(h => h.line)
  const caught = [1, 2, 3, 4, 5, 6, 14, 16, 17, 19]
  check(`the sentences are caught (${caught.join(',')})`, caught.every(l => lines.includes(l)), `${lines.join(',')} — scanSource, WORD or DOOR in scripts/identity/prove-crew-words.ts stopped catching a poison line (the numbers shown are the lines it did catch)`)
  check('a kind token, a flag, a ref, a log line, the plan name, the verb, a module path and a hyphenated name never count', lines.every(l => caught.includes(l)), `${lines.filter(l => !caught.includes(l)).join(',')} — scanSource, WORD, DOOR, NOT_THE_CREW or LOG_CALLEE in scripts/identity/prove-crew-words.ts now counts these poison lines that must not count`)
  const board = scanSource('board.ts', 'const prompt = `CrewBoard reads and posts; up to ${limit}; a team label selects delivery.`')
  check('a dynamic prompt retains its whole literal text for the named allowance', board.length === 1 && board[0]!.text.includes('CrewBoard reads and posts') && board[0]!.text.includes('a team label'), `${board.length} hits — scanSource in scripts/identity/prove-crew-words.ts must keep the whole template literal text for a dynamic prompt`)
  const nested = scanSource('nested.ts', 'const prompt = `value ${flag ? "a teammate waits" : "a crewmate works"}`')
  check('copy inside an interpolation is still scanned', nested.some(hit => hit.text.includes('a teammate waits')), `${nested.length} hits — scanSource in scripts/identity/prove-crew-words.ts must visit string literals nested inside a template interpolation`)
}

console.log('— §1 the census —')
const files: string[] = []
walk(join(ROOT, 'src'), files)
const hits: Hit[] = []
let scanned = 0
for (const full of files) {
  const rel = relative(ROOT, full).split('\\').join('/')
  if (OLD_TRANSCRIPT_RENDERERS.includes(rel)) continue
  scanned++
  const source = readFileSync(full, 'utf8')
  if (!/team/i.test(source)) continue
  for (const found of scanSource(rel, source)) {
    const row = ALLOW.find(r => (rel === r.path || rel.startsWith(r.path) || (r.path === REGISTRY && isFlagRegistryFile(rel))) && (r.fragment === null || found.text.includes(r.fragment)) && (r.path !== 'src/tools/' || /\/prompt\.ts$/.test(rel))) ?? null
    hits.push({ rel, line: found.line, text: found.text, allowed: row })
  }
}
const unallowed = hits.filter(h => h.allowed === null)
const allowed = hits.filter(h => h.allowed !== null)
console.log(`  scanned ${scanned} files; ${hits.length} strings say the word, ${allowed.length} of them under a named reason`)
check(
  'no product string says team or teammate outside the old-transcript renderers',
  unallowed.length === 0,
  `${unallowed.length} found (reword each string below to say crew or crewmate in the src file it names, or add an ALLOW row with a reason in scripts/identity/prove-crew-words.ts):` + unallowed.slice(0, 80).map(h => `\n      ${h.rel}:${h.line} ${h.text.slice(0, 110)}`).join('') + (unallowed.length > 80 ? `\n      … and ${unallowed.length - 80} more` : ''),
)
if (REPORT) {
  for (const row of ALLOW) {
    const under = allowed.filter(h => h.allowed === row)
    console.log(`  ${row.path}${row.fragment ? ` [${row.fragment}]` : ''} — ${row.why}: ${under.length}`)
    for (const h of under) console.log(`      ${h.rel}:${h.line} ${h.text.slice(0, 120)}`)
  }
}

console.log('— §2 the allow rows (a row whose path is gone is moot, never red: the merge deletes and renames these roads fold by fold) —')
const moot = ALLOW.filter(r => !existsSync(join(ROOT, r.path)))
const idle = ALLOW.filter(r => existsSync(join(ROOT, r.path)) && !allowed.some(h => h.allowed === r))
console.log(`  ${ALLOW.length} rows; ${moot.length} moot (path gone)${moot.length ? ': ' + moot.map(r => r.path).join(', ') : ''}; ${idle.length} idle (nothing left under them)${idle.length ? ': ' + idle.map(r => r.path + (r.fragment ? ` [${r.fragment}]` : '')).join(', ') : ''}`)
check('every allow row carries its reason', ALLOW.every(r => r.why.trim().length > 0), `give the ALLOW row with an empty why a reason in scripts/identity/prove-crew-words.ts: ${ALLOW.filter(r => r.why.trim().length === 0).map(r => r.path).join(', ')}`)

console.log(failures === 0 ? '\nprove-crew-words: green' : `\nprove-crew-words: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
