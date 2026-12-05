import { execFile } from 'node:child_process'
import { subprocessEnv } from '../../processes/subprocessEnv.js'
import { memoizeWithLRU } from '../../async/memoize.js'
import { logForDebugging } from '../../logs/debugLog.js'
import { errorMessage, toError } from '../../errors/errors.js'
import { isRecord } from '../../primitives/isRecord.js'
import { getCachedPowerShellPath } from '../powershellDetection.js'
import { commandByteBudget } from '../../host-os/spawn.js'


type ElementClass =
  | 'ExpandableString'
  | 'MemberInvocation'
  | 'Other'
  | 'Parameter'
  | 'ScriptBlock'
  | 'StringConstant'
  | 'SubExpression'
  | 'Variable'

type ParsedRedirection = {
  operator: string
  target: string
  isMerging: boolean
}

type CommandElementChild = {
  type: ElementClass
  text: string
}

export type ParsedCommandElement = {
  name: string
  nameType: 'cmdlet' | 'application' | 'unknown'
  text: string
  args: string[]
  elementTypes?: ElementClass[]
  children?: (CommandElementChild[] | undefined)[]
  redirections?: ParsedRedirection[]
  elementType: string
}

type ParsedVariable = { path: string; splatted: boolean }

type ParseError = { message: string; errorId: string }

type ParsedStatement = {
  statementType: string
  text: string
  commands: ParsedCommandElement[]
  nestedCommands: ParsedCommandElement[]
  redirections: ParsedRedirection[]
  securityPatterns?: {
    hasMemberAccess?: boolean
    hasSubExpression?: boolean
    hasExpandableString?: boolean
    hasScriptBlock?: boolean
  }
}

export type ParsedPowerShellCommand = {
  valid: boolean
  statements: ParsedStatement[]
  variables: ParsedVariable[]
  errors: ParseError[]
  hasStopParsing: boolean
  originalCommand: string
  typeLiterals?: string[]
  hasUsingStatements?: boolean
  hasScriptRequirements?: boolean
}

type RawCommandElement = Record<string, unknown>
type RawRedirection = Record<string, unknown>
type RawPipelineElement = Record<string, unknown>
type RawStatement = Record<string, unknown>


export const COMMON_ALIASES: Record<string, string> = Object.assign(
  Object.create(null),
  {
    ls: 'Get-ChildItem',
    dir: 'Get-ChildItem',
    gci: 'Get-ChildItem',
    cat: 'Get-Content',
    type: 'Get-Content',
    gc: 'Get-Content',
    cd: 'Set-Location',
    sl: 'Set-Location',
    chdir: 'Set-Location',
    pushd: 'Push-Location',
    popd: 'Pop-Location',
    pwd: 'Get-Location',
    gl: 'Get-Location',
    gi: 'Get-Item',
    gp: 'Get-ItemProperty',
    ni: 'New-Item',
    mkdir: 'New-Item',
    md: 'New-Item',
    ri: 'Remove-Item',
    del: 'Remove-Item',
    rd: 'Remove-Item',
    rmdir: 'Remove-Item',
    rm: 'Remove-Item',
    erase: 'Remove-Item',
    mi: 'Move-Item',
    mv: 'Move-Item',
    move: 'Move-Item',
    ci: 'Copy-Item',
    cp: 'Copy-Item',
    copy: 'Copy-Item',
    cpi: 'Copy-Item',
    si: 'Set-Item',
    rni: 'Rename-Item',
    ren: 'Rename-Item',
    ps: 'Get-Process',
    gps: 'Get-Process',
    kill: 'Stop-Process',
    spps: 'Stop-Process',
    start: 'Start-Process',
    saps: 'Start-Process',
    sajb: 'Start-Job',
    ipmo: 'Import-Module',
    echo: 'Write-Output',
    write: 'Write-Output',
    sleep: 'Start-Sleep',
    help: 'Get-Help',
    man: 'Get-Help',
    gcm: 'Get-Command',
    gsv: 'Get-Service',
    gv: 'Get-Variable',
    sv: 'Set-Variable',
    h: 'Get-History',
    history: 'Get-History',
    iex: 'Invoke-Expression',
    iwr: 'Invoke-WebRequest',
    irm: 'Invoke-RestMethod',
    icm: 'Invoke-Command',
    ii: 'Invoke-Item',
    nsn: 'New-PSSession',
    etsn: 'Enter-PSSession',
    exsn: 'Exit-PSSession',
    gsn: 'Get-PSSession',
    rsn: 'Remove-PSSession',
    cls: 'Clear-Host',
    clear: 'Clear-Host',
    select: 'Select-Object',
    where: 'Where-Object',
    '?': 'Where-Object',
    foreach: 'ForEach-Object',
    '%': 'ForEach-Object',
    measure: 'Measure-Object',
    ft: 'Format-Table',
    fl: 'Format-List',
    fw: 'Format-Wide',
    oh: 'Out-Host',
    ogv: 'Out-GridView',
    ac: 'Add-Content',
    clc: 'Clear-Content',
    tee: 'Tee-Object',
    epcsv: 'Export-Csv',
    sp: 'Set-ItemProperty',
    rp: 'Remove-ItemProperty',
    cli: 'Clear-Item',
    epal: 'Export-Alias',
    sls: 'Select-String',
  },
)

const PS_TOKENIZER_DASH_CHARS: ReadonlySet<string> = new Set(['-', '–', '—', '―'])


const ASSIGNMENT_OVERHEAD = 21
const WINDOWS_ARGV_CAP = 32767
const ARGV_OVERHEAD = 200
const BASE64_SAFETY_MARGIN = 100
const NON_WINDOWS_BUDGET = 4500

const PARSE_SCRIPT_BODY = buildAnalysisProgramBody()

const WINDOWS_MAX_COMMAND_LENGTH = computeWindowsBudget()
function computeWindowsBudget(): number {
  const programCharBudget = ((WINDOWS_ARGV_CAP - ARGV_OVERHEAD) * 3) / 8
  const remainder = programCharBudget - PARSE_SCRIPT_BODY.length - ASSIGNMENT_OVERHEAD
  const byteBudget = Math.floor((remainder * 3) / 4) - BASE64_SAFETY_MARGIN
  return Math.max(0, byteBudget)
}


const CMDLET_RE = /^[A-Za-z]+-[A-Za-z][A-Za-z0-9_]*$/

export function classifyCommandName(name: string): 'cmdlet' | 'application' | 'unknown' {
  for (const ch of name) {
    if (ch.codePointAt(0)! >= 0x80) return 'application'
  }
  if (CMDLET_RE.test(name)) return 'cmdlet'
  if (name.includes('.') || name.includes('\\') || name.includes('/')) return 'application'
  return 'unknown'
}

export function stripModulePrefix(name: string): string {
  if (!name.includes('\\')) return name
  if (/^[A-Za-z]:/.test(name)) return name
  if (name.startsWith('\\\\')) return name
  if (name.startsWith('.\\') || name.startsWith('..\\')) return name
  const lastBackslash = name.lastIndexOf('\\')
  return name.slice(lastBackslash + 1)
}


const RECOGNISED_STATEMENT_TYPES: ReadonlySet<string> = new Set([
  'PipelineAst', 'PipelineChainAst', 'AssignmentStatementAst', 'IfStatementAst',
  'ForStatementAst', 'ForEachStatementAst', 'WhileStatementAst', 'DoWhileStatementAst',
  'DoUntilStatementAst', 'SwitchStatementAst', 'TryStatementAst', 'TrapStatementAst',
  'FunctionDefinitionAst', 'DataStatementAst',
])

function mapStatementType(typeName: string): string {
  return RECOGNISED_STATEMENT_TYPES.has(typeName) ? typeName : 'UnknownStatementAst'
}

const ELEMENT_CLASS_BY_AST = new Map<string, ElementClass>([
  ['ScriptBlockExpressionAst', 'ScriptBlock'],
  ['SubExpressionAst', 'SubExpression'],
  ['ArrayExpressionAst', 'SubExpression'],
  ['ParenExpressionAst', 'SubExpression'],
  ['ExpandableStringExpressionAst', 'ExpandableString'],
  ['InvokeMemberExpressionAst', 'MemberInvocation'],
  ['MemberExpressionAst', 'MemberInvocation'],
  ['VariableExpressionAst', 'Variable'],
  ['StringConstantExpressionAst', 'StringConstant'],
  ['ConstantExpressionAst', 'StringConstant'],
  ['CommandParameterAst', 'Parameter'],
])

function mapElementType(typeName: string | undefined, wrappedTypeName?: string): ElementClass {
  const expression = typeName === 'CommandExpressionAst' ? wrappedTypeName : typeName
  return expression === undefined ? 'Other' : ELEMENT_CLASS_BY_AST.get(expression) ?? 'Other'
}


function asArray<T>(value: unknown): T[] {
  if (value === null || value === undefined) return []
  return Array.isArray(value) ? (value as T[]) : [value as T]
}

const NULL_TARGET_RE = /^\$\{?null\}?$/i

function transformRedirection(raw: RawRedirection): ParsedRedirection {
  const streams: Record<string, string> = { All: '*', Output: '1', Error: '2', Warning: '3', Verbose: '4', Debug: '5', Information: '6' }
  if (raw.type === 'MergingRedirectionAst') {
    return { operator: `${streams[raw.stream as string] ?? '2'}>&${streams[raw.toStream as string] ?? '1'}`, target: '', isMerging: true }
  }
  const stream = streams[raw.stream as string] ?? '1'
  const operator = `${stream === '1' ? '' : stream}${raw.append === true ? '>>' : '>'}`
  return { operator, target: (raw.target as string) ?? '', isMerging: false }
}

function extractCommandName(elements: RawCommandElement[]): {
  name: string
  classification: 'cmdlet' | 'application' | 'unknown'
} {
  const first = elements[0]
  if (!first) return { name: '', classification: 'unknown' }
  const typeName = first.type as string
  const isStringLiteral = typeName === 'StringConstantExpressionAst' || typeName === 'ExpandableStringExpressionAst'
  let raw: string
  if (isStringLiteral && typeof first.value === 'string') {
    raw = first.value
  } else {
    raw = (first.text as string) ?? ''
  }
  if (raw.length >= 2 && /['"]/.test(raw[0]!) && /['"]/.test(raw[raw.length - 1]!)) {
    raw = raw.slice(1, -1)
  }
  return { name: raw, classification: classifyCommandName(raw) }
}

function transformCommandAst(raw: RawCommandElement, elementType: string): ParsedCommandElement {
  const elements = asArray<RawCommandElement>(raw.elements)
  const { name, classification } = extractCommandName(elements)

  const args: string[] = []
  const elementTypes: ElementClass[] = []
  const children: (CommandElementChild[] | undefined)[] = []
  let anyChild = false

  elements.forEach((element, index) => {
    const typeName = element.type as string
    const elementType = mapElementType(typeName, element.wrappedType as string | undefined)
    elementTypes.push(elementType)
    if (index === 0) return
    const isStringLiteral = typeName === 'StringConstantExpressionAst' || typeName === 'ExpandableStringExpressionAst'
    const value =
      isStringLiteral && typeof element.value === 'string' ? element.value : (element.text as string) ?? ''
    args.push(value)
    const child = element.child as RawCommandElement | undefined
    if (child) {
      anyChild = true
      children.push([{ type: mapElementType(child.type as string), text: (child.text as string) ?? '' }])
    } else {
      children.push(undefined)
    }
  })

  return {
    name,
    text: (raw.text as string) ?? '',
    nameType: classification,
    args,
    elementTypes,
    children: anyChild ? children : undefined,
    redirections: asArray<RawRedirection>(raw.redirections).map(transformRedirection),
    elementType,
  }
}

function transformExpressionElement(raw: RawPipelineElement): ParsedCommandElement {
  const text = (raw.text as string) ?? ''
  const wrapped = raw.wrappedType as string | undefined
  const rawKind = raw.type as string
  return {
    name: text,
    text,
    nameType: 'unknown',
    args: [],
    elementTypes: [mapElementType(rawKind === 'ParenExpressionAst' ? 'ParenExpressionAst' : undefined, wrapped)],
    redirections: [],
    elementType: rawKind === 'ParenExpressionAst' ? 'ParenExpressionAst' : 'CommandExpressionAst',
  }
}

function dedupeRedirections(redirections: ParsedRedirection[]): ParsedRedirection[] {
  const seen = new Set<string>()
  const out: ParsedRedirection[] = []
  for (const r of redirections) {
    const key = `${r.operator}\x00${r.target}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(r)
  }
  return out
}

function readSecurityPatterns(value: unknown): ParsedStatement['securityPatterns'] {
  if (!isRecord(value)) return undefined
  const { hasMemberAccess, hasSubExpression, hasExpandableString, hasScriptBlock } = value
  const out: NonNullable<ParsedStatement['securityPatterns']> = {}
  if (typeof hasMemberAccess === 'boolean') out.hasMemberAccess = hasMemberAccess
  if (typeof hasSubExpression === 'boolean') out.hasSubExpression = hasSubExpression
  if (typeof hasExpandableString === 'boolean') out.hasExpandableString = hasExpandableString
  if (typeof hasScriptBlock === 'boolean') out.hasScriptBlock = hasScriptBlock
  return out
}

function transformStatement(raw: RawStatement): ParsedStatement {
  const statementType = mapStatementType(typeof raw.type === 'string' ? raw.type : '')
  const text = typeof raw.text === 'string' ? raw.text : ''
  const nestedCommands = asArray<RawCommandElement>(raw.nestedCommands).map(cmd =>
    transformCommandAst(cmd, 'CommandAst'),
  )
  const securityPatterns = readSecurityPatterns(raw.securityPatterns)
  if (raw.elements !== undefined && raw.elements !== null) {
    const commands: ParsedCommandElement[] = []
    const allRedirections: ParsedRedirection[] = []
    for (const el of asArray<RawPipelineElement>(raw.elements)) {
      if (el.type === 'CommandAst') {
        const cmd = transformCommandAst(el, 'CommandAst')
        if (cmd.redirections && cmd.redirections.length > 0) {
          allRedirections.push(...cmd.redirections)
        }
        cmd.redirections = []
        commands.push(cmd)
      } else {
        const expr = transformExpressionElement(el)
        allRedirections.push(...asArray<RawRedirection>(el.redirections).map(transformRedirection))
        commands.push(expr)
      }
    }
    allRedirections.push(...asArray<RawRedirection>(raw.redirections).map(transformRedirection))
    return {
      statementType,
      text,
      commands,
      nestedCommands,
      redirections: dedupeRedirections(allRedirections),
      securityPatterns,
    }
  }

  return {
    statementType,
    text,
    commands: [
      {
        name: text,
        text,
        nameType: 'unknown',
        args: [],
        redirections: [],
        elementType: 'CommandExpressionAst',
      },
    ],
    nestedCommands,
    redirections: asArray<RawRedirection>(raw.redirections).map(transformRedirection),
    securityPatterns,
  }
}

function normaliseResult(raw: Record<string, unknown>): ParsedPowerShellCommand {
  const statements = asArray<RawStatement>(raw.statements).map(transformStatement)
  const variables = asArray<Record<string, unknown>>(raw.variables).map(v => ({
    path: (v.path as string) ?? '',
    splatted: v.splatted === true,
  }))
  const errors = asArray<Record<string, unknown>>(raw.errors).map(e => ({
    message: (e.message as string) ?? '',
    errorId: (e.errorId as string) ?? '',
  }))
  const typeLiterals = asArray<string>(raw.typeLiterals)
  const result: ParsedPowerShellCommand = {
    valid: raw.valid === true,
    statements,
    variables,
    errors,
    hasStopParsing: raw.hasStopParsing === true,
    originalCommand: (raw.command as string) ?? '',
  }
  if (typeLiterals.length > 0) result.typeLiterals = typeLiterals
  if (raw.hasUsingStatements === true) result.hasUsingStatements = true
  if (raw.hasRequirements === true) result.hasScriptRequirements = true
  return result
}


function invalidResult(command: string, errorId: string, message: string): ParsedPowerShellCommand {
  return {
    valid: false,
    statements: [],
    variables: [],
    errors: [{ message, errorId }],
    hasStopParsing: false,
    originalCommand: command,
  }
}

const TRANSIENT_ERROR_IDS: ReadonlySet<string> = new Set([
  'PwshSpawnError', 'PwshError', 'PwshTimeout', 'EmptyOutput', 'InvalidJson',
])


function parseTimeoutMs(): number {
  return 5000
}

function utf8ByteLength(s: string): number {
  return Buffer.byteLength(s, 'utf8')
}

async function runAnalysis(
  pwshPath: string,
  command: string,
): Promise<ParsedPowerShellCommand> {
  const assignment = `$c = '${Buffer.from(command, 'utf8').toString('base64')}'\n`
  const fullProgram = assignment + PARSE_SCRIPT_BODY
  const encoded = Buffer.from(fullProgram, 'utf16le').toString('base64')
  const args = ['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand', encoded]

  const attempt = (): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; spawnError?: Error }> =>
    new Promise(resolve => {
      try {
        execFile(pwshPath, args, { windowsHide: true, timeout: parseTimeoutMs(), maxBuffer: 16 * 1024 * 1024, env: { ...subprocessEnv() } }, (error, stdout, stderr) => {
          if (error) {
            const timedOut = (error as { killed?: boolean; signal?: string }).killed === true
            if (timedOut) {
              resolve({ code: null, stdout, stderr, timedOut: true })
              return
            }
            const code = typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code) : 1
            if ((error as { code?: unknown }).code !== undefined && typeof (error as { code: unknown }).code !== 'number') {
              resolve({ code: 1, stdout, stderr, timedOut: false, spawnError: error })
              return
            }
            resolve({ code, stdout, stderr, timedOut: false })
            return
          }
          resolve({ code: 0, stdout, stderr, timedOut: false })
        })
      } catch (error) {
        resolve({ code: 1, stdout: '', stderr: '', timedOut: false, spawnError: toError(error) })
      }
    })

  let result = await attempt()
  if (result.timedOut) {
    logForDebugging('PowerShell parse timed out; retrying once')
    result = await attempt()
    if (result.timedOut) {
      return invalidResult(command, 'PwshTimeout', 'PowerShell parse timed out after two attempts.')
    }
  }
  if (result.spawnError) {
    return invalidResult(command, 'PwshSpawnError', `PowerShell could not be started: ${errorMessage(result.spawnError)}`)
  }
  if (result.code !== 0) {
    return invalidResult(command, 'PwshError', `PowerShell exited with code ${result.code}: ${result.stderr}`)
  }
  const trimmed = result.stdout.trim()
  if (trimmed === '') {
    return invalidResult(command, 'EmptyOutput', 'PowerShell produced no output.')
  }
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    logForDebugging(`PowerShell analysis produced invalid JSON: ${trimmed.slice(0, 200)}`)
    return invalidResult(command, 'InvalidJson', 'PowerShell analysis output was not valid JSON.')
  }
  return normaliseResult(parsed)
}

const parseImpl = async (command: string): Promise<ParsedPowerShellCommand> => {
  const maxCommandLength = commandByteBudget(WINDOWS_MAX_COMMAND_LENGTH, NON_WINDOWS_BUDGET)
  const byteLength = utf8ByteLength(command)
  if (byteLength > maxCommandLength) {
    logForDebugging(`PowerShell command too long: ${byteLength} bytes > ${maxCommandLength}`)
    return invalidResult(
      command,
      'CommandTooLong',
      `Command is ${byteLength} bytes; the maximum is ${maxCommandLength} bytes.`,
    )
  }
  const pwshPath = await getCachedPowerShellPath()
  if (!pwshPath) {
    return invalidResult(command, 'NoPowerShell', 'No PowerShell executable could be found.')
  }
  return runAnalysis(pwshPath, command)
}

const memoizedParse = memoizeWithLRU(parseImpl, (command: string) => command, 256)

export const parsePowerShellCommand = Object.assign(
  (command: string): Promise<ParsedPowerShellCommand> => {
    const promise = memoizedParse(command)
    void promise.then(result => {
      if (!result.valid && result.errors[0] && TRANSIENT_ERROR_IDS.has(result.errors[0].errorId)) {
        memoizedParse.cache.delete(command)
      }
    })
    return promise
  },
  { cache: memoizedParse.cache },
)


function buildAnalysisProgramBody(): string {
  return [
    "$ErrorActionPreference='Stop'",
    "if(-not $c){ConvertTo-Json @{valid=$false;statements=@();variables=@();errors=@(@{message='No input';errorId='NoInput'});hasStopParsing=$false;command=''} -Compress -Depth 10;exit 0}",
    "$src=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($c))",
    "$t=$null;$e=$null;$ast=[Management.Automation.Language.Parser]::ParseInput($src,[ref]$t,[ref]$e)",
    "function Deep($n,$type){$n.FindAll({param($x) $x -is $type},$true)}",
    "function Redirs($ns){foreach($n in $ns){$r=@{type=$n.GetType().Name;stream=$n.FromStream.ToString()};if($n -is [Management.Automation.Language.MergingRedirectionAst]){$r.toStream=$n.ToStream.ToString()}else{$r.target=$n.Location.Extent.Text;$r.append=$n.Append};$r}}",
    "function Elem($n){$r=@{type=$n.GetType().Name;text=$n.Extent.Text};if($n -is [Management.Automation.Language.StringConstantExpressionAst] -or $n -is [Management.Automation.Language.ExpandableStringExpressionAst]){$r.value=$n.Value};if($n -is [Management.Automation.Language.CommandParameterAst] -and $n.Argument){$r.child=Elem $n.Argument};if($n -is [Management.Automation.Language.CommandExpressionAst]){$r.wrappedType=$n.Expression.GetType().Name};$r}",
    "function Cmd($n){$r=Elem $n;$r.redirections=@(Redirs $n.Redirections);if($n -is [Management.Automation.Language.CommandAst]){$r.elements=@($n.CommandElements|%{Elem $_});$name=$n.GetCommandName();if($null -ne $name){$r.elements[0].value=$name}};$r}",
    "$vars=@(Deep $ast ([Management.Automation.Language.VariableExpressionAst])|%{@{path=$_.VariablePath.UserPath;splatted=$_.Splatted}})",
    "$stmts=@()",
    "foreach($s in $ast.EndBlock.Statements){$direct=@();$r=Elem $s;if($s -is [Management.Automation.Language.PipelineAst]){$direct=@($s.PipelineElements);$r.elements=@($direct|%{Cmd $_})};$r.nestedCommands=@(Deep $s ([Management.Automation.Language.CommandAst])|?{$_ -notin $direct}|%{Cmd $_});$r.redirections=@(Redirs (Deep $s ([Management.Automation.Language.RedirectionAst])));$p=@{};foreach($x in $s.FindAll({$true},$true)){switch -Regex ($x.GetType().Name){'^(Invoke)?MemberExpressionAst$'{$p.hasMemberAccess=$true}'^(Sub|Array|Paren)ExpressionAst$'{$p.hasSubExpression=$true}'^ExpandableStringExpressionAst$'{$p.hasExpandableString=$true}'^ScriptBlockExpressionAst$'{$p.hasScriptBlock=$true}}};$r.securityPatterns=$p;$stmts+=$r}",
    "$sp=$ast.Extent.Text -match '--%'",
    "ConvertTo-Json @{valid=($e.Count -eq 0);statements=$stmts;variables=$vars;errors=@($e|%{@{message=$_.Message;errorId=$_.ErrorId}});hasStopParsing=$sp;command=$src} -Compress -Depth 10",
  ].join(';')
}


export function getAllCommands(parsed: ParsedPowerShellCommand): ParsedCommandElement[] {
  const out: ParsedCommandElement[] = []
  for (const statement of parsed.statements) {
    out.push(...statement.commands, ...statement.nestedCommands)
  }
  return out
}

export function getAllCommandNames(parsed: ParsedPowerShellCommand): string[] {
  return getAllCommands(parsed).map(cmd => cmd.name.toLowerCase())
}

function getAllRedirections(parsed: ParsedPowerShellCommand): ParsedRedirection[] {
  const out: ParsedRedirection[] = []
  for (const statement of parsed.statements) {
    out.push(...statement.redirections)
    for (const nested of statement.nestedCommands) {
      if (nested.redirections) out.push(...nested.redirections)
    }
  }
  return out
}

export function isNullRedirectionTarget(target: string): boolean {
  return NULL_TARGET_RE.test(target.trim())
}

export function getFileRedirections(parsed: ParsedPowerShellCommand): ParsedRedirection[] {
  return getAllRedirections(parsed).filter(r => !r.isMerging && !isNullRedirectionTarget(r.target))
}

export function getVariablesByScope(parsed: ParsedPowerShellCommand, scope: string): ParsedVariable[] {
  const prefix = `${scope.toLowerCase()}:`
  return parsed.variables.filter(v => v.path.toLowerCase().startsWith(prefix))
}

export function getPipelineSegments(parsed: ParsedPowerShellCommand): ParsedStatement[] {
  return parsed.statements
}

export function argumentTypeAt(element: ParsedCommandElement, index: number): ElementClass | undefined {
  return element.elementTypes?.[index + 1]
}

export function isPowerShellParameter(arg: string, elementClass?: ElementClass): boolean {
  if (elementClass !== undefined) return elementClass === 'Parameter'
  if (arg === '') return false
  return PS_TOKENIZER_DASH_CHARS.has(arg[0]!)
}

export function deriveSecurityFlags(parsed: ParsedPowerShellCommand): {
  hasScriptBlocks: boolean
  hasSubExpressions: boolean
  hasExpandableStrings: boolean
  hasMemberInvocations: boolean
  hasAssignments: boolean
  hasSplatting: boolean
  hasStopParsing: boolean
} {
  let hasScriptBlocks = false
  let hasSubExpressions = false
  let hasExpandableStrings = false
  let hasMemberInvocations = false
  let hasAssignments = false

  for (const statement of parsed.statements) {
    if (statement.statementType === 'AssignmentStatementAst') hasAssignments = true
    const patterns = statement.securityPatterns
    if (patterns?.hasScriptBlock) hasScriptBlocks = true
    if (patterns?.hasSubExpression) hasSubExpressions = true
    if (patterns?.hasExpandableString) hasExpandableStrings = true
    if (patterns?.hasMemberAccess) hasMemberInvocations = true

    for (const command of [...statement.commands, ...statement.nestedCommands]) {
      if (!command.elementTypes) continue
      for (const kind of command.elementTypes) {
        if (kind === 'ScriptBlock') hasScriptBlocks = true
        else if (kind === 'SubExpression') hasSubExpressions = true
        else if (kind === 'ExpandableString') hasExpandableStrings = true
        else if (kind === 'MemberInvocation') hasMemberInvocations = true
      }
    }
  }

  return {
    hasScriptBlocks,
    hasSubExpressions,
    hasExpandableStrings,
    hasMemberInvocations,
    hasAssignments,
    hasSplatting: parsed.variables.some(v => v.splatted),
    hasStopParsing: parsed.hasStopParsing,
  }
}
