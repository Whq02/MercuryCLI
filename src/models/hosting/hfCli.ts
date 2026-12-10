import { join } from 'node:path'

export const HF_HUB_VERSION = '2.2.0'
export const HF_HUB_PY39_VERSION = '1.8.0'
export const HF_HUB_PIP_SPECS: readonly string[] = [
  'huggingface_hub==' + HF_HUB_VERSION + '; python_version >= "3.10"',
  'huggingface_hub==' + HF_HUB_PY39_VERSION + '; python_version < "3.10"',
]

const sh = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'"
const ps = (value: string): string => "'" + value.replaceAll("'", "''") + "'"
const versionCheckPy =
  'import importlib.metadata, sys; want = ' +
  JSON.stringify(HF_HUB_VERSION) +
  ' if sys.version_info >= (3, 10) else ' +
  JSON.stringify(HF_HUB_PY39_VERSION) +
  '; sys.exit(0 if importlib.metadata.version("huggingface_hub") == want else 1)'

export interface HfDownloadArgsOptions {
  model: string
  revision?: string
  include?: readonly string[]
  localDir?: string
}

export function hfDownloadArgs(options: HfDownloadArgsOptions): string[] {
  const include = options.include ?? []
  return [
    options.model,
    ...(options.revision ? ['--revision', options.revision] : []),
    ...include.flatMap(pattern => ['--include', pattern]),
    ...(options.localDir ? ['--local-dir', options.localDir] : []),
  ]
}

export function hfHubPipInstallArgsSh(): string {
  return ['install', '--disable-pip-version-check', '--no-input', ...HF_HUB_PIP_SPECS].map(sh).join(' ')
}

export function hfVenvInstallSh(venv: string): string {
  const py = sh(venv + '/bin/python')
  const pip = sh(venv + '/bin/pip')
  return 'if ! ' + py + ' -c ' + sh(versionCheckPy) + ' >/dev/null 2>&1; then ' + pip + ' ' + hfHubPipInstallArgsSh() + '; fi'
}

export function hfVenvInstallPs(venv: string): string {
  const py = ps(join(venv, 'Scripts', 'python.exe'))
  const pip = ps(join(venv, 'Scripts', 'pip.exe'))
  const specs = HF_HUB_PIP_SPECS.map(ps).join(' ')
  return [
    '& ' + py + ' -c ' + ps(versionCheckPy) + ' 2>$null',
    'if ($LASTEXITCODE -ne 0) {',
    '  & ' + pip + ' install --disable-pip-version-check --no-input ' + specs,
    '  if ($LASTEXITCODE -ne 0) { throw "pip install failed" }',
    '}',
  ].join('\n')
}
