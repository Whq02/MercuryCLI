import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { parse as parseJsonc, type ParseError as JsoncParseError } from 'jsonc-parser'
import { roughTokenCountEstimation } from '../../engine/context-window/roughTokenEstimation.js'
import { forcedRuntimeForVendor } from '../../models/hosting/compute/runtime.js'
import { toPosixSeparators } from '../../platform/host-os/paths.js'
import { formatSecondsShort } from '../../platform/text/format.js'
import { sha256Hex } from '../../platform/primitives/hash.js'
import { isRecord } from '../../platform/primitives/isRecord.js'
import { projectLocalPath } from '../../platform/settings/projectConfig.js'
import { parseYaml } from '../../platform/storage/yaml.js'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'
import { escapeRegExp, stripTerminalControls } from '../../platform/text/strings.js'
import { machineJsonText } from '../../platform/text/machineJson.js'

export const CLOUD_CI_PROFILE_REL = '.mercury/cloud-ci.json'

const DEFAULT_MAX_SECONDS = 3600
const MAX_SHARDS = 64
const MAX_SUMMARY_LINES = 40
const MAX_SUMMARY_CHARS = 4000
const MAX_SHARD_BUFFER_LINES = 24
const MAX_TAIL_LINES_PER_FAILED_SHARD = 8
const IMAGE_NAME_RE = /^[a-z0-9][a-zA-Z0-9./:@_-]{0,254}$/
const SHARD_KEY_RE = /^(?:shard(?:_?index)?|chunk|part(?:ition)?|node_?index|index|split)$/i
const TOTAL_KEY_RE = /^(?:shard_?total|total_?shards|shards|total|chunks|parts|partitions)$/i
const FRACTION_RE = /^(\d+)\s*\/\s*(\d+)$/
const SECRET_EXPR_RE = /\$\{\{\s*(?:secrets\.|github\.token\b)/i
const MACHINE_PREP_LINE_RE = /^(?:sudo\s+)?(?:sysctl|apt-get|apt|apk|yum|dnf|brew|pip3?|rustup|ulimit|chmod|mkdir)\b/
const NON_CI_WORKFLOW_RE = /(?:^|[-_.])(release|deploy|publish|pages|docker|codeql|dependabot|stale|label|greetings?|sync)(?:[-_.]|$)/i
const CI_WORKFLOW_RE = /(?:^|[-_.])(ci|test|tests|check|checks|verify|build|pr|pull[-_]?request)(?:[-_.]|$)/i
const SETUP_NAME_RE = /\b(?:install|setup|deps|dependencies|bootstrap|prepare|fetch|vendor|restore|download)\b/i
const BUILD_NAME_RE = /\b(?:build|compile|bundle|package|dist|codegen)\b/i
const TEST_NAME_RE = /\b(?:test|tests|spec|specs|check|checks|verify|e2e|integration|unit|suite|ci|lint|typecheck)\b/i
const TEST_CMD_RE = /(?:^|\s|\/)(?:test\.sh|vitest|jest|pytest|playwright|rspec|phpunit|mocha|ava|tap)\b|\b(?:bun|npm|pnpm|yarn|cargo|go|deno|dotnet|mvn|gradle|mix|zig)\s+(?:(?:run\s+)?(?:test|check|verify|typecheck|lint)|run\s+ci)\b/
const INSTALL_CMD_RE = /\b(?:npm\s+(?:ci|install)|(?:bun|pnpm|yarn)\s+install|pip3?\s+install|uv\s+(?:sync|pip)|cargo\s+fetch|go\s+mod\s+download|apt-get|apk\s+add|rustup\s+target)\b/
const BUILD_CMD_RE = /\b(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?build|cargo\s+build|go\s+build|make\s+build|tsc(?:\s|$)(?!.*--noEmit))\b/
const PLACEHOLDER_TEST_RE = /no test specified/i

export type CloudCiShardSpec = {
  total: number
  parallel?: number
  indexBase: 0 | 1
}

export type CloudCiRuntimeSpec =
  | { kind: 'devcontainer'; file: string; image?: string }
  | { kind: 'dockerfile'; file: string; baseImage?: string }
  | { kind: 'image'; image: string }
  | { kind: 'bare-ssh' }

export type CloudCiLimits = {
  timeoutMinutes: number | null
  maxSeconds: number
}

export type CloudCiProfile = {
  version: 1
  setup: string[]
  build: string[]
  command: string | null
  shards: CloudCiShardSpec | null
  runtime: CloudCiRuntimeSpec | null
  env: Record<string, string>
  limits: CloudCiLimits
  extraChecks: string[]
  requirements: string[]
  sources: Record<string, string>
  checked: string[]
  unknown: string[]
}

export type CloudCiGrant = {
  target: string
  capUsd?: number
  maxNetworkUsd?: number
  maxSeconds: number
  maxShards: number
}

export type ComposedCloudCi = {
  args: string[]
  shards: number
  parallel: number
  maxSeconds: number
}

export type ProjectCiSkillResult = {
  status: 'loaded' | 'generated' | 'stale'
  needsApproval: boolean
  path: string
  profile: CloudCiProfile
  digest: string
  summary: string
  skillText: string
  skillTokens: number
  hasCommand: boolean
  sourcesRead: string[]
  changedSources: string[]
  save: () => Promise<void>
}

export type SavedCiProfile = {
  profile: CloudCiProfile
  digest: string
  path: string
}

type ShardAxis = {
  shardKey: string
  totalKey: string | null
  total: number
  indexBase: 0 | 1
  format: 'index' | 'fraction'
  maxParallel?: number
}

type ParsedJob = {
  id: string
  name: string
  setup: string[]
  build: string[]
  command: string | null
  shards: CloudCiShardSpec | null
  env: Record<string, string>
  timeoutMinutes: number | null
  containerImage: string | null
  requirements: string[]
  unknown: string[]
  extraSources: Record<string, string>
  score: number
}

type WorkflowParseResult = {
  sourcePath: string
  primary: ParsedJob | null
  extraChecks: string[]
  extraSources: Record<string, string>
  unknown: string[]
  score: number
}

function sha256File(absPath: string): string {
  return sha256Hex(readFileSync(absPath))
}

function serializeProfile(profile: CloudCiProfile): string {
  return JSON.stringify(profile, null, 2) + '\n'
}

function resolveRepoRoot(cwd: string): string {
  const start = resolve(cwd)
  let current = start
  for (;;) {
    if (existsSync(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return start
    current = parent
  }
}

export function projectCiProfilePath(cwd: string): string {
  return projectLocalPath(resolveRepoRoot(cwd), 'cloud-ci.json')
}

function findWorkflowFiles(root: string): string[] {
  const dir = join(root, '.github', 'workflows')
  if (!existsSync(dir)) return []
  try {
    return readdirSync(dir)
      .filter(name => /\.ya?ml$/i.test(name))
      .filter(name => {
        try {
          return statSync(join(dir, name)).isFile()
        } catch {
          return false
        }
      })
      .sort()
      .map(name => `.github/workflows/${name}`)
  } catch {
    return []
  }
}

function findDevcontainerFile(root: string): string | null {
  for (const rel of ['.devcontainer/devcontainer.json', '.devcontainer.json']) {
    const abs = join(root, rel)
    try {
      if (existsSync(abs) && statSync(abs).isFile()) return rel
    } catch {
      continue
    }
  }
  return null
}

function findDockerfile(root: string): string | null {
  const abs = join(root, 'Dockerfile')
  try {
    if (existsSync(abs) && statSync(abs).isFile()) return 'Dockerfile'
  } catch {
    return null
  }
  return null
}

function readOptionalText(absPath: string): string | null {
  try {
    return readFileSync(absPath, 'utf8')
  } catch {
    return null
  }
}

function parseRunLines(script: string): string[] {
  const rawLines = script.replace(/\r\n/g, '\n').split('\n')
  const joined: string[] = []
  let buffer = ''
  for (const raw of rawLines) {
    const trimmed = raw.trim()
    if (buffer === '') {
      if (trimmed === '' || trimmed.startsWith('#')) continue
      if (trimmed.endsWith('\\')) {
        buffer = trimmed.slice(0, -1).trimEnd()
      } else {
        joined.push(trimmed)
      }
    } else {
      if (trimmed.endsWith('\\')) {
        buffer += ' ' + trimmed.slice(0, -1).trimEnd()
      } else {
        joined.push((buffer + ' ' + trimmed).trim())
        buffer = ''
      }
    }
  }
  if (buffer !== '') joined.push(buffer.trim())
  return joined
}

function parseIntList(values: unknown[]): number[] | null {
  const nums: number[] = []
  for (const item of values) {
    if (typeof item === 'number' && Number.isInteger(item)) {
      nums.push(item)
    } else if (typeof item === 'string' && /^\d+$/.test(item.trim())) {
      nums.push(Number(item.trim()))
    } else {
      return null
    }
  }
  return nums
}

function parseContiguousRange(nums: number[]): { indexBase: 0 | 1; total: number } | null {
  if (nums.length < 2) return null
  const sorted = [...nums].sort((a, b) => a - b)
  const first = sorted[0]
  if (first !== 0 && first !== 1) return null
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i] !== first + i) return null
  }
  return { indexBase: first, total: sorted.length }
}

function parseFractionValues(values: unknown[]): { indexBase: 0 | 1; total: number } | null {
  if (values.length < 2) return null
  const indices: number[] = []
  let expectedTotal: number | null = null
  for (const item of values) {
    if (typeof item !== 'string') return null
    const match = FRACTION_RE.exec(item.trim())
    if (!match) return null
    const idx = Number(match[1])
    const tot = Number(match[2])
    if (!Number.isInteger(tot) || tot < 2) return null
    if (expectedTotal === null) expectedTotal = tot
    else if (expectedTotal !== tot) return null
    indices.push(idx)
  }
  const range = parseContiguousRange(indices)
  if (!range || range.total !== expectedTotal) return null
  return range
}

function detectShardMatrix(strategy: unknown): ShardAxis | null {
  if (!isRecord(strategy)) return null
  const matrix = strategy['matrix']
  if (!isRecord(matrix)) return null

  const rawMaxParallel = strategy['max-parallel']
  const maxParallel =
    typeof rawMaxParallel === 'number' && Number.isInteger(rawMaxParallel) && rawMaxParallel >= 1
      ? rawMaxParallel
      : undefined

  let found: ShardAxis | null = null

  for (const [key, value] of Object.entries(matrix)) {
    if (key === 'include' || key === 'exclude' || !Array.isArray(value)) continue
    const frac = parseFractionValues(value)
    if (frac) {
      found = {
        shardKey: key,
        totalKey: null,
        total: frac.total,
        indexBase: frac.indexBase,
        format: 'fraction',
        ...(maxParallel !== undefined ? { maxParallel } : {}),
      }
      break
    }
    if (!SHARD_KEY_RE.test(key)) continue
    const nums = parseIntList(value)
    if (!nums) continue
    const range = parseContiguousRange(nums)
    if (!range) continue
    found = {
      shardKey: key,
      totalKey: null,
      total: range.total,
      indexBase: range.indexBase,
      format: 'index',
      ...(maxParallel !== undefined ? { maxParallel } : {}),
    }
    break
  }

  if (!found && Array.isArray(matrix['include'])) {
    const includes = matrix['include'].filter(isRecord)
    if (includes.length >= 2) {
      const candidateKeys = new Set<string>()
      for (const item of includes) {
        for (const key of Object.keys(item)) candidateKeys.add(key)
      }
      for (const key of candidateKeys) {
        const vals = includes.map(item => item[key])
        const frac = parseFractionValues(vals)
        if (frac) {
          found = {
            shardKey: key,
            totalKey: null,
            total: frac.total,
            indexBase: frac.indexBase,
            format: 'fraction',
            ...(maxParallel !== undefined ? { maxParallel } : {}),
          }
          break
        }
        if (!SHARD_KEY_RE.test(key)) continue
        const nums = parseIntList(vals)
        if (!nums) continue
        const range = parseContiguousRange(nums)
        if (!range) continue
        let totalKey: string | null = null
        for (const otherKey of candidateKeys) {
          if (otherKey === key || !TOTAL_KEY_RE.test(otherKey)) continue
          const otherNums = parseIntList(includes.map(item => item[otherKey]))
          if (otherNums && otherNums.every(n => n === range.total)) {
            totalKey = otherKey
            break
          }
        }
        found = {
          shardKey: key,
          totalKey,
          total: range.total,
          indexBase: range.indexBase,
          format: 'index',
          ...(maxParallel !== undefined ? { maxParallel } : {}),
        }
        break
      }
    }
  }

  if (!found) return null

  if (found.totalKey === null) {
    for (const [key, value] of Object.entries(matrix)) {
      if (key === found.shardKey || key === 'include' || key === 'exclude') continue
      if (!TOTAL_KEY_RE.test(key) || !Array.isArray(value) || value.length !== 1) continue
      const nums = parseIntList(value)
      if (nums && nums[0] === found.total) {
        found = { ...found, totalKey: key }
        break
      }
    }
  }

  return found
}

function mapShardExpressions(text: string, axis: ShardAxis | null): { mapped: string; usedShard: boolean } {
  let out = text
  let usedShard = false

  if (axis) {
    const keyPat = escapeRegExp(axis.shardKey)
    const indexExpr = axis.indexBase === 1 ? '$((CI_SHARD_INDEX + 1))' : '$CI_SHARD_INDEX'
    const totalAlternatives = [String(axis.total), '\\$\\{\\{\\s*strategy\\.job-total\\s*\\}\\}']
    if (axis.totalKey) {
      totalAlternatives.push(`\\$\\{\\{\\s*matrix\\.${escapeRegExp(axis.totalKey)}\\s*\\}\\}`)
    }
    const pairRe = new RegExp(
      `\\$\\{\\{\\s*matrix\\.${keyPat}\\s*\\}\\}\\s*/\\s*(?:${totalAlternatives.join('|')})`,
      'g',
    )
    out = out.replace(pairRe, () => {
      usedShard = true
      return `${indexExpr}/$CI_SHARD_TOTAL`
    })

    const singleRe = new RegExp(`\\$\\{\\{\\s*matrix\\.${keyPat}\\s*\\}\\}`, 'g')
    out = out.replace(singleRe, () => {
      usedShard = true
      return axis.format === 'fraction' ? `${indexExpr}/$CI_SHARD_TOTAL` : indexExpr
    })

    if (axis.totalKey) {
      const totalRe = new RegExp(`\\$\\{\\{\\s*matrix\\.${escapeRegExp(axis.totalKey)}\\s*\\}\\}`, 'g')
      out = out.replace(totalRe, () => {
        usedShard = true
        return '$CI_SHARD_TOTAL'
      })
    }
  }

  out = out.replace(/\$\{\{\s*strategy\.job-index\s*\}\}/g, () => {
    usedShard = true
    return '$CI_SHARD_INDEX'
  })
  out = out.replace(/\$\{\{\s*strategy\.job-total\s*\}\}/g, () => {
    usedShard = true
    return '$CI_SHARD_TOTAL'
  })

  return { mapped: out, usedShard }
}

function extractEnvMap(
  rawEnv: unknown,
  axis: ShardAxis | null,
  unknown: string[],
  out: Record<string, string>,
): boolean {
  let usedShard = false
  if (!isRecord(rawEnv)) return false
  for (const [key, rawVal] of Object.entries(rawEnv)) {
    if (rawVal === null || rawVal === undefined) continue
    const str = String(rawVal)
    if (SECRET_EXPR_RE.test(str)) {
      unknown.push(`Workflow references secret in env ${key}; secrets are not copied into .mercury/cloud-ci.json.`)
      continue
    }
    const { mapped, usedShard: envUsedShard } = mapShardExpressions(str, axis)
    if (envUsedShard) usedShard = true
    if (/\$\{\{/.test(mapped)) {
      unknown.push(`Workflow env ${key} uses a GitHub Actions expression (${str}) that could not be translated.`)
      continue
    }
    out[key] = mapped
  }
  return usedShard
}

function classifyStep(
  name: string,
  lines: string[],
  hasSeenTest: boolean,
  stepUsedShard: boolean,
): 'setup' | 'build' | 'test' | 'fallback' {
  if (stepUsedShard) return 'test'
  if (name !== '') {
    if (SETUP_NAME_RE.test(name) && !TEST_NAME_RE.test(name)) return 'setup'
    if (BUILD_NAME_RE.test(name) && !TEST_NAME_RE.test(name)) return 'build'
    if (TEST_NAME_RE.test(name)) return 'test'
  }
  const joined = lines.join('\n')
  if (TEST_CMD_RE.test(joined)) return 'test'
  if (lines.every(line => INSTALL_CMD_RE.test(line) || MACHINE_PREP_LINE_RE.test(line))) return 'setup'
  if (BUILD_CMD_RE.test(joined)) return 'build'
  if (hasSeenTest) return 'test'
  return name === '' ? 'fallback' : 'setup'
}

function readRunDefaults(holder: Record<string, unknown>): { workingDirectory?: string; shell?: string } {
  const defaults = holder['defaults']
  if (!isRecord(defaults)) return {}
  const run = defaults['run']
  if (!isRecord(run)) return {}
  const workingDirectory =
    typeof run['working-directory'] === 'string' && run['working-directory'].trim() !== ''
      ? run['working-directory'].trim()
      : undefined
  const shell = typeof run['shell'] === 'string' && run['shell'].trim() !== '' ? run['shell'].trim() : undefined
  return { ...(workingDirectory ? { workingDirectory } : {}), ...(shell ? { shell } : {}) }
}

function wrapWorkingDirectory(lines: string[], dir: string): string[] {
  const body = lines.length === 1 ? lines[0]! : lines.join(' && ')
  return [`(cd ${shSingleQuote(dir)} && ${body})`]
}

function workflowTriggersCi(doc: Record<string, unknown>): boolean {
  const onField = doc['on'] ?? doc['true']
  if (typeof onField === 'string') return onField === 'pull_request' || onField === 'push'
  if (Array.isArray(onField)) return onField.some(v => v === 'pull_request' || v === 'push')
  if (isRecord(onField)) return 'pull_request' in onField || 'push' in onField || 'pull_request_target' in onField
  return false
}

function extractContainerImage(container: unknown): string | null {
  if (typeof container === 'string' && container.trim() !== '') return container.trim()
  if (isRecord(container) && typeof container['image'] === 'string' && container['image'].trim() !== '') {
    return container['image'].trim()
  }
  return null
}

function parseWorkflowFile(root: string, relPath: string): WorkflowParseResult | null {
  const absPath = join(root, relPath)
  const raw = readOptionalText(absPath)
  if (raw === null) return null
  let parsed: unknown
  try {
    parsed = parseYaml(raw)
  } catch (error) {
    return {
      sourcePath: relPath,
      primary: null,
      extraChecks: [],
      extraSources: {},
      unknown: [`Could not parse ${relPath}: ${error instanceof Error ? error.message : String(error)}`],
      score: -100,
    }
  }
  if (!isRecord(parsed) || !isRecord(parsed['jobs'])) return null

  const workflowUnknown: string[] = []
  const workflowEnv: Record<string, string> = {}
  extractEnvMap(parsed['env'], null, workflowUnknown, workflowEnv)
  const workflowDefaults = readRunDefaults(parsed)

  const jobs: ParsedJob[] = []
  for (const [jobId, rawJob] of Object.entries(parsed['jobs'])) {
    if (!isRecord(rawJob)) continue
    const jobName = typeof rawJob['name'] === 'string' ? rawJob['name'] : jobId
    const rawSteps = Array.isArray(rawJob['steps']) ? rawJob['steps'] : []
    if (rawSteps.length === 0) continue

    const axis = detectShardMatrix(rawJob['strategy'])
    const jobEnv: Record<string, string> = { ...workflowEnv }
    const jobUnknown: string[] = [...workflowUnknown]
    const extraSources: Record<string, string> = {}
    let jobUsedShard = extractEnvMap(rawJob['env'], axis, jobUnknown, jobEnv)
    const jobDefaults = { ...workflowDefaults, ...readRunDefaults(rawJob) }

    const requirements: string[] = []
    const runsOn = rawJob['runs-on']
    if (typeof runsOn === 'string' && runsOn.trim() !== '') requirements.push(runsOn.trim())

    const setup: string[] = []
    const build: string[] = []
    const testCommands: string[] = []
    const unnamedFallbacks: Array<{ startIdx: number; lines: string[] }> = []

    for (const rawStep of rawSteps) {
      if (!isRecord(rawStep)) continue
      const uses = typeof rawStep['uses'] === 'string' ? rawStep['uses'] : ''
      const withBlock = isRecord(rawStep['with']) ? rawStep['with'] : null
      if (uses !== '') {
        if (/setup-node/i.test(uses)) {
          const ver = withBlock?.['node-version']
          const verFile = withBlock?.['node-version-file']
          if (typeof ver === 'string' || typeof ver === 'number') {
            requirements.push(`node ${String(ver).trim()}`)
          } else if (typeof verFile === 'string' && verFile.trim() !== '') {
            const relVer = toPosixSeparators(verFile.trim())
            const verAbs = join(root, relVer)
            const verText = readOptionalText(verAbs)?.trim()
            if (verText) {
              extraSources[relVer] = sha256File(verAbs)
              requirements.push(`node ${verText} (from ${relVer})`)
            } else {
              requirements.push(`node (from ${relVer})`)
            }
          } else {
            requirements.push('node')
          }
        } else if (/setup-bun/i.test(uses)) {
          const ver = withBlock?.['bun-version']
          requirements.push(ver ? `bun ${String(ver).trim()}` : 'bun')
        } else if (/setup-python/i.test(uses)) {
          const ver = withBlock?.['python-version']
          requirements.push(ver ? `python ${String(ver).trim()}` : 'python')
        } else if (/setup-go/i.test(uses)) {
          const ver = withBlock?.['go-version']
          requirements.push(ver ? `go ${String(ver).trim()}` : 'go')
        } else if (/rust-toolchain|actions-rs\/toolchain/i.test(uses)) {
          requirements.push('rust')
        } else if (/pnpm\/action-setup/i.test(uses)) {
          const ver = withBlock?.['version']
          requirements.push(ver ? `pnpm ${String(ver).trim()}` : 'pnpm')
        }
      }

      if (typeof rawStep['run'] !== 'string') continue
      if (extractEnvMap(rawStep['env'], axis, jobUnknown, jobEnv)) jobUsedShard = true

      const stepName = typeof rawStep['name'] === 'string' ? rawStep['name'] : ''
      const rawLines = parseRunLines(rawStep['run'])
      if (rawLines.length === 0) continue

      const stepShell =
        typeof rawStep['shell'] === 'string' && rawStep['shell'].trim() !== ''
          ? rawStep['shell'].trim()
          : jobDefaults.shell
      if (stepShell && !/^(?:sh|bash)$/i.test(stepShell)) {
        jobUnknown.push(`Step "${stepName || rawLines[0]!.slice(0, 40)}" uses shell "${stepShell}"; cloud runners execute via sh.`)
      }

      const stepWorkDir =
        typeof rawStep['working-directory'] === 'string' && rawStep['working-directory'].trim() !== ''
          ? rawStep['working-directory'].trim()
          : jobDefaults.workingDirectory

      let stepUsedShard = false
      const mappedLines: string[] = []
      for (const line of rawLines) {
        const { mapped, usedShard } = mapShardExpressions(line, axis)
        if (usedShard) {
          stepUsedShard = true
          jobUsedShard = true
        }
        if (/\$\{\{/.test(mapped)) {
          jobUnknown.push(`Step "${stepName || line.slice(0, 40)}" contains an untranslated GitHub Actions expression.`)
        }
        mappedLines.push(mapped)
      }

      const kind = classifyStep(stepName, mappedLines, testCommands.length > 0, stepUsedShard)
      const effectiveLines =
        stepWorkDir && !/\$\{\{/.test(stepWorkDir)
          ? wrapWorkingDirectory(mappedLines, stepWorkDir)
          : mappedLines
      if (stepWorkDir && /\$\{\{/.test(stepWorkDir)) {
        jobUnknown.push(`Step "${stepName || rawLines[0]!.slice(0, 40)}" uses an untranslated working-directory "${stepWorkDir}".`)
      }

      if (kind === 'setup') {
        setup.push(...effectiveLines)
      } else if (kind === 'fallback') {
        unnamedFallbacks.push({ startIdx: setup.length, lines: effectiveLines })
        setup.push(...effectiveLines)
      } else if (kind === 'build') {
        build.push(...effectiveLines)
      } else {
        let splitAt = 0
        while (splitAt < effectiveLines.length - 1 && MACHINE_PREP_LINE_RE.test(effectiveLines[splitAt]!)) {
          setup.push(effectiveLines[splitAt]!)
          splitAt++
        }
        const remaining = effectiveLines.slice(splitAt)
        testCommands.push(remaining.length === 1 ? remaining[0]! : remaining.join(' && '))
      }
    }

    if (testCommands.length === 0 && unnamedFallbacks.length > 0) {
      const lastFallback = unnamedFallbacks.at(-1)!
      setup.splice(lastFallback.startIdx, lastFallback.lines.length)
      testCommands.push(lastFallback.lines.length === 1 ? lastFallback.lines[0]! : lastFallback.lines.join(' && '))
    }

    const command = testCommands.length === 0 ? null : testCommands.join(' && ')
    const shards: CloudCiShardSpec | null =
      axis && jobUsedShard && command !== null
        ? {
            total: axis.total,
            ...(axis.maxParallel !== undefined
              ? { parallel: Math.min(axis.maxParallel, axis.total) }
              : { parallel: Math.min(4, axis.total) }),
            indexBase: axis.indexBase,
          }
        : null

    const rawTimeout = rawJob['timeout-minutes']
    const timeoutMinutes =
      typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0
        ? Math.round(rawTimeout)
        : null

    let score = 0
    if (command !== null) score += 20
    if (shards !== null) score += 15
    if (TEST_NAME_RE.test(jobId) || TEST_NAME_RE.test(jobName)) score += 10
    if (NON_CI_WORKFLOW_RE.test(jobId) || NON_CI_WORKFLOW_RE.test(jobName)) score -= 30
    if (build.length > 0) score += 3
    if (setup.length > 0) score += 2

    jobs.push({
      id: jobId,
      name: jobName,
      setup,
      build,
      command,
      shards,
      env: jobEnv,
      timeoutMinutes,
      containerImage: extractContainerImage(rawJob['container']),
      requirements: [...new Set(requirements)],
      unknown: [...new Set(jobUnknown)],
      extraSources,
      score,
    })
  }

  const nonDeployJobs = jobs.filter(job => !NON_CI_WORKFLOW_RE.test(job.id) && !NON_CI_WORKFLOW_RE.test(job.name))
  const pool = nonDeployJobs.length > 0 ? nonDeployJobs : jobs
  const withCommands = pool.filter(job => job.command !== null).sort((a, b) => b.score - a.score)
  const primary = withCommands[0] ?? null

  const extraChecks: string[] = []
  for (const job of pool) {
    if (job === primary || job.command === null) continue
    extraChecks.push(job.command)
  }

  const fileName = relPath.slice('.github/workflows/'.length)
  let workflowScore = primary ? primary.score : -10
  if (workflowTriggersCi(parsed)) workflowScore += 25
  if (CI_WORKFLOW_RE.test(fileName)) workflowScore += 10
  if (NON_CI_WORKFLOW_RE.test(fileName)) workflowScore -= 30

  return {
    sourcePath: relPath,
    primary,
    extraChecks,
    extraSources: primary?.extraSources ?? {},
    unknown: primary ? primary.unknown : workflowUnknown,
    score: workflowScore,
  }
}

function detectPackageManager(
  root: string,
  pkg: Record<string, unknown>,
  unknown: string[],
): { pm: 'bun' | 'pnpm' | 'yarn' | 'npm'; hasLockfile: boolean; lockfile: string | null } {
  const lockCandidates: Array<{ file: string; pm: 'bun' | 'pnpm' | 'yarn' | 'npm' }> = [
    { file: 'bun.lock', pm: 'bun' },
    { file: 'bun.lockb', pm: 'bun' },
    { file: 'pnpm-lock.yaml', pm: 'pnpm' },
    { file: 'yarn.lock', pm: 'yarn' },
    { file: 'package-lock.json', pm: 'npm' },
  ]
  for (const candidate of lockCandidates) {
    if (existsSync(join(root, candidate.file))) {
      return { pm: candidate.pm, hasLockfile: true, lockfile: candidate.file }
    }
  }
  const declared = typeof pkg['packageManager'] === 'string' ? pkg['packageManager'] : ''
  const match = /^(bun|pnpm|yarn|npm)(?:@|$)/.exec(declared.trim())
  if (match) {
    return { pm: match[1] as 'bun' | 'pnpm' | 'yarn' | 'npm', hasLockfile: false, lockfile: null }
  }
  unknown.push('No lockfile or packageManager field found; defaulted to npm.')
  return { pm: 'npm', hasLockfile: false, lockfile: null }
}

function installCommandFor(pm: 'bun' | 'pnpm' | 'yarn' | 'npm', hasLockfile: boolean): string {
  if (pm === 'npm') return hasLockfile ? 'npm ci' : 'npm install'
  return hasLockfile ? `${pm} install --frozen-lockfile` : `${pm} install`
}

function parsePackageJsonCi(root: string): {
  setup: string[]
  build: string[]
  command: string | null
  extraChecks: string[]
  requirements: string[]
  unknown: string[]
  read: boolean
} {
  const abs = join(root, 'package.json')
  const raw = readOptionalText(abs)
  if (raw === null) {
    return { setup: [], build: [], command: null, extraChecks: [], requirements: [], unknown: [], read: false }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return {
      setup: [],
      build: [],
      command: null,
      extraChecks: [],
      requirements: [],
      unknown: [`Could not parse package.json: ${error instanceof Error ? error.message : String(error)}`],
      read: true,
    }
  }
  if (!isRecord(parsed)) {
    return { setup: [], build: [], command: null, extraChecks: [], requirements: [], unknown: [], read: true }
  }

  const scripts = isRecord(parsed['scripts']) ? parsed['scripts'] : {}
  const scriptOf = (key: string): string | null => {
    const val = scripts[key]
    return typeof val === 'string' && val.trim() !== '' ? val.trim() : null
  }

  const ciScript = scriptOf('ci')
  const rawTestScript = scriptOf('test')
  const testScript = rawTestScript && !PLACEHOLDER_TEST_RE.test(rawTestScript) ? rawTestScript : null
  const verifyScript = scriptOf('verify')
  const checkScript = scriptOf('check')
  const typecheckScript = scriptOf('typecheck')
  const lintScript = scriptOf('lint')
  const buildScript = scriptOf('build')

  const hasAnyCheck = Boolean(ciScript || testScript || verifyScript || checkScript || typecheckScript || lintScript)
  if (!hasAnyCheck) {
    return {
      setup: [],
      build: [],
      command: null,
      extraChecks: [],
      requirements: [],
      unknown: ['package.json declares no test, ci, verify, check, typecheck, or lint script.'],
      read: true,
    }
  }

  const unknown: string[] = []
  const { pm, hasLockfile } = detectPackageManager(root, parsed, unknown)
  const setup = [installCommandFor(pm, hasLockfile)]
  const build = buildScript ? [`${pm} run build`] : []
  const extraChecks: string[] = []

  let command: string | null = null
  if (ciScript) {
    command = `${pm} run ci`
  } else if (testScript) {
    command = `${pm} run test`
    if (typecheckScript) extraChecks.push(`${pm} run typecheck`)
    if (lintScript) extraChecks.push(`${pm} run lint`)
  } else if (verifyScript) {
    command = `${pm} run verify`
  } else if (checkScript) {
    command = `${pm} run check`
  } else {
    const staticParts: string[] = []
    if (typecheckScript) staticParts.push(`${pm} run typecheck`)
    if (lintScript) staticParts.push(`${pm} run lint`)
    command = staticParts.join(' && ')
  }

  const requirements: string[] = [pm]
  if (isRecord(parsed['engines'])) {
    const nodeVer = parsed['engines']['node']
    if (typeof nodeVer === 'string' && nodeVer.trim() !== '') requirements.push(`node ${nodeVer.trim()}`)
  }

  unknown.push('No shard split declared; runs as 1 shard.')

  return { setup, build, command, extraChecks, requirements, unknown, read: true }
}

function parseDockerfileStages(content: string): { baseImage?: string; stages: number } {
  let last: string | undefined
  let stages = 0
  for (const rawLine of content.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const match = /^FROM\s+(?:--[^\s]+\s+)*([^\s]+)(?:\s+AS\s+[^\s]+)?$/i.exec(line)
    if (match?.[1]) {
      last = match[1]
      stages++
    }
  }
  return { ...(last ? { baseImage: last } : {}), stages }
}

function detectRepoRuntime(
  root: string,
  workflowContainerImage: string | null,
  hasCommand: boolean,
  sources: Record<string, string>,
  unknown: string[],
): CloudCiRuntimeSpec | null {
  const devcontainer = findDevcontainerFile(root)
  if (devcontainer !== null) {
    const abs = join(root, devcontainer)
    sources[devcontainer] = sha256File(abs)
    const raw = readOptionalText(abs)
    let image: string | undefined
    if (raw !== null) {
      const errors: JsoncParseError[] = []
      const parsed = parseJsonc(raw, errors, { allowTrailingComma: true })
      if (errors.length === 0 && isRecord(parsed)) {
        if (typeof parsed['image'] === 'string' && parsed['image'].trim() !== '') {
          image = parsed['image'].trim()
        }
        const build = parsed['build']
        if (isRecord(build) && typeof build['dockerfile'] === 'string' && build['dockerfile'].trim() !== '') {
          const refAbs = resolve(dirname(abs), build['dockerfile'].trim())
          if (existsSync(refAbs)) {
            const rel = toPosixSeparators(relative(root, refAbs))
            if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) sources[rel] = sha256File(refAbs)
          }
        }
      } else {
        unknown.push(`Could not parse ${devcontainer} as JSONC.`)
      }
    }
    return { kind: 'devcontainer', file: devcontainer, ...(image ? { image } : {}) }
  }

  const dockerfile = findDockerfile(root)
  if (dockerfile !== null) {
    const abs = join(root, dockerfile)
    sources[dockerfile] = sha256File(abs)
    const raw = readOptionalText(abs)
    const parsed = raw !== null ? parseDockerfileStages(raw) : { stages: 0 }
    if (parsed.stages > 1) {
      unknown.push('Dockerfile is multi-stage; verify its final image carries the CI toolchain or set runtime.kind to bare-ssh.')
    }
    return { kind: 'dockerfile', file: dockerfile, ...(parsed.baseImage ? { baseImage: parsed.baseImage } : {}) }
  }

  if (workflowContainerImage !== null) {
    return { kind: 'image', image: workflowContainerImage }
  }

  if (hasCommand) {
    unknown.push('No devcontainer, Dockerfile, or workflow container image is declared; runs on bare-ssh and expects the machine to have the required toolchains.')
    return { kind: 'bare-ssh' }
  }

  return null
}

function deriveCloudCiProfile(root: string): CloudCiProfile {
  const checked = [
    '.github/workflows/*.yml',
    '.github/workflows/*.yaml',
    'package.json',
    '.devcontainer/devcontainer.json',
    '.devcontainer.json',
    'Dockerfile',
  ]
  const sources: Record<string, string> = {}
  const unknown: string[] = []

  const workflowFiles = findWorkflowFiles(root)
  const parsedWorkflows: WorkflowParseResult[] = []
  for (const relPath of workflowFiles) {
    const result = parseWorkflowFile(root, relPath)
    if (result !== null) parsedWorkflows.push(result)
  }
  parsedWorkflows.sort((a, b) => b.score - a.score)

  const bestWorkflow = parsedWorkflows.find(w => w.primary !== null) ?? null

  let setup: string[] = []
  let build: string[] = []
  let command: string | null = null
  let shards: CloudCiShardSpec | null = null
  let env: Record<string, string> = {}
  let timeoutMinutes: number | null = null
  let workflowContainerImage: string | null = null
  let extraChecks: string[] = []
  let requirements: string[] = []

  if (bestWorkflow?.primary) {
    const primary = bestWorkflow.primary
    sources[bestWorkflow.sourcePath] = sha256File(join(root, bestWorkflow.sourcePath))
    for (const [k, v] of Object.entries(bestWorkflow.extraSources)) sources[k] = v
    setup = primary.setup
    build = primary.build
    command = primary.command
    shards = primary.shards
    env = primary.env
    timeoutMinutes = primary.timeoutMinutes
    workflowContainerImage = primary.containerImage
    extraChecks = bestWorkflow.extraChecks
    requirements = primary.requirements
    unknown.push(...primary.unknown)
    if (shards === null) {
      unknown.push('Workflow declares no shard matrix; runs as 1 shard.')
    }
  } else {
    for (const wf of parsedWorkflows) {
      sources[wf.sourcePath] = sha256File(join(root, wf.sourcePath))
      unknown.push(...wf.unknown)
    }
    const pkgCi = parsePackageJsonCi(root)
    if (pkgCi.read) {
      sources['package.json'] = sha256File(join(root, 'package.json'))
    }
    setup = pkgCi.setup
    build = pkgCi.build
    command = pkgCi.command
    extraChecks = pkgCi.extraChecks
    requirements = pkgCi.requirements
    unknown.push(...pkgCi.unknown)
  }

  const runtime = detectRepoRuntime(root, workflowContainerImage, command !== null, sources, unknown)

  if (command === null) {
    unknown.push('No CI workflow or test script was found; no command was invented.')
  }

  const maxSeconds = timeoutMinutes !== null ? timeoutMinutes * 60 : DEFAULT_MAX_SECONDS

  return {
    version: 1,
    setup,
    build,
    command,
    shards,
    runtime,
    env,
    limits: { timeoutMinutes, maxSeconds },
    extraChecks,
    requirements,
    sources,
    checked,
    unknown: [...new Set(unknown)],
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!isRecord(value)) return false
  return Object.values(value).every(item => typeof item === 'string')
}

function validateCloudCiProfile(raw: unknown, filePath: string): CloudCiProfile {
  const invalid = (detail: string): Error => new Error(`Invalid CI profile in ${filePath}: ${detail}`)
  if (!isRecord(raw)) throw invalid('expected a JSON object.')
  if (raw['version'] !== 1) throw invalid('version must be 1.')
  const setup = raw['setup']
  if (!isStringArray(setup)) throw invalid('setup must be an array of shell command strings.')
  const build = raw['build']
  if (!isStringArray(build)) throw invalid('build must be an array of shell command strings.')
  const command = raw['command']
  if (command !== null && (typeof command !== 'string' || command.trim() === '')) {
    throw invalid('command must be null or a non-empty string.')
  }

  const rawShards = raw['shards']
  let shards: CloudCiShardSpec | null = null
  if (rawShards !== null && rawShards !== undefined) {
    if (!isRecord(rawShards)) throw invalid('shards must be null or an object.')
    const total = rawShards['total']
    if (typeof total !== 'number' || !Number.isInteger(total) || total < 1 || total > MAX_SHARDS) {
      throw invalid(`shards.total must be an integer between 1 and ${MAX_SHARDS}.`)
    }
    const parallel = rawShards['parallel']
    if (
      parallel !== undefined &&
      (typeof parallel !== 'number' || !Number.isInteger(parallel) || parallel < 1 || parallel > total)
    ) {
      throw invalid('shards.parallel must be an integer between 1 and shards.total.')
    }
    const indexBase = rawShards['indexBase']
    if (indexBase !== 0 && indexBase !== 1) throw invalid('shards.indexBase must be 0 or 1.')
    shards = {
      total,
      ...(parallel !== undefined ? { parallel } : {}),
      indexBase,
    }
  }

  const rawRuntime = raw['runtime']
  let runtime: CloudCiRuntimeSpec | null = null
  if (rawRuntime !== null && rawRuntime !== undefined) {
    if (!isRecord(rawRuntime) || typeof rawRuntime['kind'] !== 'string') {
      throw invalid('runtime must be null or an object with kind devcontainer, dockerfile, image, or bare-ssh.')
    }
    if (rawRuntime['kind'] === 'devcontainer') {
      if (typeof rawRuntime['file'] !== 'string' || rawRuntime['file'].trim() === '') {
        throw invalid('runtime.file is required for devcontainer.')
      }
      runtime = {
        kind: 'devcontainer',
        file: rawRuntime['file'],
        ...(typeof rawRuntime['image'] === 'string' ? { image: rawRuntime['image'] } : {}),
      }
    } else if (rawRuntime['kind'] === 'dockerfile') {
      if (typeof rawRuntime['file'] !== 'string' || rawRuntime['file'].trim() === '') {
        throw invalid('runtime.file is required for dockerfile.')
      }
      runtime = {
        kind: 'dockerfile',
        file: rawRuntime['file'],
        ...(typeof rawRuntime['baseImage'] === 'string' ? { baseImage: rawRuntime['baseImage'] } : {}),
      }
    } else if (rawRuntime['kind'] === 'image') {
      if (typeof rawRuntime['image'] !== 'string' || !IMAGE_NAME_RE.test(rawRuntime['image'])) {
        throw invalid('runtime.image must be a valid container image name.')
      }
      runtime = { kind: 'image', image: rawRuntime['image'] }
    } else if (rawRuntime['kind'] === 'bare-ssh') {
      runtime = { kind: 'bare-ssh' }
    } else {
      throw invalid(`unknown runtime.kind "${rawRuntime['kind']}".`)
    }
  }

  const env = raw['env'] ?? {}
  if (!isStringRecord(env)) throw invalid('env must be an object mapping string names to string values.')

  const rawLimits = raw['limits']
  if (!isRecord(rawLimits)) throw invalid('limits must be an object with maxSeconds.')
  const maxSeconds = rawLimits['maxSeconds']
  if (typeof maxSeconds !== 'number' || !Number.isInteger(maxSeconds) || maxSeconds < 1) {
    throw invalid('limits.maxSeconds must be a positive integer.')
  }
  const timeoutMinutes = rawLimits['timeoutMinutes'] ?? null
  if (timeoutMinutes !== null && (typeof timeoutMinutes !== 'number' || !Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0)) {
    throw invalid('limits.timeoutMinutes must be null or a positive number.')
  }

  const extraChecks = raw['extraChecks'] ?? []
  const requirements = raw['requirements'] ?? []
  const sources = raw['sources'] ?? {}
  const checked = raw['checked'] ?? []
  const unknown = raw['unknown'] ?? []

  if (!isStringArray(extraChecks)) throw invalid('extraChecks must be an array of strings.')
  if (!isStringArray(requirements)) throw invalid('requirements must be an array of strings.')
  if (!isStringRecord(sources)) throw invalid('sources must be an object mapping relative paths to sha256 strings.')
  if (!isStringArray(checked)) throw invalid('checked must be an array of strings.')
  if (!isStringArray(unknown)) throw invalid('unknown must be an array of strings.')

  return {
    version: 1,
    setup,
    build,
    command,
    shards,
    runtime,
    env,
    limits: { timeoutMinutes, maxSeconds },
    extraChecks,
    requirements,
    sources,
    checked,
    unknown,
  }
}

export function loadSavedCiProfile(repoRoot: string): SavedCiProfile | undefined {
  const root = resolveRepoRoot(repoRoot)
  const filePath = projectLocalPath(root, 'cloud-ci.json')
  if (!existsSync(filePath)) return undefined
  const rawText = readFileSync(filePath, 'utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    throw new Error(
      `Invalid JSON in ${filePath}: ${error instanceof Error ? error.message : String(error)}. Fix ${CLOUD_CI_PROFILE_REL} or regenerate it in /cloud.`,
    )
  }
  const profile = validateCloudCiProfile(parsed, filePath)
  return { profile, digest: sha256Hex(rawText), path: filePath }
}

function detectChangedSources(root: string, saved: CloudCiProfile): string[] {
  const changed: string[] = []
  for (const [relPath, expectedSha] of Object.entries(saved.sources)) {
    const abs = join(root, relPath)
    if (!existsSync(abs)) {
      changed.push(relPath)
      continue
    }
    try {
      if (sha256File(abs) !== expectedSha) changed.push(relPath)
    } catch {
      changed.push(relPath)
    }
  }

  if (saved.checked.length > 0) {
    const tracked = new Set(Object.keys(saved.sources))
    const hasWorkflowTracked = [...tracked].some(p => p.startsWith('.github/workflows/'))
    if (!hasWorkflowTracked) {
      for (const wf of findWorkflowFiles(root)) {
        if (!tracked.has(wf)) changed.push(wf)
      }
    }
    const devcontainer = findDevcontainerFile(root)
    if (devcontainer !== null && !tracked.has(devcontainer)) changed.push(devcontainer)
    const dockerfile = findDockerfile(root)
    if (dockerfile !== null && !tracked.has(dockerfile) && devcontainer === null) changed.push(dockerfile)
    if (saved.command === null && !tracked.has('package.json') && existsSync(join(root, 'package.json'))) {
      changed.push('package.json')
    }
  }

  return [...new Set(changed)].sort()
}

function shortImageName(image: string): string {
  return image.replace(/@sha256:[0-9a-f]+$/i, '')
}

function runtimeLabel(runtime: CloudCiRuntimeSpec | null, compact = false): string {
  if (!runtime) return 'no runtime'
  if (runtime.kind === 'devcontainer') {
    return !compact && runtime.image ? `devcontainer (${shortImageName(runtime.image)})` : 'devcontainer'
  }
  if (runtime.kind === 'dockerfile') {
    return !compact && runtime.baseImage ? `Dockerfile (${shortImageName(runtime.baseImage)})` : 'Dockerfile'
  }
  if (runtime.kind === 'image') return `image ${shortImageName(runtime.image)}`
  return 'bare-ssh'
}

function limitLabel(limits: CloudCiLimits): string {
  if (limits.timeoutMinutes !== null) return `${limits.timeoutMinutes}m limit`
  return `${Math.round(limits.maxSeconds / 60)}m limit`
}

function formatSummary(
  profile: CloudCiProfile,
  status: 'loaded' | 'generated' | 'stale',
  changedSources: string[],
): string {
  const sourceList = Object.keys(profile.sources)
  if (profile.command === null) {
    const checkedLabel =
      sourceList.length > 0
        ? sourceList.join(', ')
        : '.github/workflows, package.json, devcontainer, Dockerfile'
    return `No CI command found (checked ${checkedLabel}); edit ${CLOUD_CI_PROFILE_REL} to set one.`
  }
  const cmd = profile.command.length > 90 ? profile.command.slice(0, 89) + '…' : profile.command
  const shardText = profile.shards ? `${profile.shards.total} shards` : '1 shard'
  const fromText = sourceList.length > 0 ? ` from ${sourceList.join(', ')}` : ''
  const staleText = status === 'stale' && changedSources.length > 0 ? ` · updated: ${changedSources.join(', ')}` : ''
  return `CI: ${cmd} · ${shardText} · ${runtimeLabel(profile.runtime)} · ${limitLabel(profile.limits)}${fromText}${staleText}`
}

export function renderCloudCiSkill(profile: CloudCiProfile, options?: { target?: string }): string {
  if (profile.command === null) {
    const sources = Object.keys(profile.sources)
    const checkedLabel =
      sources.length > 0 ? sources.join(', ') : '.github/workflows, package.json, devcontainer, Dockerfile'
    return [
      `No CI command is saved in ${CLOUD_CI_PROFILE_REL} (checked ${checkedLabel}; none declared CI).`,
      `Ask the operator what command to run or have them set "command" in ${CLOUD_CI_PROFILE_REL}; do not invent one.`,
    ].join('\n')
  }
  const shardText = profile.shards ? `${profile.shards.total} shards` : '1 shard'
  const forced = options?.target ? forcedRuntimeForVendor(parseTargetVendor(options.target)) : undefined
  const runtime = forced ? { kind: forced } : profile.runtime
  return [
    'Action: run `mercury cloud ci` with no arguments via Bash (`run_in_background: true`) from the repo root.',
    `CI: ${profile.command} (${shardText}, ${runtimeLabel(runtime, true)}, ${limitLabel(profile.limits)}).`,
    'Output: per-shard verdict/wall/cost, failing test names with last lines, and full log path.',
  ].join('\n')
}

export async function prepareProjectCiSkill(
  cwd: string,
  options: { regenerate?: boolean; save?: boolean } = {},
): Promise<ProjectCiSkillResult> {
  const root = resolveRepoRoot(cwd)
  const filePath = projectLocalPath(root, 'cloud-ci.json')
  const hadExistingFile = existsSync(filePath)
  const existing = options.regenerate ? undefined : loadSavedCiProfile(root)

  let status: 'loaded' | 'generated' | 'stale'
  let profile: CloudCiProfile
  let rawText: string | null = null
  let digest: string
  let changedSources: string[] = []

  if (existing) {
    changedSources = detectChangedSources(root, existing.profile)
    if (changedSources.length === 0) {
      status = 'loaded'
      profile = existing.profile
      digest = existing.digest
    } else {
      status = 'stale'
      profile = deriveCloudCiProfile(root)
      rawText = serializeProfile(profile)
      digest = sha256Hex(rawText)
    }
  } else {
    status = hadExistingFile ? 'stale' : 'generated'
    profile = deriveCloudCiProfile(root)
    rawText = serializeProfile(profile)
    digest = sha256Hex(rawText)
  }

  const summary = formatSummary(profile, status, changedSources)
  const skillText = renderCloudCiSkill(profile)
  const skillTokens = roughTokenCountEstimation(skillText)
  const save = async (): Promise<void> => {
    if (rawText === null) return
    mkdirSync(dirname(filePath), { recursive: true })
    publishAtomicSync(filePath, rawText, { mode: 0o644 })
  }

  if (options.save && status !== 'loaded') {
    await save()
  }

  return {
    status,
    needsApproval: status !== 'loaded',
    path: filePath,
    profile,
    digest,
    summary,
    skillText,
    skillTokens,
    hasCommand: profile.command !== null,
    sourcesRead: Object.keys(profile.sources),
    changedSources,
    save,
  }
}

function shSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function formatEnvExport(key: string, value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    throw new Error(`Invalid environment variable name "${key}" in ${CLOUD_CI_PROFILE_REL}.`)
  }
  if (/\$CI_SHARD_(?:INDEX|TOTAL)\b|\$\(\(CI_SHARD_INDEX \+ 1\)\)/.test(value)) {
    const escaped = value.replace(/[\\"`]/g, ch => '\\' + ch)
    return `export ${key}="${escaped}"`
  }
  return `export ${key}=${shSingleQuote(value)}`
}

function parseTargetVendor(target: string): 'box' | 'modal' | 'vast' {
  if (/^box:[A-Za-z0-9._-]+$/.test(target)) return 'box'
  if (target === 'modal' || /^modal:im-[A-Za-z0-9._-]+$/.test(target)) return 'modal'
  if (target === 'vast' || /^vast:\d+$/.test(target)) return 'vast'
  throw new Error(`Invalid cloud CI target "${target}". Use box:NAME, modal[:im-ID], or vast[:ID].`)
}

export function composeCloudCiArgs(profile: CloudCiProfile, grant: CloudCiGrant): ComposedCloudCi {
  if (profile.command === null || profile.command.trim() === '') {
    throw new Error(
      `No CI command is configured in ${CLOUD_CI_PROFILE_REL}. Set "command" in ${CLOUD_CI_PROFILE_REL} or add a CI workflow, then run again.`,
    )
  }

  const vendor = parseTargetVendor(grant.target)
  if (vendor === 'modal') {
    if (typeof grant.capUsd !== 'number' || !Number.isFinite(grant.capUsd) || grant.capUsd <= 0) {
      throw new Error('Modal target requires a positive capUsd in the grant.')
    }
  } else if (grant.capUsd !== undefined) {
    throw new Error(`${vendor === 'vast' ? 'Vast.ai' : 'A saved box'} target does not accept capUsd.`)
  }
  if (grant.maxNetworkUsd !== undefined) {
    if (vendor !== 'vast') throw new Error('--max-network-usd applies only to --target vast.')
    if (!Number.isFinite(grant.maxNetworkUsd) || grant.maxNetworkUsd <= 0 || grant.maxNetworkUsd > 10_000) {
      throw new Error('Grant maxNetworkUsd must be a positive dollar amount up to $10,000.')
    }
  }

  if (!Number.isInteger(grant.maxShards) || grant.maxShards < 1 || grant.maxShards > MAX_SHARDS) {
    throw new Error(`Grant maxShards must be an integer between 1 and ${MAX_SHARDS}.`)
  }
  if (!Number.isInteger(grant.maxSeconds) || grant.maxSeconds < 1) {
    throw new Error('Grant maxSeconds must be a positive integer.')
  }

  const commandUsesIndex =
    /\bCI_SHARD_INDEX\b/.test(profile.command) ||
    Object.values(profile.env).some(v => /\bCI_SHARD_INDEX\b/.test(v))
  const commandUsesTotal =
    /\bCI_SHARD_TOTAL\b/.test(profile.command) ||
    Object.values(profile.env).some(v => /\bCI_SHARD_TOTAL\b/.test(v))

  const desiredShards = profile.shards?.total ?? 1
  if (!Number.isInteger(desiredShards) || desiredShards < 1 || desiredShards > MAX_SHARDS) {
    throw new Error(`Profile shards.total must be between 1 and ${MAX_SHARDS} in ${CLOUD_CI_PROFILE_REL}.`)
  }

  let shards = desiredShards
  if (desiredShards > grant.maxShards) {
    if (commandUsesTotal) {
      shards = grant.maxShards
    } else {
      throw new Error(
        `Profile requests ${desiredShards} shards, exceeding the granted limit of ${grant.maxShards}, and the command does not reference CI_SHARD_TOTAL.`,
      )
    }
  }

  if (shards > 1 && !commandUsesIndex) {
    throw new Error(
      `Cannot run ${shards} shards because the CI command does not use CI_SHARD_INDEX; every shard would run the full suite. Set shards to null or map the shard flag onto CI_SHARD_INDEX and CI_SHARD_TOTAL in ${CLOUD_CI_PROFILE_REL}.`,
    )
  }

  const parallel = Math.min(shards, profile.shards?.parallel ?? Math.min(4, shards))
  const maxSeconds = Math.min(profile.limits.maxSeconds, grant.maxSeconds)

  const args: string[] = ['--target', grant.target]
  if (vendor === 'modal' && grant.capUsd !== undefined) {
    args.push('--cap-usd', String(grant.capUsd))
  }
  if (vendor === 'vast' && grant.maxNetworkUsd !== undefined) {
    args.push('--max-network-usd', String(grant.maxNetworkUsd))
  }
  args.push('--shards', String(shards), '--parallel', String(parallel), '--max-seconds', String(maxSeconds))
  if (profile.runtime?.kind === 'image') {
    if (!IMAGE_NAME_RE.test(profile.runtime.image)) {
      throw new Error(`Invalid container image "${profile.runtime.image}" in ${CLOUD_CI_PROFILE_REL}.`)
    }
    args.push('--image', profile.runtime.image)
  } else if (profile.runtime?.kind === 'bare-ssh' || profile.runtime === null) {
    args.push('--runtime', 'bare-ssh')
  }

  const staticEnvLines: string[] = []
  const allEnvLines: string[] = []
  for (const [key, value] of Object.entries(profile.env)) {
    if (/\$\{\{/.test(value)) {
      throw new Error(
        `Untranslated GitHub Actions expression in env.${key} ("${value}"). Edit ${CLOUD_CI_PROFILE_REL} before starting cloud CI.`,
      )
    }
    const line = formatEnvExport(key, value)
    allEnvLines.push(line)
    if (!/\bCI_SHARD_(?:INDEX|TOTAL)\b/.test(value)) staticEnvLines.push(line)
  }
  const checkUntranslated = (field: string, line: string): void => {
    if (/\$\{\{/.test(line)) {
      throw new Error(
        `Untranslated GitHub Actions expression in ${field} ("${line}"). Edit ${CLOUD_CI_PROFILE_REL} before starting cloud CI.`,
      )
    }
  }
  const setupLines: string[] = []
  for (const line of profile.setup) {
    if (line.trim() !== '') {
      checkUntranslated('setup', line)
      setupLines.push(line)
    }
  }
  for (const line of profile.build) {
    if (line.trim() !== '') {
      checkUntranslated('build', line)
      setupLines.push(line)
    }
  }
  checkUntranslated('command', profile.command)
  if (setupLines.length > 0) {
    args.push('--setup', [...staticEnvLines, ...setupLines].join('\n'))
  }
  args.push('--', 'sh', '-ec', [...allEnvLines, profile.command].join('\n'))
  return { args, shards, parallel, maxSeconds }
}

const FAILING_TEST_PATTERNS: Array<{ re: RegExp; group: number }> = [
  { re: /^──\s+(\S+\.(?:ts|tsx|js|mjs|py|sh))\s+.*rc=[1-9]\d*/, group: 1 },
  { re: /^FAIL\s+([^\s(]+(?:\s+[^\s(]+)?)/, group: 1 },
  { re: /^FAILED\s+([^\s-]+(?:::[^\s-]+)?)/, group: 1 },
  { re: /^---\s+FAIL:\s+(\S+)/, group: 1 },
  { re: /^test\s+(\S+)\s+\.\.\.\s+FAILED\b/, group: 1 },
  { re: /^\s*\[FAIL\]\s+(.+?)(?:\s+—\s+.*)?$/, group: 1 },
  { re: /^\s*[✕×✗]\s+(.+?)(?:\s+\(\d+\s*m?s\))?$/, group: 1 },
  { re: /^not ok\s+\d+\s+[-–]?\s*(.+)$/, group: 1 },
]

function extractFailingTestName(line: string): string | null {
  for (const pattern of FAILING_TEST_PATTERNS) {
    const match = pattern.re.exec(line)
    if (match?.[pattern.group]) {
      const name = match[pattern.group]!.trim()
      if (name !== '') return name.length > 100 ? name.slice(0, 99) + '…' : name
    }
  }
  return null
}

function formatSeconds(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0s'
  if (ms < 1000) return `${Math.round(ms)}ms`
  return formatSecondsShort(ms)
}

function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00'
  if (usd < 0.005) return '<$0.01'
  return `$${usd.toFixed(2)}`
}

function clipLine(line: string, maxChars: number): string {
  return line.length <= maxChars ? line : line.slice(0, maxChars - 1) + '…'
}

export function summarizeCloudCiRun(rows: readonly Record<string, unknown>[], logPath: string): string {
  let runnerId: string | null = null
  let pricePerHour = 0
  let totalShards = 0
  let finishedReason = 'completed'
  let elapsedMs = 0
  let estimatedComputeUsd = 0
  let hasFinished = false
  let detachedWords: string | null = null

  type ShardAcc = {
    code: number | null
    wallMs: number
    failedTests: string[]
    tail: string[]
  }
  const shards = new Map<number, ShardAcc>()
  const buildTail: string[] = []
  const setupTail: string[] = []
  let setupCode: number | null = null
  let setupWallMs = 0
  const shardOf = (index: number): ShardAcc => {
    let acc = shards.get(index)
    if (!acc) {
      acc = { code: null, wallMs: 0, failedTests: [], tail: [] }
      shards.set(index, acc)
    }
    return acc
  }

  const pushTail = (buf: string[], text: string, failedTests?: string[]): void => {
    const clean = stripTerminalControls(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    for (const raw of clean.split('\n')) {
      const line = raw.trimEnd()
      if (line.trim() === '') continue
      if (failedTests) {
        const name = extractFailingTestName(line.trim())
        if (name !== null && !failedTests.includes(name) && failedTests.length < 8) {
          failedTests.push(name)
        }
      }
      buf.push(clipLine(line, 160))
      if (buf.length > MAX_SHARD_BUFFER_LINES) buf.shift()
    }
  }

  for (const row of rows) {
    if (typeof row['runner'] === 'string' && runnerId === null) runnerId = row['runner']
    const type = row['type']
    if (type === 'lease') {
      if (typeof row['pricePerHour'] === 'number' && Number.isFinite(row['pricePerHour'])) {
        pricePerHour = row['pricePerHour']
      }
    } else if (type === 'runtime') {
      if (typeof row['shards'] === 'number' && Number.isInteger(row['shards']) && row['shards'] > 0) {
        totalShards = row['shards']
      }
    } else if (type === 'start') {
      if (typeof row['shard'] === 'number' && Number.isInteger(row['shard'])) {
        shardOf(row['shard'])
      }
    } else if (type === 'build') {
      if (typeof row['text'] === 'string') pushTail(buildTail, row['text'])
    } else if (type === 'setup') {
      if (typeof row['text'] === 'string') pushTail(setupTail, row['text'])
    } else if (type === 'setup-verdict') {
      setupCode = typeof row['code'] === 'number' ? row['code'] : 1
      setupWallMs = typeof row['wallMs'] === 'number' ? row['wallMs'] : 0
    } else if (type === 'log') {
      if (typeof row['shard'] === 'number' && Number.isInteger(row['shard']) && typeof row['text'] === 'string') {
        const acc = shardOf(row['shard'])
        pushTail(acc.tail, row['text'], acc.failedTests)
      }
    } else if (type === 'verdict') {
      if (typeof row['shard'] === 'number' && Number.isInteger(row['shard'])) {
        const acc = shardOf(row['shard'])
        acc.code = typeof row['code'] === 'number' ? row['code'] : 1
        acc.wallMs = typeof row['wallMs'] === 'number' ? row['wallMs'] : 0
      }
    } else if (type === 'detached') {
      finishedReason = 'detached'
      if (typeof row['words'] === 'string') detachedWords = clipLine(stripTerminalControls(row['words']).replace(/\s+/g, ' ').trim(), 400)
    } else if (type === 'finished') {
      hasFinished = true
      if (typeof row['reason'] === 'string') finishedReason = row['reason']
      if (typeof row['elapsedMs'] === 'number') elapsedMs = row['elapsedMs']
      if (typeof row['estimatedComputeUsd'] === 'number') estimatedComputeUsd = row['estimatedComputeUsd']
    }
  }

  const orderedIndices = [...shards.keys()].sort((a, b) => a - b)
  const effectiveTotal = Math.max(totalShards, orderedIndices.length)
  const stoppedByOperator = hasFinished && finishedReason === 'operator'
  const detached = hasFinished ? null : detachedWords
  const cutShort = stoppedByOperator || detached !== null
  const failedIndices = orderedIndices.filter(idx => {
    const acc = shards.get(idx)!
    return acc.code !== 0 && !(cutShort && acc.code === null)
  })
  const allPassed =
    hasFinished &&
    finishedReason === 'completed' &&
    orderedIndices.length > 0 &&
    orderedIndices.every(idx => shards.get(idx)!.code === 0)

  const headerParts = [
    `CI ${allPassed ? 'passed' : stoppedByOperator ? 'stopped' : detached !== null ? 'not followed to its end' : 'failed'}`,
    `(${[runnerId ?? 'runner', formatSeconds(elapsedMs), formatUsd(estimatedComputeUsd)].join(', ')})`,
    `· log: ${logPath}`,
  ]
  const lines: string[] = [headerParts.join(' ')]
  if (detached !== null) lines.push(detached)

  const fixedLines = lines.length + orderedIndices.length
  const detailBudget = Math.max(0, MAX_SUMMARY_LINES - fixedLines)
  const perFailedBudget =
    failedIndices.length > 0
      ? Math.min(MAX_TAIL_LINES_PER_FAILED_SHARD + 1, Math.max(2, Math.floor(detailBudget / failedIndices.length)))
      : 0

  for (const idx of orderedIndices) {
    const acc = shards.get(idx)!
    const passed = acc.code === 0
    const shardUsd = pricePerHour > 0 ? (acc.wallMs / 3_600_000) * pricePerHour : 0
    const verdictWord = acc.code === null ? `incomplete (${finishedReason})` : passed ? 'pass (exit 0)' : `fail (exit ${acc.code})`
    lines.push(`shard ${idx + 1}/${effectiveTotal}: ${verdictWord}, ${formatSeconds(acc.wallMs)}, ${formatUsd(shardUsd)}`)

    if (!passed && !(cutShort && acc.code === null) && perFailedBudget > 0) {
      let used = 0
      if (acc.failedTests.length > 0 && used < perFailedBudget) {
        lines.push(`  failed: ${acc.failedTests.join(', ')}`)
        used++
      }
      const tailSlots = Math.max(0, perFailedBudget - used)
      if (tailSlots > 0 && acc.tail.length > 0) {
        const slice = acc.tail.slice(-tailSlots)
        for (const t of slice) lines.push(`  ${t}`)
      }
    }
  }

  if (orderedIndices.length === 0 && !stoppedByOperator && setupCode !== null && setupCode !== 0) {
    const slots = Math.max(1, MAX_SUMMARY_LINES - lines.length - 1)
    lines.push(`setup failed (exit ${setupCode}, ${formatSeconds(setupWallMs)}):`)
    for (const t of setupTail.slice(-slots)) lines.push(`  ${t}`)
  } else if (orderedIndices.length === 0 && !stoppedByOperator && buildTail.length > 0) {
    const slots = Math.max(1, MAX_SUMMARY_LINES - lines.length - 1)
    lines.push(`build failed (${finishedReason}):`)
    for (const t of buildTail.slice(-slots)) lines.push(`  ${t}`)
  }

  const boundedLines = lines.slice(0, MAX_SUMMARY_LINES)
  let text = boundedLines.join('\n')
  if (text.length > MAX_SUMMARY_CHARS) {
    const preservedHeaderAndShards = boundedLines.filter(line => !line.startsWith('  '))
    const base = preservedHeaderAndShards.join('\n')
    if (base.length >= MAX_SUMMARY_CHARS) {
      text = base.slice(0, MAX_SUMMARY_CHARS - 1) + '…'
    } else {
      const kept: string[] = []
      let len = 0
      for (const line of boundedLines) {
        const nextLen = len + (kept.length > 0 ? 1 : 0) + line.length
        if (nextLen > MAX_SUMMARY_CHARS - 12 && line.startsWith('  ')) continue
        if (nextLen > MAX_SUMMARY_CHARS - 1) break
        kept.push(line)
        len = nextLen
      }
      text = kept.join('\n')
    }
  }
  return text
}

const PROFILE_USAGE = 'Usage: mercury cloud profile [--save] [--regenerate] [--json]'

export async function cloudProfileCommand(
  args: string[],
  io: { cwd: string; print(text: string): void; json?: boolean },
): Promise<number> {
  let save = false
  let regenerate = false
  let json = io.json === true

  for (let i = 0; i < args.length; i++) {
    const token = args[i]!
    if (token === '--save') save = true
    else if (token === '--regenerate') regenerate = true
    else if (token === '--json') json = true
    else if (token === '--help' || token === '-h') {
      io.print(PROFILE_USAGE)
      return 0
    } else {
      io.print(`Unknown option "${token}".\n${PROFILE_USAGE}`)
      return 1
    }
  }

  try {
    const result = await prepareProjectCiSkill(io.cwd, { save, regenerate })
    if (json) {
      io.print(
        machineJsonText({
          status: result.status,
          needsApproval: result.needsApproval,
          path: result.path,
          digest: result.digest,
          summary: result.summary,
          hasCommand: result.hasCommand,
          sourcesRead: result.sourcesRead,
          changedSources: result.changedSources,
          skillText: result.skillText,
          skillTokens: result.skillTokens,
          profile: result.profile,
        }),
      )
      return 0
    }

    io.print(result.summary)
    io.print(`status: ${result.status} · file: ${result.path}${save ? ' (saved)' : ''}`)
    if (result.profile.unknown.length > 0) {
      for (const note of result.profile.unknown) io.print(`note: ${note}`)
    }
    io.print(serializeProfile(result.profile).trimEnd())
    return 0
  } catch (error) {
    io.print(error instanceof Error ? error.message : String(error))
    return 1
  }
}
