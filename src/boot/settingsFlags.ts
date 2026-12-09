import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { logError } from '../platform/logs/errorLog.js'
import { parseSettingSourcesFlag } from '../platform/settings/settingSources.js'
import { resetSettingsCache } from '../platform/settings/settingsCache.js'
import { failCli } from './main/cli.js'
import { setAllowedSettingSources, setFlagSettingsInline, setFlagSettingsPath } from './process-state/processState.js'
import { readSessionOption } from './sessionArgs.js'

const SETTINGS_FLAGS = ['--config', '--config-layers']

export function takeSettingsFlags(args: readonly string[]): string[] {
  const settingsValue = readSessionOption(args, '--config').value
  if (settingsValue !== undefined) {
    const value = settingsValue
    if (value && value.length > 0) {
      const trimmed = value.trim()
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        let parsed: Record<string, unknown>
        try {
          parsed = JSON.parse(trimmed) as Record<string, unknown>
        } catch {
          failCli('The JSON supplied to --config is invalid.')
        }
        const serialized = JSON.stringify(parsed).replace(
          /[\u007f-\u009f]/g,
          ch => `\\u${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`,
        )
        const hash = createHash('sha256').update(serialized).digest('hex').slice(0, 16)
        const settingsPath = join(tmpdir(), `mercury-settings-${hash}.json`)
        writeFileSync(settingsPath, serialized)
        setFlagSettingsInline(parsed)
        setFlagSettingsPath(settingsPath)
        resetSettingsCache()
      } else {
        try {
          const resolved = resolve(value)
          if (!existsSync(resolved)) {
            failCli(`Settings file not found: ${resolved}`)
          }
          readFileSync(resolved, 'utf8')
          setFlagSettingsPath(resolved)
          resetSettingsCache()
        } catch (error) {
          if (error instanceof Error && error.message.startsWith('Settings file not found')) throw error
          logError(error)
          failCli(`Failed while processing --config: ${error instanceof Error ? error.message : String(error)}`, 1)
        }
      }
    }
  }
  const sources = readSessionOption(args, '--config-layers')
  if (sources.present) {
    try {
      setAllowedSettingSources(parseSettingSourcesFlag(sources.value ?? ''))
      resetSettingsCache()
    } catch (error) {
      logError(error)
      failCli(`Failed to process --config-layers: ${error instanceof Error ? error.message : String(error)}`, 1)
    }
  }
  const end = args.indexOf('--')
  const options = end < 0 ? args : args.slice(0, end)
  const rest: string[] = []
  for (let at = 0; at < options.length; at++) {
    const token = options[at]!
    if (!SETTINGS_FLAGS.includes(token.split('=', 1)[0]!)) rest.push(token)
    else if (!token.includes('=')) at++
  }
  return [...rest, ...args.slice(options.length)]
}
