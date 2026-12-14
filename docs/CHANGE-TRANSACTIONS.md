# Change transactions

<!-- answers: Read anchors (`fa:`, `ra:`), anchored Edit hunks, the atomic multi-file `ChangeSet` tool, change receipts and journaled recovery. -->

One change vocabulary covers every mutation path in Mercury: a way for a
later mutation to fail fast on stale assumptions, and an exactly-once
record of what changed.

## Staleness anchors

A text file read gives the model an `(anchor: …)`, even for an empty file.
`Read` returns a whole-file `fa:` anchor when it shows every line in full.
`Write` and `Read` with `ranges` (when the whole file fits within the size
cap) also return one. To add the first content to an empty file with an Edit
hunk or a ChangeSet member, use `lines: "1"`, `insert: "before"` and the
whole-file anchor from Read:

```
fa:<hex12>                whole-file digest
ra:<hex12>:L<start>+<n>   digest of the exact 1-based line range returned
```

Digests are sha256 over CRLF-normalized text, truncated to 12 hex characters
(a staleness check, distinct from a cryptographic boundary). Normalization matches what the
model actually sees, so a CRLF file anchors identically from either side;
Unicode is not normalized (content differing in codepoints is different
content).

A mutation that carries `expected_anchor` verifies it against current bytes
before writing. A failed check returns a typed result naming the reason
(`stale` or `malformed`) and the smallest `Read` that refreshes the anchor,
never a current anchor value, so the caller
re-reads precisely without guessing.

## Hashline line anchors

With `MERCURY_LINE_ANCHORS` (default-on), the opt-in `line_anchors` Read
parameter stamps every line prefix with its content anchor (`N#hhhh`, the
1-based line number plus the first hex of that line's own hash). The visible
prefix is the copyable address. Identical lines share a hash and never
share an address: position is the authority, and the hash is a content
tripwire whose width widens on evidence. The anchored rows are
row-for-row the plain presentation with hashes spliced in; the `fa:`/`ra:`
anchor tail is unchanged.

The Edit hunk grammar accepts anchor-qualified line spellings
(`"12#ab3f"`, `"12#ab3f-18#9c2e"`) whose endpoint hashes are verified
against the current content before anything is written. A diverged or
out-of-bounds ref refuses typed, and the refusal answers the current
neighborhood anchors plus bounded moved-to candidates; the engine never
relocates on its own. A batch whose every hunk is anchor-qualified may drop
`expected_anchor`: the line anchors are the staleness contract, and
external drift still refuses wholesale at the read-state gate.

## Anchored multi-hunk Edit

With `MERCURY_EDIT_HUNKS` (default-on), Edit accepts an additive `hunks`
field: one or more disjoint, 1-based line-addressed replacements or
insertions, applied atomically against the snapshot `expected_anchor` was
minted from (the anchor is required in this mode; a range anchor bounds the
editable window). Stale, overlapping, out-of-bounds, or unparseable hunks
write nothing and name the failing hunk. One call is one write, one effect,
one receipt, regardless of hunk count; consent previews render each hunk as
its exact old/new diff.

## The anchor-patch dialect

With `MERCURY_ANCHOR_PATCH` (opt-in), `ChangeSet` also accepts a
compact patch mode (`patch: "…"` beside `changes[]`): one model-authored
patch string spells line edits, TS block edits, cut/paste registers
(cross-file code moves), deletion and moves over Mercury's `fa:`/`ra:`
anchors. A `create <path>` section takes no anchor, only `| ` body rows.
End with a bare `|` for a final newline, or use one bare `|` for an
empty file. For paths with spaces use JSON. Every
patch is preflighted and committed through the same planner and journaled
commit walk as the JSON form. Sections for the same file must name the same
snapshot. Only text hunks with explicit line numbers can move to follow a
change, and only if the context is unique in both snapshots. A successful
patch returns a fresh anchor of the same reach for each file it changed: the
whole file's for `fa:`, the range's for `ra:`, and none for a section whose
stale anchor had to be relocated.

## The lines an edit carries

An Edit that touches lines the model has not read, in a file it has read as
it stands, lands in one call when those lines fit a Read window: the result
carries the edited lines as they now stand, each stretch widened by a small
margin, numbered as a Read shows them, each block with its own range
anchor, and they count as read. A refusal followed by an identical retry
bought nothing, so there is none.

An exact-string Edit of a local file that was never read this
session lands the same way when its `old_string` stands exactly once, a Read
of the file by the same seat would run with no question, no refusal and no
hook, and no other session of the project is live. A file that a rule, the
project boundary or a hook guards, a file on another machine (`ssh://`) and
a Windows network path (`\\server\share`) keep the refusal below until a
Read.

The edit is refused instead when the file was never read this session and
the paragraph above does not admit it, when
it changed after the lines the model read, when `expected_anchor` no longer
matches or, for hunks, covers only part of the lines addressed, or when the
unread lines exceed a Read window. A refusal names the path and the reason
and nothing of the file: no line of it, no anchor over it, and it records
nothing, so the same call again is refused again until a Read. A file the
session has no current knowledge of (never read, or read only before it
last changed) that is not admitted above gets one and the same refusal
whatever the `old_string`,
whether the text occurs once, twice or not at all; the refusal of a file a
Read deny rule or the project boundary protects therefore tells the model
nothing about it. With current knowledge of part of the file, the refusal
names the lines read, the lines the edit touches and the `Read(offset,
limit)` that covers the gap; a non-unique `old_string` names the line of
every match and the Read that shows the first with its neighbours.

The Edit tool's own write advances the ledger with it: the lines the model
had read shift through the edit and the lines it wrote count as seen, at
the generation the write produced. A later edit of that file therefore
needs no re-read even when the read cache no longer holds it (such as a resumed
agent or a pruned context), while a change made by anyone else still refuses,
because its generation is neither the read's nor the edit's. A generation is
keyed on the file's modification time, its size and a digest of its bytes,
so a rewrite that keeps the size and lands in the same millisecond is still
another generation.

The lines a session's own crewmate writes, through Write or Edit in the same
process, are the session's knowledge: the main thread and every other lane
of that session edit them without a Read, while a crewmate's Read stays its
own. A session resumed in a new process, and a crewmate resumed with
`ResumeCrewmate`, keep the lines their own earlier process read or wrote
(a windowed Read included) while those lines still read the same; a changed
line stays unread, and another session's lines are never credited.

A Read of lines 1–5 followed by a file change and a search showing lines
6–10 does not establish current knowledge of lines 1–10. The refusal names
which anchor, generation or ownership/coverage check failed. It counts only
current read windows and the current owner's ledger, and distinguishes
older reads from current coverage. A Read window and a ledger range that
cover the edit only together are never combined into one complete read:
the ledger's missing lines are carried, and the edit lands with them in its
result. If a required knowledge lookup throws, its own error is reported
instead of claiming the file was never read.

A search's match lines count as read when the result that shows them
reaches its reader, and only the lines that result shows. A search the model
calls in a turn counts from the next reply in which the model calls a tool,
by what the request behind that reply showed of the result: all of it, the
preview of a result saved to a file for its size by the call or by the
request, or nothing when a hook replaced it, the call was cut before it
answered, or its answer was dropped with an interrupted or retried reply. A
search answered with a pointer to an identical earlier result counts by what
that request showed of the earlier result. So an edit in the same message as
a search cannot rest on it; and when such an edit lands on other reads, the
search's lines of that file do not count afterwards, because the result
shows the file as it stood before the edit. A call made outside a turn's
rounds, as from an Eval cell, hands its caller the whole result, and every
line of it counts at once. A result that shows less takes nothing from lines
read before it or beside it.

A Read of a file over the token cap answers with its first window as an
ordinary result, bounded by the Read's own line budget and token cap, and
records it as a windowed read of exactly those lines; the result's first
line names the file's size in tokens, the lines returned, and the Read that
continues from the window's end. Only a read the model asked for itself
answers this way. An automatic attachment that overflows still refuses and
records no lines as read, but its error names the bounded `Read(offset,
limit)` window to try next. The error carries the same next-window fields
as the ordinary result. A single oversized line comes back numbered and
clipped at the display bound, with the number of characters cut and its
source anchor retained. A notebook over the cap has no line window
(`offset` and `limit` do not select cells): its refusal says so and names
the shell cell-slice commands instead of a Read.

## The replacement's bytes

The Edit tool writes a replacement as typed. Its search tolerates the
file's typographic quotes: an old string typed with straight quotes still
finds a line whose quotes are curly, and the bytes outside the change keep
the file's own typography. Inside the change, only prose takes the file's
quote style, and only on a line that already carries it: Markdown, plain
text and AsciiDoc, as the diff highlighter's registry names them. Code,
configuration, data, and every file the registry cannot name (no
extension, a dotfile, a suffix it does not know, a script whose first line
names no language it knows) land byte for byte, a comment block inside a
code file included.

`Edit` and `Write` keep the trailing spaces and tabs you supply. In `Edit`
and `ChangeSet`, replacing a whole nonblank line with an empty string removes
its line break too. A match within a line removes only the matched text.

A write preserves what it did not change. Edit, Write and ChangeSet read
the file's shape before writing it back: every untouched line keeps its
own terminator, so a mixed file stays mixed and a CRLF file stays CRLF
whatever spelling the model's text arrived in; a line the change adds takes
the file's majority ending; a file that does not end with a newline keeps
ending without one, an append included, and one that does keeps its final
newline; a byte-order mark stays, a change on the first line included. A
one-word change through any of the three is a one-line diff. Write on an
existing file therefore takes its line endings from the file, never from
the content: the same lines in another spelling settle as no change.
Changing a file's line endings is a shell command's job.

## Change receipts

Every mutation-shaped tool call records exactly one receipt: the intent (what
the mutation set out to do, e.g. `tool:Edit`) plus the observed effect. A
cancelled or refused call records no partial receipt. The receipts list what
changed, in order, with intent; the record is bounded and lasts for the
conversation. Repeated no-change outcomes feed the repetition policy.

## The ChangeSet tool

`ChangeSet` is one compact call that prepares,
reviews, and applies a text change across new and existing files:

| Call | Meaning |
|---|---|
| `preview` + `changes` | plan only: an immutable, content-addressed plan that writes nothing (the review path) |
| `apply` + `changes` | the fast path: plan, one aggregate decision, apply |
| `apply` + `plan_id` | apply a previewed plan; a stale plan refuses and names the Read each drifted file needs |
| `status` / `discard` + `plan_id` | inspect or retire a plan |

To add a file, use `{ "op": "create", "file_path": "lib/math.ts", "content": "export const n = 1\n" }`.
The path must be free at preview and apply, even when the contents would be
identical. There is no anchor or overwrite option. The review shows each
new file's path and size before the diff. A rollback removes the files and
any still-empty parent folders the set made.

An edit names an existing text file and either its hunks (the live Edit hunk
vocabulary, with the required `expected_anchor` of the snapshot they
address) or its edits (`old_string`, `new_string`, `replace_all`, matched by
Edit's own exact-string lane, each `old_string` occurring once unless
`replace_all`). A member that carries edits may leave `expected_anchor` out.
It then lands only when every line its edits touch is current read coverage
by the check Edit runs: a Read, a search's match line or an earlier edit's
result, at the file's current generation. Any other line refuses the whole
set in Edit's own words for that file and nothing is written. Afterwards the
lines such a member wrote count as read beside the lines read before it; the
rest of the file does not.
The answer names an anchor only for what a member showed it had read: the
file's new `fa:` anchor for a new file and for a member that carried an
`fa:` anchor that still matched the file; for a member whose `ra:` anchor
still matched it, that range as it now stands when every change lay inside
it; none for any other member. A member whose stale anchor had to be
relocated is answered with none and keeps only the lines it wrote as read,
because the file changed under it. So a range never becomes the whole file,
and hunks, a move or a deletion that follow need an anchor that covers them.
An old string that ends in a line break touches the line after it, as in
Edit.
`op: "delete"` removes the file and `op: "move"` renames it to `new_path`.
Both operations require a whole-file `fa:` anchor. A move can include edits
but needs a free destination distinct from the other members. Binary and
notebook targets are refused by name. Preflight covers bounds, duplicates,
anchors, hunks, digest determinism, owner isolation, and expiry. If any
member is invalid, nothing is written.
There is one aggregate approval decision per set (any denied path
means zero writes), and one effect, one receipt, one canonical
transaction, and one aggregate inline change-view card per executed set.
Bounds: 32 files per set, 32 hunks per file, 128 hunks per set, 4 MB staged
bytes, 240 rendered diff lines (per-file cuts are named, never silent), 16
retained plans per owner, 30-minute plan lifetime.

## How a change set is committed

ChangeSet, the Structure tool's AST planner and LSP workspace edits share one
write path:

1. any revalidation, scope, or cancellation failure before publication
   writes nothing;
2. a normal apply reaches the complete planned state, verified by reread;
3. a midway interruption is journaled and deterministically reconciled at
   the next boot (idempotent, so a second restart changes nothing);
4. compensation restores originals only where current bytes still match the
   planned output; later bytes are never overwritten, and the exact
   unresolved paths are reported.

Durable state lives under `<config-home>/changesets`. Editor/LSP post-write
sync is awaited and bounded; a timeout classifies as indeterminate, never
as success.

## What was checked

The `Transaction` tool records edits and checks as they happen. `status`
lists outstanding failures first. A failed check needs a passing run of the
same command or one that covers it. Running fewer tests, skipping them or
matching none does not clear the failure.

The latest result and the overall status can differ. For example, if the
checkout tests fail and the cart tests then pass, the status is `partial`.
It names the passing check and the unresolved checkout failure, even after
you resume. A passing check gives a receipt for that check, not for the
whole project. `selected tests only` means the test run covered a selection.

`finish` with `verdict: "completed"` checks the contributors' work together.
The latest check must have passed on the current files after the last
change. In a project with no test or build setup, reading every changed
file back in full counts as a check. If anything is missing, the record
stays open and names what remains.

When contributors change different files, the combined check looks for
JavaScript, TypeScript and Python files that import both changes. It follows
direct imports, one intervening file and workspace package names. Up to
eight of the nearest matches join the files both contributors changed for
test selection. A test is selected when it imports one of those files,
directly or through other files; a shared package name or file name alone
selects nothing. Of the tests that reach a file only through other files,
the eight nearest are run and the result counts the rest. It also says when
it found no such test for a match or when it could not read all the
imports. It does not start a language server.

## Flags

All rows live in the in-code registry (`src/platform/substrate/flagRegistry.ts`;
rendered on demand to an untracked path):

- `MERCURY_CHANGE_RECEIPTS` (default-on): anchors on reads, the
  `expected_anchor` Edit field, the receipt record. `=0` removes the layer
  whole: no anchor lines, no enforcement, no record.
- `MERCURY_EDIT_HUNKS` (default-on): the `hunks` Edit mode. `=0` restores
  the plain `expected_anchor` Edit schema.
- `MERCURY_LINE_ANCHORS` (default-on): the hashline layer. `=0` removes
  the `line_anchors` Read parameter, and hash spellings refuse as
  unparseable like the plain grammar.
- `MERCURY_EDIT_FORM` (a value; unset changes nothing): the Edit definition
  sent to a model. `plain` sends every model the string swap and append
  alone, the definition a local model gets under the local prompt profile;
  `full` sends every model the four shapes, a local model included. Edit
  accepts every shape in either form, and a conversation keeps the
  definition it began with.
- `MERCURY_ANCHOR_PATCH` (opt-in): the patch dialect. Unset or `=0`, the
  ChangeSet schema carries no patch field, byte-identically.
- `MERCURY_CHANGESET` (default-on; requires receipts and hunks): the
  ChangeSet tool itself. `=0` removes the tool from the catalog
  byte-identically while the shared commit core keeps serving Structure and
  LSP.
