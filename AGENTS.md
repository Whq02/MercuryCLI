# Mercury
Written 9 Dec 2026. Any line here may be stale; `package.json` and the code win.

- **Build:** Needs bun and git. Run `bun run setup` once, then `bun run build.ts` (builds `dist/mercury.mjs` with its Node in `dist/vendor/node`).
- **Check & run:** `bun run typecheck` and `bun run lint`. The repository holds no test suites and none is added: verify a change by running the built CLI as a user would. Run the built CLI with a scratch `MERCURY_CONFIG_DIR` so `~/.mercury` stays untouched.
- **How we work:** Prefer (1) APIs and layout that make mistakes hard to express (clean out old workarounds so agents do not copy them), (2) deterministic checks (types, lint rules with diagnostics, tests), (3) verifying the running CLI and user-felt performance, and (4) prose last, only for judgment.
- **Security:** Report vulnerabilities privately through the GitHub Security tab (`SECURITY.md`), never in a public issue.
