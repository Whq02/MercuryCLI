---
name: code-review
description: Use when reviewing local changes, a commit, a branch, or a PR with mechanical checks, parallel defect and boundary finders, and cross-family verification. Not for one Crewmate review_receipt check, or fixing code.
argument-hint: "[target]"
---
# Code review

Review uncommitted local changes (staged, unstaged, untracked) when present; otherwise review the current branch against its base (user or PR base, else a different `main`/`master`, else `git show HEAD` — never a feature's own tracking upstream). State the chosen scope. Leave repository files, git refs, and the index untouched unless authorized.

Prioritize deterministic checks and architectural boundaries first, real runtime verification second, and prose judgment last — skip linter-owned style and reject comment-justified hacks. Every finder and verifier reports directly to the lead in the foreground, whether Crew chat messages are shown or hidden.

## 1. Scope, identity, and mechanical baseline

- Leading effort (`low`, `medium`, `high`, `xhigh`, `max`) sets `<effort>`. Read `mercury://seat` via `Inspect` (`ref: "mercury://seat"`) for unspecified model/effort, honoring operator choices; on every `Crewmate` launch pass `model: "<worker_model>"` and `effort: "<effort>"` (omission uses configured defaults, not parent; if unset, omit and disclose; if unsupported by schema, review directly rather than lowering).
- Remaining text is `<target>`: PR (`#123`, `123`, URL), SHA, `A..B`/`A...B`, branch, paths, or focus/exclusions (carry user instructions verbatim into every brief).
- Inspect repo state with `Git` (`op: "status"`, `op: "diff"`, `op: "show"`, `op: "mergebase"`, or `op: "reviewContext"`/`op: "prDiff"` for PRs), commit/PR intent, and nearby `MERCURY.md`, `AGENTS.md`, or `REVIEW.md`.
- When reviewing the current checkout, run available deterministic checks first without mutating files: `LspRead` (`impact` on the changed paths for callers, dependent packages and suggested tests; `diagnostics`, `findReferences`, `incomingCalls`), repo typecheck/lint/boundary gates, and targeted `Test`, `Journey`, or `Browser` checks where runtime or UI behavior is in scope. When reviewing a past commit, different branch, or PR whose head differs from the working tree, defer checks to the frozen worktree so you never check the wrong tree. Record exact commands and outcomes; distinguish skipped or unmatched tests from passes. Mechanical failures outrank prose debate.

## 2. Target capture and execution road

Note `<scratchpad>` from `<env>`, and load `Crewmate` via `ToolSearch` (`query: "select:Crewmate"`) if deferred. Omit `run_in_background`. With `output_schema`, pass `Crewmate` `schema_mode: "strict"` and require completed valid output.

- **Committed road** (commit, range, branch, PR):
  - Resolve `<head_sha>` via `Bash` (`git rev-parse --verify <head>^{commit}`). Compare endpoints for `A..B`, or merge base to head for `A...B`/branch/PR. Record the diff command (`git diff <base_sha> <head_sha>` or `git show <head_sha>`, plus path filters) and read the full patch.
  - For PRs, confirm exact OIDs via `Bash` (`gh pr view <target> --json url,baseRefName,baseRefOid,headRefName,headRefOid,title,body`). If `<head_sha>` is absent locally, fetch only with authorization; else run a patch-only review via `Git` (`op: "prDiff"`, `pr: <n>` to list files, then `file: "<path>"`, `page: 0` through all pages), `Write` the patch and remote OIDs, and use the scout road below — never freeze unrelated `HEAD`, mark missing context/checks unverified, and report blocked if remote evidence is unavailable.
  - When `<head_sha>` is local, pre-create `<scratchpad>/<seat>.md` via `Write` (context header ending in `\n## Review\n`), then launch `Crewmate` with `description: "Review <lens or batch>"`, `name: "<seat>"`, `crewmate_type: "mercury-crew"`, `isolation: "worktree"`, `worktree_at: "<head_sha>"`, `review_receipt: "<scratchpad>/<seat>.md"` (omit `cwd`).
- **Uncommitted road** (staged, unstaged, untracked):
  - Never commit to mint a SHA or detach `HEAD` for dirty edits.
  - Capture full patches via `Bash` (`git diff --no-ext-diff --no-textconv --cached --binary`, `git diff --no-ext-diff --no-textconv --binary`) and untracked files (`git ls-files --others --exclude-standard`), reading any persisted output through its end (`Git` diff returns summaries, not patch text). `Write` labeled patches and untracked files to `<scratchpad>/review-uncommitted.patch` (with path filters); recheck live files for drift before reporting.
  - Launch `Crewmate` with `description: "Review <lens or batch>"`, `name: "<seat>"`, `crewmate_type: "mercury-scout"` (omit `isolation`, `worktree_at`, `review_receipt`), `schema_mode: "strict"`, and `output_schema`:
    - Finders: `{"type":"object","required":["candidates"],"properties":{"candidates":{"type":"array","items":{"type":"object","required":["file","summary","failureScenario","proposedFix"],"properties":{"file":{"type":"string"},"line":{"type":"integer"},"summary":{"type":"string"},"failureScenario":{"type":"string"},"proposedFix":{"type":"string"}}}}}}`
    - Verifiers: `{"type":"object","required":["rulings"],"properties":{"rulings":{"type":"array","items":{"type":"object","required":["id","file","verdict","evidence"],"properties":{"id":{"type":"integer"},"file":{"type":"string"},"line":{"type":"integer"},"verdict":{"enum":["CONFIRMED","REFUTED","UNPROVEN"]},"evidence":{"type":"string"},"proposedFix":{"type":"string"}}}}}}`

Empty in-scope diff and untracked list → report nothing changed and stop. A refused launch, failed seat, missing/invalid output, or unwritten receipt is never clean: keep completed work, finish uncovered checks directly when possible, else report gaps. Never bypass refusals, lower model/effort, or restart operator-stopped seats. Use successive foreground rounds when capacity caps fan-out.

## 3. Parallel finders

Launch foreground finders concurrently in one message (**3** for ≤300 changed lines; **4–5** for >300 lines or `xhigh`/`max`, splitting file-heavy hunks by subsystem while keeping cross-cutting state and contract lenses whole):

1. `finder-logic` — **Logic, boundaries & runtime proof**: `Read` full enclosing functions (untouched lines exposed by the diff are in scope). Catch wrong conditions, off-by-one/falsy-zero/null/coercion traps, injection/escaping bugs, leaks, swallowed errors, weakened assertions, and compile-only or mock-only tests where real runtime behavior is unverified.
2. `finder-state` — **State, concurrency & user-perceived quality**: trace shared mutable state, async interleavings across `await`/callbacks/timers/streams/processes, check-then-act gaps, lock/lease/transaction scopes, stale reads, retry/cancellation cleanup, and user-perceived regressions (startup latency, responsiveness, idle/peak memory, cache-hit loss, hot-path waste, broken user flows).
3. `finder-contracts` — **Architecture, contracts & copied workarounds**: trace callers/callees via `LspRead`, `AstSearch`, or `Grep` against moved preconditions, return shapes, and throws; confirm where every removed guard now lives; enforce layer/process boundaries (no cross-boundary imports, even for types) and `MERCURY.md`/`AGENTS.md`/`REVIEW.md` rules. Flag copy-forward workarounds future agents replicate: expedient timers/retries/silent fallbacks, nuance-trap APIs leaking into product code, comment-justified hacks, stale duplicate copies nearby, and unrequested scope/UI drift. Ask if types/API/structure or a deterministic gate can make the bug class impossible.

### Finder brief

```text
Target: <target> · Diff: <pinned diff command or patch path + live/remote scope>
Files: <repo-relative list> · Intent: <one sentence> · Rules: <MERCURY.md/AGENTS.md/REVIEW.md or "none">
Checks run: <summary> · Focus/exclusions: <verbatim or "none"> · Lens: <lens>

1. Read the diff, `Read` enclosing functions/invariants, and trace callers via `LspRead`/`AstSearch`/`Grep`. On frozen worktrees (`review_receipt`), run relevant confined checks (`bun run typecheck`, `bun scripts/<file>.ts`, `bash scripts/<file>.sh`).
2. Skip formatting, linter-owned style, naming taste, speculative hypotheticals, and user exclusions.
3. Per candidate give `file`, 1-based `line`, one-sentence claim, concrete failure/race/workaround impact, and a minimal fix that prevents recurrence (prefer types/API/structure or a deterministic gate over ad-hoc patches or comments).
4. Frozen worktree: append bullets/`###` only under `## Review` via `Edit` (`section: "## Review"`), end with `REVIEW: CLEAN` or `REVIEW: FINDINGS <count>`. Scout road: return via `StructuredOutput`.
```

## 4. Cross-family verification

1. Read finder outputs (and `<scratchpad>/finder-*.md`). If zero candidates, spot-check the diff once and report clean.
2. Deduplicate by root cause and location, keeping the sharpest scenario and finder count.
3. Read `mercury://models` via `Inspect` (`ref: "mercury://models"`) or `Read` (`file_path: "mercury://models"`). Unless fixed by the operator, pick a reachable model from **another model family** (`<verifier_model>`), keeping `<effort>` (compare families, not hosts; if none, keep `<worker_model>` and state single-family verification plainly).
4. Assign stable numeric IDs and cover every candidate exactly once in disjoint batches of ≤5 per verifier. Launch each round's `Crewmate` calls concurrently in one message (using successive foreground rounds when capacity caps fan-out) on the same road as finders with `model: "<verifier_model>"` (pre-creating `<scratchpad>/verifier-<k>.md` ending in `\n## Review\n` on the committed road). Treat missing rulings as `UNPROVEN`, never as refutations.

### Verifier brief

```text
Try to refute each candidate with repo evidence while keeping real bugs, races, boundary breaches, and copy-forward workarounds.
Context: <target, diff source, files, intent, rules, checks run, focus/exclusions>
Candidates: <#1 file:line — claim — failure/workaround scenario — proposed fix>

Inspect the diff, `Read` involved code/types/locks/callers (`LspRead`/`AstSearch`/`Grep`), run relevant confined checks on frozen worktrees, and rule with quoted `file:line` evidence:
- `CONFIRMED` — exact lines + concrete failure/interleaving, broken invariant, boundary breach, copy-forward workaround, or measurable regression. Rule `CONFIRMED` (or `UNPROVEN` if external wiring decides reachability) for unguarded interleavings across `await` or non-atomic gaps; never refute a realistic race, partial failure, falsy-zero, or rare error path merely because timing is nondeterministic. Prefer fixes that prevent recurrence (types/structure → deterministic check → minimal code; never comment-justified hacks or weakened checks).
- `REFUTED` — code proof only (exact guard, lock, type constraint, synchronous non-yielding turn, or zero behavioral/maintenance cost).
- `UNPROVEN` — real mechanism in changed code, but callers/runtime outside the repo settle reachability; name what settles it.

Frozen worktree: append rulings (`###`/bullets only) under `## Review` via `Edit` (`section: "## Review"`), end with `REVIEW: CLEAN` or `REVIEW: FINDINGS <confirmed_plus_unproven_count>`. Scout road: return via `StructuredOutput`.
```

## 5. Report

Read all verifier rulings (`<scratchpad>/verifier-*.md` on the committed road), drop `REFUTED`, and order `CONFIRMED` worst-first (data loss/security/races/crashes → functional/contract bugs → architectural/workaround issues and user-perceived regressions):

- **Verdict, scope & checks**: clean vs finding count, target/SHA/files, deterministic/runtime checks run with outcomes, finder vs verifier model families.
- **Confirmed findings** (numbered, worst-first): `file:line`, severity (`blocker`, `major`, `minor`), defect/race/workaround impact, verifier evidence, fix that prevents recurrence.
- **Unproven leads** (when any): `file:line`, mechanism, what settles it.
- **Not reviewed**: external callers, unrun suites/confinement limits, excluded paths.
