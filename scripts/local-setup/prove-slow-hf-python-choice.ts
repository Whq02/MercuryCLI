import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { builtDist } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { skipProof } from '../lib/captureDriver.ts'
import { hfVenvSteps } from '../../src/models/hosting/bank.ts'

const windows = process.platform === 'win32'
const PYTHON_NAMES = windows ? ['python', 'python3', 'py'] : ['python3']
if (!PYTHON_NAMES.some(name => spawnSync(name, ['-I', '-c', 'import ensurepip, venv'], { timeout: 30_000, windowsHide: true }).status === 0)) {
  skipProof('hf-python-choice', `no ${PYTHON_NAMES.join(', ')} on this host's PATH can make a virtual environment with pip`)
}

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')
const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64')
const rev = '3333333333333333333333333333333333333333'
const work = realpathSync(mkdtempSync(join(tmpdir(), 'prove-hf-python-')))
const config = join(work, 'config')
const repoDir = join(work, 'repo')
const bankDir = join(work, 'bank')
const wheels = join(work, 'wheels')
const scratchTemp = join(work, 'tmp')
const notPython = join(work, 'not-a-python')
const noVenv = join(work, 'no-venv')
const NOT_A_PYTHON_WORDS = windows ? 'Python was not found; run without arguments to install from the Microsoft Store, or disable this shortcut from Settings ^> Manage App Execution Aliases.' : 'pyenv: python3: command not found'
const NO_VENV_WORDS = 'Error: the stand-in Python cannot make an environment'
const standIn = (dir: string): string => join(dir, windows ? 'python.cmd' : 'python3')
const asked = (dir: string): string[] => (existsSync(join(dir, 'asked.log')) ? readFileSync(join(dir, 'asked.log'), 'utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean) : [])
const venvOf = (home: string): string => join(home, '.local', 'share', 'mercury-host', 'hf')
const sameDir = (a: string, b: string): boolean => (windows ? a.toLowerCase() === b.toLowerCase() : a === b)

const STAND_IN_HF = `import os, sys


def main():
    args = sys.argv[1:]
    local = args[args.index('--local-dir') + 1]
    wanted = [args[at + 1] for at, arg in enumerate(args) if arg == '--include']
    sys.stderr.write('Fetching %d files\\n' % len(wanted))
    for name in wanted:
        target = os.path.join(local, *name.split('/'))
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, 'wb') as out:
            out.write(('stub-bytes-' + name).encode())
    return 0
`

function standInWheel(version: string): void {
  const info = `huggingface_hub-${version}.dist-info`
  const files: Array<[string, string]> = [
    ['huggingface_hub/__init__.py', ''],
    ['huggingface_hub/stand_in.py', STAND_IN_HF],
    [`${info}/METADATA`, `Metadata-Version: 2.1\nName: huggingface_hub\nVersion: ${version}\n`],
    [`${info}/WHEEL`, 'Wheel-Version: 1.0\nGenerator: prove-slow-hf-python-choice\nRoot-Is-Purelib: true\nTag: py3-none-any\n'],
    [`${info}/entry_points.txt`, '[console_scripts]\nhf = huggingface_hub.stand_in:main\n'],
  ]
  const record = files.map(([path, text]) => `${path},sha256=${createHash('sha256').update(text).digest('base64url')},${Buffer.byteLength(text)}`).concat(`${info}/RECORD,,`).join('\n') + '\n'
  const entries = [...files, [`${info}/RECORD`, record] as [string, string]].map(([path, text]) => [path, strToU8(text)] as const)
  writeFileSync(join(wheels, `huggingface_hub-${version}-py3-none-any.whl`), zipSync(Object.fromEntries(entries)))
}

function writeStandIns(): void {
  for (const dir of [notPython, noVenv]) mkdirSync(dir, { recursive: true })
  const notLog = join(notPython, 'asked.log')
  const noLog = join(noVenv, 'asked.log')
  if (windows) {
    writeFileSync(standIn(notPython), ['@echo off', `>>"${notLog}" echo %2`, `>&2 echo ${NOT_A_PYTHON_WORDS}`, 'exit /b 9009', ''].join('\r\n'))
    writeFileSync(standIn(noVenv), ['@echo off', `>>"${noLog}" echo %2`, 'if "%2"=="-m" goto venv', `echo ${b64(standIn(noVenv))} ${b64(standIn(noVenv))}`, 'exit /b 0', ':venv', `>&2 echo ${NO_VENV_WORDS}`, 'exit /b 1', ''].join('\r\n'))
    return
  }
  writeFileSync(standIn(notPython), `#!/bin/sh\nprintf '%s\\n' "$2" >> '${notLog}'\nprintf '%s\\n' '${NOT_A_PYTHON_WORDS}' >&2\nexit 127\n`)
  writeFileSync(standIn(noVenv), `#!/bin/sh\nprintf '%s\\n' "$2" >> '${noLog}'\nif [ "$2" = "-m" ]; then printf '%s\\n' '${NO_VENV_WORDS}' >&2; exit 1; fi\nprintf '%s|%s\\n' "$0" "$0"\n`)
  for (const dir of [notPython, noVenv]) chmodSync(standIn(dir), 0o755)
}

const OVERRIDDEN = ['PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TMPDIR', 'TEMP', 'TMP']
function envFor(home: string, path: string[]): Record<string, string> {
  const kept = Object.entries(process.env).filter((entry): entry is [string, string] => {
    const name = entry[0].toUpperCase()
    return entry[1] !== undefined && !OVERRIDDEN.includes(name) && !/^(PIP_|PYTHON|CONDA_)/.test(name) && !['VIRTUAL_ENV', 'MERCURY_HOME', 'MERCURY_DIST', 'MERCURY_CONFIG_DIR'].includes(name)
  })
  return {
    ...Object.fromEntries(kept),
    PATH: path.join(delimiter),
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    TMPDIR: scratchTemp,
    TEMP: scratchTemp,
    TMP: scratchTemp,
    MERCURY_CONFIG_DIR: config,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    PIP_NO_INDEX: '1',
    PIP_FIND_LINKS: wheels,
    PIP_NO_CACHE_DIR: '1',
    PIP_DISABLE_PIP_VERSION_CHECK: '1',
    PIP_CONFIG_FILE: windows ? 'nul' : '/dev/null',
  }
}

interface Pulled { code: number | null; out: string; entry: Record<string, unknown> | undefined; modelDir: string; files: string[] }
async function pull(id: string, home: string, path: string[]): Promise<Pulled> {
  const model = `proof/${id}`
  const files = [`${id}-Q4_K_M.gguf`, 'mmproj-F16.gguf']
  const manifest = files.map(file => ({ path: file, size: Buffer.byteLength('stub-bytes-' + file), sha256: sha256('stub-bytes-' + file) }))
  const recipe = {
    id: `choice-${id}`,
    label: `Choice ${id} · Q4_K_M`,
    model,
    gpu: 'RTX 4090',
    count: 1,
    vramGb: 24,
    diskGb: 30,
    weightsGb: manifest.reduce((sum, file) => sum + file.size, 0) / 1e9,
    engine: 'llamacpp',
    image: 'ghcr.io/proof/llamacpp:latest',
    cuda: '13.0',
    flags: [],
    source: `https://huggingface.co/${model}`,
    verification: 'documented · proof',
    verified: { by: 'documented', on: '2026-12-09', source: `https://huggingface.co/${model}` },
    weightFile: files[0],
    mmproj: files[1],
    weightManifest: { model, include: '', revision: rev, files: manifest },
  }
  const now = Date.now()
  const generation = `gen-${id}`
  mkdirSync(home, { recursive: true })
  writeFileSync(join(config, 'host', 'pods', `${id}.json`), JSON.stringify({
    vendor: 'runpod',
    id,
    name: `bank-${id}`,
    recipe: recipe.id,
    recipeRow: recipe,
    price: 0,
    startedAt: new Date(now).toISOString(),
    status: 'RUNNING',
    workspace: repoDir,
    jobKind: 'bank',
    bankFolder: bankDir,
    generation,
    jobState: 'queued',
    jobStartedAt: now,
    advancedAt: now,
    step: 'queued',
    log: join(config, 'host', 'logs', `${id}.log`),
    steps: [{ step: 'queued', at: now }],
  }))
  const child = spawn(nodeBinPath(), [builtDist(), '--mercury-host-job', id, generation], { cwd: repoDir, env: envFor(home, path), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let out = ''
  child.stdout.on('data', data => { out += String(data) })
  child.stderr.on('data', data => { out += String(data) })
  const code = await new Promise<number | null>(resolve => {
    const timer = setTimeout(() => { child.kill(); resolve(null) }, 240_000)
    child.once('close', exit => { clearTimeout(timer); resolve(exit) })
  })
  const registry = join(config, 'host', 'bank.json')
  const models = existsSync(registry) ? (JSON.parse(readFileSync(registry, 'utf8')) as { models?: Record<string, Record<string, unknown>> }).models ?? {} : {}
  const modelDir = join(bankDir, model.replaceAll('/', '--'))
  return { code, out, entry: Object.values(models).find(row => row.path === modelDir), modelDir, files }
}

const banked = (pulled: Pulled): boolean => pulled.code === 0 && pulled.entry !== undefined && !pulled.entry.error && Boolean(pulled.entry.verifiedAt)
  && existsSync(join(pulled.modelDir, 'SHA256SUMS')) && pulled.files.every(file => existsSync(join(pulled.modelDir, file)) && readFileSync(join(pulled.modelDir, file), 'utf8') === 'stub-bytes-' + file)
const pulledWords = (pulled: Pulled): unknown => ({ code: pulled.code, entry: pulled.entry, out: pulled.out.slice(-600) })
const venvHome = (home: string): string | undefined => {
  const cfg = join(venvOf(home), 'pyvenv.cfg')
  return existsSync(cfg) ? /^home\s*=\s*(.+?)\s*$/m.exec(readFileSync(cfg, 'utf8'))?.[1] : undefined
}

try {
  for (const dir of [config, repoDir, bankDir, wheels, scratchTemp, join(config, 'host', 'pods'), join(config, 'host', 'logs')]) mkdirSync(dir, { recursive: true })
  seedFirstRun(config, [repoDir])
  writeStandIns()
  for (const version of ['2.2.0', '1.8.0']) standInWheel(version)
  const hostPath = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const home = join(work, 'home')

  const first = await pull('first', home, [notPython, noVenv, ...hostPath])
  check('a pull whose first two Pythons on PATH are not a Python and a Python that cannot make an environment is banked whole', banked(first), pulledWords(first))
  const made = venvHome(home)
  check('its environment is made by a Python further along PATH, not by either stand-in', made !== undefined && !sameDir(made, notPython) && !sameDir(made, noVenv), { made })
  check('the one that is not a Python is asked once, to say where it lives, and never to make the environment', JSON.stringify(asked(notPython)) === JSON.stringify(['-c']), asked(notPython))
  check('the Python that cannot make an environment is asked where it lives and then to make it, once each', JSON.stringify(asked(noVenv)) === JSON.stringify(['-c', '-m']), asked(noVenv))

  const cfg = join(venvOf(home), 'pyvenv.cfg')
  const before = existsSync(cfg) ? { bytes: readFileSync(cfg, 'utf8'), at: statSync(cfg).mtimeMs } : undefined
  const second = await pull('second', home, [notPython, noVenv, ...hostPath])
  check('the next pull is banked whole', banked(second), pulledWords(second))
  const after = existsSync(cfg) ? { bytes: readFileSync(cfg, 'utf8'), at: statSync(cfg).mtimeMs } : undefined
  check('it keeps the environment that works: no Python is asked again and the environment is not made again', before !== undefined && JSON.stringify(before) === JSON.stringify(after) && asked(notPython).length === 1 && asked(noVenv).length === 2, { before, after, notPython: asked(notPython), noVenv: asked(noVenv) })

  const failedWords = `${standIn(noVenv)} -I -m venv failed:`
  if (windows) {
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    const shells = [join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0'), join(systemRoot, 'System32')]
    const none = await pull('none-makes', join(work, 'home-none-makes'), [notPython, noVenv, ...shells])
    const said = String(none.entry?.error ?? '')
    check('where no Python on PATH can make the environment the pull stops there, and its words name the Python, the step and what that Python said', none.entry !== undefined && said.includes(failedWords) && said.includes(NO_VENV_WORDS) && said.includes('needs a Python that can make a virtual environment, and -m venv failed with every Python on PATH') && venvHome(join(work, 'home-none-makes')) === undefined, pulledWords(none))
    const absent = await pull('none-answers', join(work, 'home-none-answers'), [notPython, ...shells])
    check('where nothing on PATH answers as a Python the pull says that none was found', String(absent.entry?.error ?? '').includes('needs Python to make its environment, and none was found on PATH (python, python3 or py)'), pulledWords(absent))
  } else {
    const tools = join(work, 'tools')
    mkdirSync(tools)
    for (const tool of ['mkdir', 'tail']) symlinkSync(Bun.which(tool)!, join(tools, tool))
    const own = join(work, 'steps')
    const steps = (path: string[]): ReturnType<typeof spawnSync> => spawnSync('/bin/sh', ['-c', 'set -eu\n' + hfVenvSteps(own, join(own, 'hf')).join('\n')], { encoding: 'utf8', timeout: 60_000, env: { PATH: path.join(delimiter) } })
    const none = steps([notPython, noVenv, tools])
    const said = String(none.stderr)
    check('where no python3 on PATH can make the environment the steps stop there, and their words name the Python, the step and what that Python said (the steps themselves: this system\'s runner adds /opt/homebrew/bin and /usr/local/bin to PATH)', none.status === 1 && said.includes(`${failedWords}\n${NO_VENV_WORDS}\n`) && said.trimEnd().endsWith(`-m venv failed with every python3 on PATH: ${standIn(noVenv)}`), { status: none.status, said: said.slice(-600) })
    const absent = steps([notPython, tools])
    check('where nothing on PATH answers as python3 the steps say that none was found', absent.status === 1 && String(absent.stderr).includes('needs python3 to make its environment, and none was found on PATH'), { status: absent.status, said: String(absent.stderr).slice(-600) })
  }
} finally {
  removeScratch(work)
}

console.log(failures === 0 ? '✅ hf python choice: the downloader passes over what is not a Python and a Python that cannot make its environment, keeps one that works, and says why when none can' : `❌ hf python choice: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
