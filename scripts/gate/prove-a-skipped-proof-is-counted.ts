#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const FIX = 'change how a skip is said (noteProofSkip and skipProof in scripts/lib/captureDriver.ts, skip_on_windows in scripts/lib/platform_skip.py), how the runner counts it (drive_member_run in scripts/lib/drive-members.sh) or how the tier says it (the last line of scripts/test.sh)'
const WHY = 'needs a tool this fixture says is not there'
const windows = process.platform === 'win32'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)}; ${FIX}`}`)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'skipped-is-counted-')))
const tree = join(scratch, 'tree')
const temp = join(scratch, 'tmp')
const suites: Record<string, Record<string, string>> = {
  runs: {
    'prove-runs.ts': "console.log('  [PASS] it ran')\n",
    'prove-leaves-a-part-out.ts': `import { noteProofSkip } from '../lib/captureDriver.ts'\nnoteProofSkip('prove-leaves-a-part-out', 'one leg ${WHY}')\nconsole.log('  [PASS] the other leg ran')\n`,
  },
  skips: {
    'prove-skips.ts': `import { skipProof } from '../lib/captureDriver.ts'\nskipProof('prove-skips', '${WHY}')\n`,
    'prove-skips-on-windows.py': `import os, sys\nsys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib"))\nfrom platform_skip import skip_on_windows\nskip_on_windows("prove-skips-on-windows", "${WHY}")\nprint("  [PASS] it ran")\n`,
  },
  fails: {
    'prove-says-skip-then-fails.ts': `import { noteProofSkip } from '../lib/captureDriver.ts'\nnoteProofSkip('prove-says-skip-then-fails', 'one leg ${WHY}')\nconsole.log('  [FAIL] the other leg is red')\nfor (let i = 0; i < 12; i++) console.log('  [PASS] a later row')\nprocess.exit(1)\n`,
  },
}

try {
  mkdirSync(temp, { recursive: true })
  cpSync(join(ROOT, 'scripts', 'lib'), join(tree, 'scripts', 'lib'), { recursive: true })
  for (const file of ['scripts/test.sh', '.node-version', 'bunfig.toml']) cpSync(join(ROOT, file), join(tree, file))
  for (const [suite, members] of Object.entries(suites)) {
    mkdirSync(join(tree, 'scripts', suite), { recursive: true })
    writeFileSync(join(tree, 'scripts', suite, 'run-all.sh'), `#!/usr/bin/env bash\nset -uo pipefail\n. "$(dirname "$0")/../lib/suite-env.sh" || exit 78; suite_env_guard "$0"\n. "$(dirname "$0")/../lib/drive-members.sh" || exit 78\ncd "$(dirname "$0")/../.." || exit 1\ndrive_members ${suite} 'scripts/${suite}/$name' -\n`)
    for (const [name, text] of Object.entries(members)) writeFileSync(join(tree, 'scripts', suite, name), text)
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('MERCURY_SUITE_') && !['NODE_OPTIONS', 'BUN_OPTIONS', 'MERCURY_TMPDIR', 'MERCURY_PROCESS_LEDGER_DIR'].includes(name)))
  const run = spawnSync('bash', [join(tree, 'scripts', 'test.sh').replaceAll('\\', '/'), '-j', '3', 'runs', 'skips', 'fails'], {
    env: { ...env, MERCURY_SUITE_ENV: 'any', TMPDIR: temp.replaceAll('\\', '/'), TEMP: temp, TMP: temp },
    encoding: 'utf8',
    timeout: 240_000,
    windowsHide: true,
  })
  const said = `${run.stdout}${run.stderr}`
  const last = run.stdout.trim().split('\n').pop()?.trim() ?? ''
  const logs = join(temp, readdirSync(temp).find(name => name.startsWith('mercury-test.')) ?? 'no-logs')
  const read = (file: string): string => (existsSync(join(logs, file)) ? readFileSync(join(logs, file), 'utf8') : '')
  const counted = read('skipped.tsv').split('\n').filter(Boolean).map(row => row.split('\t'))
  const row = (member: string): string[] | undefined => counted.find(cells => cells[1] === member)
  const whole = windows ? 2 : 1
  const tail = `rc=${run.status} ${said.slice(-900)}`

  console.log('one tier of three fixture suites through scripts/test.sh: a member that runs, one that leaves a leg out, one that skips, one that skips on Windows alone, one that says skip and then fails')
  check('the tier ends red on the suite whose member failed, and the other two are ok', run.status === 1 && /^ok +runs /m.test(said) && /^ok +skips /m.test(said) && /^FAIL +fails rc=1 /m.test(said), tail)
  check(`the tier's last line keeps "N failed" where it stood and gives the skipped figure after it: "1 failed · ${whole} proofs skipped, 1 more left a part out"`, new RegExp(`^fast tier · 3 suites · 1 failed · ${whole} proofs skipped, 1 more left a part out · \\d+ min \\d+ s · logs in .+$`).test(last), JSON.stringify(last))
  check('a member that skips is counted, with its reason in one line', row('scripts/skips/prove-skips.ts')?.[0] === 'whole' && row('scripts/skips/prove-skips.ts')?.[2] === `prove-skips (${process.platform}): ${WHY}`, JSON.stringify(counted))
  check('the runner says so under the member, in the words the member gave', read('skips.log').includes(`__SUITE_SKIPPED prove-skips (${process.platform}): ${WHY}`) && read('skips.log').includes(`scripts/skips/prove-skips.ts skipped — prove-skips (${process.platform}): ${WHY}`), read('skips.log').slice(-900))
  check('a member that runs is not counted', read('runs.log').includes('[PASS] it ran') && row('scripts/runs/prove-runs.ts') === undefined, JSON.stringify(counted))
  check('a member that leaves a leg out and passes is counted apart, as a part left out', row('scripts/runs/prove-leaves-a-part-out.ts')?.[0] === 'part' && read('runs.log').includes('scripts/runs/prove-leaves-a-part-out.ts left a part out — '), JSON.stringify(counted))
  check('the tier prints the failing row even when many passing rows follow it', said.includes('[FAIL] the other leg is red'), tail)
  check('a member that says skip and then fails is a failure and no skip', read('fails.log').includes('__SUITE_SKIPPED prove-says-skip-then-fails') && /prove-says-skip-then-fails\.ts {2}\d+s rc=1/.test(read('fails.log')) && row('scripts/fails/prove-says-skip-then-fails.ts') === undefined, `${JSON.stringify(counted)} ${read('fails.log').slice(-500)}`)
  if (windows) check('the Python helper is counted the same way on Windows', row('scripts/skips/prove-skips-on-windows.py')?.[0] === 'whole', JSON.stringify(counted))
  else check('the member that skips on Windows alone ran here and is not counted', read('skips.log').includes('[PASS] it ran') && row('scripts/skips/prove-skips-on-windows.py') === undefined, JSON.stringify(counted))
} finally {
  removeScratch(scratch)
}
console.log(failures === 0 ? '\nprove-a-skipped-proof-is-counted: ALL HOLD' : `\nprove-a-skipped-proof-is-counted: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
