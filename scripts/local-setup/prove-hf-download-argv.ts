import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'

if (process.platform === 'win32') {
  console.log('  [SKIP] hf download argv: POSIX shell stub proof runs on macOS/Linux')
  process.exit(0)
}

let failures = 0
const check = (label: string, ok: boolean, detail: unknown): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail).slice(0, 1500)}`}`)
}

function parseClickHfDownload(argv: string[]): { subcmd?: string; repoId?: string; revision?: string; localDir?: string; includes: string[]; positionals: string[] } {
  const includes: string[] = []
  const positionals: string[] = []
  let subcmd: string | undefined
  let repoId: string | undefined
  let revision: string | undefined
  let localDir: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (i === 0) { subcmd = arg; continue }
    if (arg === '--include') { includes.push(argv[++i] ?? ''); continue }
    if (arg === '--revision') { revision = argv[++i]; continue }
    if (arg === '--local-dir') { localDir = argv[++i]; continue }
    if (arg.startsWith('-')) continue
    if (repoId === undefined) repoId = arg
    else positionals.push(arg)
  }
  return { subcmd, repoId, revision, localDir, includes, positionals }
}

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex')
const rev = '2222222222222222222222222222222222222222'
const work = mkdtempSync(join(tmpdir(), 'prove-hf-argv-'))
const config = join(work, 'config')
const home = join(work, 'home')
const repoDir = join(work, 'repo')
const bankDir = join(work, 'bank')
const fakeBin = join(work, 'fake-bin')
const logFile = join(work, 'argv.jsonl')

try {
  for (const dir of [config, home, repoDir, bankDir, fakeBin, join(config, 'host', 'pods'), join(config, 'host', 'logs')]) {
    mkdirSync(dir, { recursive: true })
  }
  seedFirstRun(config, [repoDir])

  const node = nodeBinPath()
  const dist = builtDist()
  const recorder = join(work, 'record.mjs')
  writeFileSync(
    recorder,
    `import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const [kind, ...args] = process.argv.slice(2)
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ kind, args }) + '\\n')
if (kind === 'hf' && args[0] === 'download') {
  const dirIdx = args.indexOf('--local-dir')
  const outDir = dirIdx >= 0 ? args[dirIdx + 1] : undefined
  if (outDir) {
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--include' && args[i + 1]) {
        const dest = join(outDir, ...args[i + 1].split('/'))
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSync(dest, 'stub-bytes-' + args[i + 1])
        i++
      }
    }
  }
}
`,
  )

  const fakePython = join(fakeBin, 'python3')
  writeFileSync(
    fakePython,
    `#!/bin/sh
if [ "$1" = "-I" ] && [ "$2" = "-c" ]; then
  echo ${JSON.stringify(fakePython)}
  exit 0
fi
if [ "$1" = "-I" ] && [ "$2" = "-m" ] && [ "$3" = "venv" ]; then
  venv="$4"
  mkdir -p "$venv/bin"
  cat > "$venv/bin/python" <<'PY'
#!/bin/sh
exit 1
PY
  cat > "$venv/bin/pip" <<'PIP'
#!/bin/sh
exec ${JSON.stringify(node)} ${JSON.stringify(recorder)} pip "$@"
PIP
  cat > "$venv/bin/hf" <<'HF'
#!/bin/sh
exec ${JSON.stringify(node)} ${JSON.stringify(recorder)} hf "$@"
HF
  chmod +x "$venv/bin/python" "$venv/bin/pip" "$venv/bin/hf"
  exit 0
fi
exit 1
`,
  )
  chmodSync(fakePython, 0o755)

  const env: Record<string, string> = {
    PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
    HOME: home,
    TMPDIR: tmpdir(),
    MERCURY_CONFIG_DIR: config,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
  }

  const runCase = async (id: string, model: string, files: string[], opts: { weightFile: string; mmproj?: string }): Promise<{ pipCalls: string[][]; hfCalls: string[][] }> => {
    writeFileSync(logFile, '')
    const manifestFiles = files.map(path => {
      const buf = Buffer.from('stub-bytes-' + path)
      return { path, size: buf.length, sha256: sha256(buf) }
    })
    const totalBytes = manifestFiles.reduce((sum, f) => sum + f.size, 0)
    const recipe = {
      id: `argv-${id}`,
      label: `Argv ${id}`,
      model,
      gpu: 'RTX 4090',
      count: 1,
      vramGb: 24,
      diskGb: 30,
      weightsGb: totalBytes / 1e9,
      engine: 'llamacpp',
      image: 'ghcr.io/whq02/mercury-llamacpp:latest',
      cuda: '13.0',
      flags: [],
      source: `https://huggingface.co/${model}`,
      verification: 'documented · proof',
      verified: { by: 'documented', on: '2026-12-09', source: `https://huggingface.co/${model}` },
      weightFile: opts.weightFile,
      ...(opts.mmproj ? { mmproj: opts.mmproj } : {}),
      weightManifest: { model, include: '', revision: rev, files: manifestFiles },
    }
    const now = Date.now()
    const gen = `gen-${id}`
    writeFileSync(join(config, 'host', 'pods', `${id}.json`), JSON.stringify({
      vendor: 'runpod',
      id,
      name: `argv-${id}`,
      recipe: recipe.id,
      recipeRow: recipe,
      price: 0,
      startedAt: new Date(now).toISOString(),
      status: 'RUNNING',
      workspace: repoDir,
      jobKind: 'bank',
      bankFolder: bankDir,
      generation: gen,
      jobState: 'queued',
      jobStartedAt: now,
      advancedAt: now,
      step: 'queued',
      log: join(config, 'host', 'logs', `${id}.log`),
      steps: [{ step: 'queued', at: now }],
    }))
    const child = spawn(node, [dist, '--mercury-host-job', id, gen], { cwd: repoDir, env, stdio: ['ignore', 'pipe', 'pipe'] })
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => { child.kill('SIGTERM'); resolve() }, 30_000)
      child.once('close', () => { clearTimeout(timer); resolve() })
    })
    const rows = existsSync(logFile)
      ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind: string; args: string[] })
      : []
    return {
      pipCalls: rows.filter(r => r.kind === 'pip').map(r => r.args),
      hfCalls: rows.filter(r => r.kind === 'hf').map(r => r.args),
    }
  }

  const twoFiles = ['Qwen3.5-0.8B-Q4_K_M.gguf', 'mmproj-F16.gguf']
  const c1 = await runCase('two', 'proof/two-argv', twoFiles, { weightFile: twoFiles[0]!, mmproj: twoFiles[1] })
  const p1 = parseClickHfDownload(c1.hfCalls[0] ?? [])
  check(
    'two-file pull passes one --include per file with zero positional filenames',
    p1.subcmd === 'download' && p1.repoId === 'proof/two-argv' && p1.revision === rev && p1.positionals.length === 0 && JSON.stringify(p1.includes) === JSON.stringify(twoFiles),
    { raw: c1.hfCalls, parsed: p1 },
  )
  const pipArgs = c1.pipCalls[0] ?? []
  check(
    'pip install pins huggingface_hub==2.2.0 (Python >=3.10) and ==1.8.0 (Python <3.10) with no unpinned spec',
    pipArgs.includes('huggingface_hub==2.2.0; python_version >= "3.10"') && pipArgs.includes('huggingface_hub==1.8.0; python_version < "3.10"') && !pipArgs.includes('huggingface_hub'),
    { pipArgs },
  )

  const threeShards = [
    'Q4_K_M/model-00001-of-00003.gguf',
    'Q4_K_M/model-00002-of-00003.gguf',
    'Q4_K_M/model-00003-of-00003.gguf',
  ]
  const c2 = await runCase('three', 'proof/three-argv', threeShards, { weightFile: threeShards[0]! })
  const p2 = parseClickHfDownload(c2.hfCalls[0] ?? [])
  check(
    'three-shard GGUF pull passes one --include per shard with zero positional filenames',
    p2.subcmd === 'download' && p2.positionals.length === 0 && JSON.stringify(p2.includes) === JSON.stringify(threeShards),
    { raw: c2.hfCalls, parsed: p2 },
  )

  const oneFile = ['single-model.gguf']
  const c3 = await runCase('one', 'proof/one-argv', oneFile, { weightFile: oneFile[0]! })
  const p3 = parseClickHfDownload(c3.hfCalls[0] ?? [])
  check(
    'single-file pull passes one --include with zero positional filenames',
    p3.subcmd === 'download' && p3.positionals.length === 0 && JSON.stringify(p3.includes) === JSON.stringify(oneFile),
    { raw: c3.hfCalls, parsed: p3 },
  )
} finally {
  rmSync(work, { recursive: true, force: true })
}

console.log(failures === 0 ? '✅ hf download argv: one --include per file, zero positional filenames, and pinned huggingface_hub spec' : `❌ hf download argv: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
