# Contributing to Mercury

Thank you for reading Mercury closely enough to want to change it. This page
says how issues and pull requests work here, how to build and check a change,
and the few conventions the tree keeps.

## Issues

Issues are welcome through the tracker's templates; README.md's "Reporting a
problem" says what to paste. A security problem goes through the repository's
Security tab, never an issue: see [SECURITY.md](SECURITY.md).

## Pull requests

This repository takes issues, not pull requests. GitHub lets
anyone open a pull request against a public repository; one from outside the
collaborator set is closed with thanks and a pointer to an issue, and nothing
merges into main without the maintainer (the branch is protected). That is a
policy, not a judgement of anyone's work: if you have a change in mind, open an
issue that describes it, with the diff pasted in if you have one, and it will
be read.

## Building and checking a change

Build, run and check as [AGENTS.md](AGENTS.md) says: `bun run setup` once
(bun install plus the vendored packs), `bun run build.ts`, then the check
nearest the change while iterating, and every suite that
`bun scripts/gate/suites-for-diff.ts <base> HEAD` names before you finish.
`bun run verify` runs every suite but the drives and its exit status is the
verdict (the drive suites run apart through `scripts/run-drives.sh`). [BUILD-NOTES.md](BUILD-NOTES.md) covers the build itself.

## Conventions

- TypeScript strict with zero diagnostics: the build does not type-check, so
  `bun run typecheck` is the floor.
- One concern per commit, with a message that says why.
- The check nearest the change runs first; `bun run verify` closes.
- Generated files (the third-party notices, the captured baselines) are
  regenerated from their sources, never edited by hand. Every generator
  registers its output in `scripts/gate/generated-assets.tsv` when it runs
  (`<generator> --register` writes the row alone); a tracked file that
  declares a generator and has no row is a red on the commit gate's census
  (`bun scripts/gate/generated-assets.ts --census`).
- A `MERCURY_*` switch has a row in the registry and is named at the
  environment only through `src/platform/substrate/flagRegistry.ts`:
  `flagEnabled(name)` answers a default-on or opt-in switch;
  `flagEnv(name)` reads a value at the process and `flagEnv(name, env)` at
  an environment that is handed in; `setFlagEnv` and `deleteFlagEnv` write
  and delete the session's own stamp; `stampFlagEnv` writes with no record;
  `stampFlagOnEnv(env, name, value)` and `flagPair(name, value)` write into
  an environment built for a child.
- Documentation describes what Mercury does, in the present tense.

## Licence

The licence is [LICENSE.md](LICENSE.md).
