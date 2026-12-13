import { spawnSync } from 'node:child_process'
import { rmSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

export const POWERSHELLS = ['pwsh', 'powershell']

const SAY_FAILURE = [
  '} catch {',
  '  $words = [Text.Encoding]::UTF8.GetBytes($_.Exception.Message)',
  '  [Console]::OpenStandardError().Write($words, 0, $words.Length)',
  '  exit 1',
  '}',
]

const ZIP_FOLDER = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  'try {',
  '  Add-Type -AssemblyName System.IO.Compression',
  '  $folder = Get-Item -LiteralPath $env:MERCURY_ZIP_FOLDER',
  "  $cut = $folder.Parent.FullName.TrimEnd('\\').Length + 1",
  '  $earliest = [datetime]::new(1980, 1, 1)',
  "  $zip = [IO.Compression.ZipArchive]::new([IO.File]::Open($env:MERCURY_ZIP_ARCHIVE, 'Create'), 'Create')",
  '  try {',
  '    foreach ($item in Get-ChildItem -LiteralPath $folder.FullName -Recurse -Force) {',
  "      $name = $item.FullName.Substring($cut).Replace('\\', '/')",
  '      if ($item -is [IO.DirectoryInfo]) {',
  "        if ($item.GetFiles().Count -eq 0) { $null = $zip.CreateEntry($name + '/') }",
  '        continue',
  '      }',
  "      $entry = $zip.CreateEntry($name, 'Optimal')",
  '      $date = $item.LastWriteTime',
  '      if ($date -lt $earliest) { $date = $earliest }',
  '      $entry.LastWriteTime = $date',
  '      $from = $item.OpenRead()',
  '      $to = $entry.Open()',
  '      try { $from.CopyTo($to) } finally { $to.Dispose(); $from.Dispose() }',
  '    }',
  '  } finally { $zip.Dispose() }',
  ...SAY_FAILURE,
].join('\n')

const EXPAND_ARCHIVE = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  'try {',
  '  Expand-Archive -LiteralPath $env:MERCURY_ZIP_ARCHIVE -DestinationPath $env:MERCURY_ZIP_DESTINATION -Force',
  ...SAY_FAILURE,
].join('\n')

const runScript = (powershell, script, handed, timeout) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PSMODULEPATH'))
  const ran = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', env: { ...env, ...handed }, timeout, windowsHide: true })
  if (ran.error) return ran.error.message
  if (ran.status !== 0) return ran.stderr.trim() || ran.stdout.trim() || `${powershell} ended with exit code ${ran.status}`
  return null
}

export const startsPowerShell = powershell => runScript(powershell, '$PSVersionTable.PSVersion.Major', {}, 30_000) === null

export function zipFolder(powershell, folder, archive) {
  const failed = runScript(powershell, ZIP_FOLDER, { MERCURY_ZIP_FOLDER: resolve(folder), MERCURY_ZIP_ARCHIVE: resolve(archive) })
  const left = statSync(archive, { throwIfNoEntry: false })?.isFile() === true
  if (failed === null && left) return null
  if (left) rmSync(archive)
  return failed ?? `${powershell} ended with exit code 0 and left no ${archive}`
}

export const expandArchive = (powershell, archive, destination) =>
  runScript(powershell, EXPAND_ARCHIVE, { MERCURY_ZIP_ARCHIVE: resolve(archive), MERCURY_ZIP_DESTINATION: resolve(destination) })
