# Mercury

Building from source needs the Node pinned in `.node-version` (`26.14.0`) first on PATH, bun and git; the commands are the `scripts` of `package.json` (`bun run setup` once, then `bun run build.ts`).

Iterate with the nearest suite (`bash scripts/<suite>/run-all.sh`). Before you finish, run every suite that `bun scripts/gate/suites-for-diff.ts <base> HEAD` names.

Report a vulnerability through the GitHub Security tab (`SECURITY.md`), never in a public issue.
