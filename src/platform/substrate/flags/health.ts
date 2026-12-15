import type { FlagSpec } from './spec.js'

export const HEALTH_FLAGS: readonly FlagSpec[] = [
  { env: 'MERCURY_BOOT_PREFLIGHT', kind: 'default-on', summary: 'boot health preflight — cheap /health subset post-mount; FAULT-only notification + last-preflight.json the cert chip folds in (trust-cockpit)', off: '=0 no run, no artifact, no notification (byte-identical)' },
  { env: 'MERCURY_BUG_COMMAND', kind: 'default-on', summary: 'the /bug command; =0 removes it', off: '=0 no /bug' },
  { env: 'MERCURY_ERROR_REPORTING', kind: 'default-on', summary: 'error reports; =0 sends none', off: '=0 no error reports' },
  { env: 'MERCURY_FEEDBACK_COMMAND', kind: 'default-on', summary: 'the /feedback command; =0 removes it', off: '=0 no /feedback' },
  { env: 'MERCURY_HEALTH_CERT', kind: 'default-on', summary: '/health certificate (evidence-backed verdict + last-cert artifact)', off: 'plain install-diagnostics screen, no cert artifact (byte-identical)' },
  { env: 'MERCURY_HEALTH_COMMAND', kind: 'default-on', summary: 'the /health command; =0 removes it', off: '=0 no /health' },
  { env: 'MERCURY_HEALTH_FIX', kind: 'default-on', summary: 'the /health FIX engine (W8): checks carry executable {plan, apply, verify} remedies — interactive f → consent card → apply → RE-PROBE; headless `health --fix [--only <id>] [--yes]` (destructive requires --yes); additive: nothing runs until the operator invokes it', off: '=0 diagnose-only — no remedy attached, offered, or applied anywhere (byte-identical certificate)' },
  { env: 'MERCURY_HEALTH_STATE_DIR', kind: 'value', summary: 'override the persisted health state root (last-cert.json under it; the boot preflight’s last-preflight.json lives under the config home keyed by this root) — the hermetic-isolation seam for the vitals rail CERT chip + HEALTH card; render captures pin it at scratch so a golden can never read the dev machine’s real health state', off: 'live repo cwd' },
  { env: 'MERCURY_PROFILE_STARTUP', kind: 'opt-in', summary: 'startup profiler: =1 arms the boot checkpoint timeline + the on-disk report under <home>/startup-perf/ (module-load decision — set it in the launching shell, not mid-session)', off: 'unset/=0 ⇒ zero profiling cost (the checkpoints no-op)' },
  { env: 'MERCURY_TRACE', kind: 'value', summary: 'invocation-trace gate (=0 hard-off wins; truthy forces on; else rides MERCURY_SUBSTRATE — bespoke TRACE_ENV_VAR const read)', off: '=0 ⇒ no trace emit' },
]
