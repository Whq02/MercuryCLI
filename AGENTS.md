# Mercury

Building from source needs bun and git (`bun run setup` once, then `bun run build.ts`). Running proof suites needs the Node pinned in `.node-version` (`26.14.0`) first on PATH.

Iterate with the nearest suite (`bash scripts/<suite>/run-all.sh`). Before you finish, run every suite that `bun scripts/gate/suites-for-diff.ts <base> HEAD` names.

Report a vulnerability through the GitHub Security tab (`SECURITY.md`), never in a public issue.
