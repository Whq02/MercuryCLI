# Mercury
Written 9 Dec 2026. Any line here may be stale; `package.json` and the code win.

- **Build:** Needs bun and git. Run `bun run setup` once, then `bun run build.ts` (builds `dist/mercury.mjs` with its Node in `dist/vendor/node`).
- **Check & run:** `bun run typecheck`, `bun run lint`, `bash scripts/test.sh [suite ...]` for the fast tests (ten seconds each at most), `bash scripts/test.sh --slow` for the slow ones (`prove-slow-*`) before a release. A test drives the built product and never imports `src/`; lint refuses one that does. Tests run on the Node named in `.node-version`, first on PATH (`vendor/node/extracted/<platform>/bin` after setup). Run the built CLI with a scratch `MERCURY_CONFIG_DIR` so `~/.mercury` stays untouched.
- **How we work:** Prefer (1) APIs and layout that make mistakes hard to express (clean out old workarounds so agents do not copy them), (2) deterministic checks (types, lint rules with diagnostics, tests), (3) verifying the running CLI and user-felt performance, and (4) prose last, only for judgment.
- **Security:** Report vulnerabilities privately through the GitHub Security tab (`SECURITY.md`), never in a public issue.
