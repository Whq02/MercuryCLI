# Mercury
Written 9 Dec 2026. Any line here may be stale; `package.json` and the code win.

- **Build:** Needs bun and git. Run `bun run setup` once, then `bun run build.ts` (builds `dist/mercury.mjs` with its Node in `dist/vendor/node`).
- **Check & run:** `bun run typecheck` and `bun run lint`. Run the built CLI with a scratch `MERCURY_CONFIG_DIR` so `~/.mercury` stays untouched.
- **How we work:** Prefer (1) APIs and layout that make mistakes hard to express (clean out old workarounds so agents do not copy them), (2) running the CLI as a user would, and (3) prose last, only for judgment.
- **Banned:** tests, fakes, stand-ins, test-only switches and seams, self-checks, gates, proof files, ledgers, workarounds and code comments. None exists here and none is added. A change is verified by running the built CLI as a user would.
- **Security:** Report vulnerabilities privately through the GitHub Security tab (`SECURITY.md`), never in a public issue.
