# Mercury

Building from source needs Node `>=24.20.0 <25`, bun and git; the commands are the `scripts` of `package.json` (`bun run setup` once, then `bun run build.ts`).

Iterate with the nearest suite (`bash scripts/<suite>/run-all.sh`). Before you finish, run every suite that `bun scripts/gate/suites-for-diff.ts <base> HEAD` names.

Report a vulnerability through the GitHub Security tab (`SECURITY.md`), never in a public issue.
