# MCPs, extensions and skills

`/mcp`, `/extensions` and `/skills` choose what a chat loads. Each lists what
there is and turns one on or off. `/mcp` also shows a server's tools and
parameters (choose **tools**) and reconnects it (choose **reconnect**, or type
`/mcp reconnect <server-name>`). `/skills` cycles a skill through `on`,
`invocable` (listed, loaded only when you `/name` it) and `off`. Built-in
Mercury servers cannot be turned off.

A change belongs to the chat it was made in: other running chats keep what they
have. It is also the default for every chat started after it in the same profile
and project folder. A change made during a running turn is queued
(`"Queued — the dials apply when this turn ends."`) and takes effect when
the turn finishes. Each applied change writes a `kit-dial` receipt on the
session. When a connected server announces new tools during a turn, models that
support [tool lookup](SESSIONS.md#the-preserved-thinking-record) can use them in
that turn.

For help with Mercury itself, ask a question with the bundled
`/mercury-docs` skill, for example `/mercury-docs How do I set a CI budget?`.
It looks first in the README and guides that came with your install. For
release notes, use `/update-notes`.

## The record and the kit

The record is the workspace's slice of the project config (`skillStates`,
`extensionStates`, and the disabled-servers record, deviations only). When a
new session starts, the deltas resolve
against the live roster into the session's **kit**: a closed membership,
validated and stamped on the session's durable record, and passed
into the session process. Every session launch derives the kit from the saved record at launch.

The kit stays with the session: the pre-warmed runner behind
New Session already holds the next session's kit, so a change of the record costs
one cold spawn before the pool is warm again; a resumed or
reactivated session is re-stamped from the record with a `kit-restamp`
receipt naming what changed; a transcript resumed with no record reports
that on the same receipt channel. An extension is active for a session only
when both its installed switch and its kit entry are on. A kit
applies only to the session it was stamped on; crewmates, the daemon, and
non-session processes are unaffected.
