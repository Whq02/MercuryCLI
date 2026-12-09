# Mercury
Written 9 Dec 2026. Any line here may be stale; `package.json` and the code win.

- **Build:** Needs Node `>=24.20.0 <25`, bun, and git. Run `bun run setup` once, then `bun run build.ts` (builds `dist/mercury.mjs`).
- **Check & run:** `bun run typecheck`, `bun run lint`, `bash scripts/test.sh [suite ...]` (or `bash scripts/<suite>/run-all.sh`). Run the built CLI with a scratch `MERCURY_CONFIG_DIR` so `~/.mercury` stays untouched.
- **How we work:** Prefer (1) APIs and layout that make mistakes hard to express (clean out old workarounds so agents do not copy them), (2) deterministic checks (types, lint rules with diagnostics, tests), (3) verifying the running CLI and user-felt performance, and (4) prose last, only for judgment.
- **Security:** Report vulnerabilities privately through the GitHub Security tab (`SECURITY.md`), never in a public issue.
